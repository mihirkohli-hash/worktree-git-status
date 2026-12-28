// Runs git for the worker and parses what it prints. Worker-only: it uses Node.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { runTool } from './exec'
import type { ChangeKind, CommitGraph, CommitInfo, FileChange, FileDiff, GitStatus, GraphCommit } from './model'

/** Past this many files a worktree's lists stop growing; the rest only count toward `truncated`. */
export const MAX_FILES = 200
/** Diffs longer than this are cut; Orca's side-by-side tab shows the whole file. */
export const MAX_DIFF_CHARS = 60_000
const MAX_COMMITS = 20
const DEFAULT_TIMEOUT_MS = 15_000
/** Commit hooks (formatters, type checks) can take minutes. */
const COMMIT_TIMEOUT_MS = 10 * 60_000
const PUSH_TIMEOUT_MS = 3 * 60_000
const GRAPH_COMMITS = 60
/** Untracked files larger than this get no line count, to keep each refresh cheap. */
const MAX_COUNTED_BYTES = 1024 * 1024

export function runGit(
  cwd: string,
  args: readonly string[],
  okExitCodes: readonly number[] = [],
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<string> {
  // Every path the plugin passes is a real file name. Without this, git reads `[id].tsx` or
  // `*.md` as a pattern, and a discard would also throw away edits to the files it matches.
  return runTool('git', cwd, ['--literal-pathspecs', ...args], { okExitCodes, timeoutMs })
}

export function runOrca(cwd: string, args: readonly string[]): Promise<string> {
  return runTool('orca', cwd, args)
}

/** GitHub's CLI; it uses the person's own `gh auth login`. */
export function runGh(cwd: string, args: readonly string[]): Promise<string> {
  return runTool('gh', cwd, args)
}

/** Splits `record` on its first `count - 1` spaces, so the last field keeps any spaces in a path. */
function fields(record: string, count: number): string[] {
  const out: string[] = []
  let start = 0
  for (let i = 0; i < count - 1; i++) {
    const space = record.indexOf(' ', start)
    if (space < 0) break
    out.push(record.slice(start, space))
    start = space + 1
  }
  out.push(record.slice(start))
  return out
}

/** Parses `git status --porcelain=v2 --branch -z`. Line counts and commits start empty. */
export function parseStatus(raw: string, maxFiles: number = MAX_FILES): GitStatus {
  const status: GitStatus = {
    branch: null,
    head: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    conflicted: [],
    staged: [],
    unstaged: [],
    untracked: [],
    truncated: 0,
    remote: null,
    commitsBase: null,
    commits: []
  }
  let kept = 0
  const add = (list: FileChange[], path: string, origPath: string | null, code: string): void => {
    if (kept >= maxFiles) {
      status.truncated++
      return
    }
    kept++
    list.push({ path, origPath, code, added: null, deleted: null })
  }

  const records = raw.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    if (record.startsWith('# ')) {
      const [key, ...rest] = record.slice(2).split(' ')
      const value = rest.join(' ')
      if (key === 'branch.oid') status.head = value === '(initial)' ? null : value.slice(0, 7)
      else if (key === 'branch.head') status.branch = value === '(detached)' ? null : value
      else if (key === 'branch.upstream') status.upstream = value
      else if (key === 'branch.ab') {
        const match = /^\+(\d+) -(\d+)$/.exec(value)
        if (match) {
          status.ahead = Number(match[1])
          status.behind = Number(match[2])
        }
      }
      continue
    }
    switch (record[0]) {
      // Ordinary change: "1 XY sub mH mI mW hH hI path". X is the index side, Y the worktree.
      case '1':
      case '2': {
        // A rename or copy ("2 ... Xscore path") carries its old path in the next record.
        const parts = fields(record, record[0] === '1' ? 9 : 10)
        const xy = parts[1]
        const path = parts[parts.length - 1]
        const origPath = record[0] === '2' ? (records[++i] ?? null) : null
        if (xy[0] !== '.') add(status.staged, path, origPath, xy[0])
        if (xy[1] !== '.') add(status.unstaged, path, origPath, xy[1])
        break
      }
      // Unmerged: "u XY sub m1 m2 m3 mW h1 h2 h3 path"; XY says who changed what (UU, AA, DU...).
      case 'u': {
        const parts = fields(record, 11)
        add(status.conflicted, parts[10], null, parts[1])
        break
      }
      case '?':
        add(status.untracked, record.slice(2), null, '?')
        break
    }
  }
  return status
}

type LineCount = { added: number | null; deleted: number | null }

/** Parses `git diff --numstat -z`: lines added and deleted per path; null counts for binaries. */
export function parseNumstat(raw: string): Map<string, LineCount> {
  const counts = new Map<string, LineCount>()
  const records = raw.split('\0')
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    if (!record) continue
    const [added, deleted, ...rest] = record.split('\t')
    let path = rest.join('\t')
    // A rename prints "added\tdeleted\t" and then the old and new paths as their own records.
    if (path === '') {
      path = records[i + 2] ?? ''
      i += 2
    }
    counts.set(path, {
      added: added === '-' ? null : Number(added),
      deleted: deleted === '-' ? null : Number(deleted)
    })
  }
  return counts
}

async function numstat(worktreePath: string, staged: boolean): Promise<Map<string, LineCount>> {
  const args = ['diff', '--numstat', '-z', '-M']
  if (staged) args.push('--cached')
  try {
    return parseNumstat(await runGit(worktreePath, args))
  } catch {
    // A repository with no commits yet has nothing to compare the index with.
    return new Map()
  }
}

/** Every line of a new file is an added line, as on GitHub. Folders and binaries get no count. */
async function countLines(file: string): Promise<number | null> {
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > MAX_COUNTED_BYTES) return null
    const text = await readFile(file, 'utf8')
    if (text.includes('\0')) return null
    if (text.length === 0) return 0
    const lines = text.split('\n').length
    return text.endsWith('\n') ? lines - 1 : lines
  } catch {
    return null
  }
}

/**
 * The remote a branch belongs to: its upstream's remote, else git's `checkout.defaultRemote`,
 * else the only remote, else `origin` (the name `git clone` gives), else the first one.
 */
export function chooseRemote(remotes: readonly string[], upstream: string | null, configured: string | null): string | null {
  if (upstream) {
    // Longest name first, so a remote named "team/fork" wins over "team" for "team/fork/main".
    const owner = [...remotes].sort((a, b) => b.length - a.length).find((r) => upstream.startsWith(`${r}/`))
    if (owner) return owner
  }
  if (configured && remotes.includes(configured)) return configured
  if (remotes.length === 1) return remotes[0]
  if (remotes.includes('origin')) return 'origin'
  return remotes[0] ?? null
}

async function readRemote(worktreePath: string, upstream: string | null): Promise<string | null> {
  try {
    const remotes = (await runGit(worktreePath, ['remote'])).split('\n').map((r) => r.trim()).filter(Boolean)
    // `git config --get` exits 1 when the key is unset.
    const configured = (await runGit(worktreePath, ['config', '--get', 'checkout.defaultRemote'], [1])).trim()
    return chooseRemote(remotes, upstream, configured || null)
  } catch {
    return null
  }
}

/** Commits on HEAD that are not on the upstream, or on the remote's default branch when unset. */
async function readCommits(
  worktreePath: string,
  upstream: string | null,
  remote: string | null
): Promise<{ base: string | null; commits: CommitInfo[] }> {
  let base = upstream
  if (!base) {
    if (!remote) return { base: null, commits: [] }
    try {
      // A new worktree branch is usually not pushed yet; compare it with the remote's default.
      base = (await runGit(worktreePath, ['rev-parse', '--abbrev-ref', `${remote}/HEAD`])).trim()
    } catch {
      return { base: null, commits: [] }
    }
  }
  try {
    const raw = await runGit(worktreePath, [
      'log',
      '--format=%h%x1f%s%x1f%ct%x1e',
      '-n',
      String(MAX_COMMITS),
      `${base}..HEAD`
    ])
    const commits = raw
      .split('\x1e')
      .map((record) => record.trim())
      .filter(Boolean)
      .map((record) => {
        const [sha, subject, seconds] = record.split('\x1f')
        return { sha, subject, at: Number(seconds) * 1000 }
      })
    return { base, commits }
  } catch {
    return { base, commits: [] }
  }
}

export async function readStatus(worktreePath: string): Promise<GitStatus> {
  const raw = await runGit(worktreePath, ['status', '--porcelain=v2', '--branch', '-z'])
  const status = parseStatus(raw)
  status.remote = await readRemote(worktreePath, status.upstream)
  const [unstagedCounts, stagedCounts, history, untrackedCounts] = await Promise.all([
    numstat(worktreePath, false),
    numstat(worktreePath, true),
    readCommits(worktreePath, status.upstream, status.remote),
    Promise.all(status.untracked.map((f) => countLines(join(worktreePath, f.path))))
  ])
  for (const change of [...status.unstaged, ...status.conflicted]) {
    Object.assign(change, unstagedCounts.get(change.path) ?? {})
  }
  for (const change of status.staged) Object.assign(change, stagedCounts.get(change.path) ?? {})
  status.untracked.forEach((change, i) => {
    change.added = untrackedCounts[i]
    change.deleted = untrackedCounts[i] === null ? null : 0
  })
  status.commitsBase = history.base
  status.commits = history.commits
  return status
}

/** The unified diff of one file, from the side it is listed under. */
export async function readFileDiff(
  worktreePath: string,
  file: { path: string; origPath: string | null; kind: ChangeKind }
): Promise<FileDiff> {
  let diff: string
  if (file.kind === 'untracked') {
    // git has no copy of a new file to compare with, so diff it against an empty file.
    // --no-index exits 1 when the files differ, which they always do here.
    diff = await runGit(worktreePath, ['diff', '--no-index', '--', '/dev/null', file.path], [1])
  } else {
    const args = ['diff', '-M']
    if (file.kind === 'staged') args.push('--cached')
    args.push('--', file.path)
    // A rename needs both paths, or git shows the new path as a whole new file.
    if (file.origPath) args.push(file.origPath)
    diff = await runGit(worktreePath, args)
  }
  if (diff.length <= MAX_DIFF_CHARS) return { diff, truncated: false }
  return { diff: diff.slice(0, diff.lastIndexOf('\n', MAX_DIFF_CHARS) + 1), truncated: true }
}

/**
 * The repository's shared .git folder. A linked worktree keeps its HEAD and index under
 * `<common>/worktrees/<name>`, outside the worktree, so watching the worktree alone misses
 * commits and staging.
 */
export async function commonGitDir(worktreePath: string): Promise<string> {
  const out = await runGit(worktreePath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return out.trim()
}

/** Stages files, as `git add` does; deletions included. */
export async function stagePaths(worktreePath: string, paths: readonly string[]): Promise<void> {
  await runGit(worktreePath, ['add', '-A', '--', ...paths])
}

/** Takes files out of the index and keeps their edits in the working tree. */
export async function unstagePaths(worktreePath: string, paths: readonly string[]): Promise<void> {
  // Before the first commit there is no HEAD to restore from; taking the files out of the index
  // leaves them as new files, which is what unstaging means there.
  const head = await runGit(worktreePath, ['rev-parse', '--verify', '--quiet', 'HEAD'], [1])
  if (head.trim()) await runGit(worktreePath, ['restore', '--staged', '--', ...paths])
  else await runGit(worktreePath, ['rm', '--cached', '-r', '-q', '--', ...paths])
}

/** Throws away uncommitted edits to one file: deletes it when untracked, else restores it. */
export async function discardPath(worktreePath: string, path: string, untracked: boolean): Promise<void> {
  if (untracked) await runGit(worktreePath, ['clean', '-fdq', '--', path])
  else await runGit(worktreePath, ['restore', '--worktree', '--', path])
}

/** Commits what is staged. The repository's commit hooks run, as they do in a terminal. */
export async function commitStaged(worktreePath: string, message: string): Promise<string> {
  const out = await runGit(worktreePath, ['commit', '-m', message], [], COMMIT_TIMEOUT_MS)
  return out.split('\n')[0] ?? ''
}

/** Pushes the branch; publishes it to `remote` when it has no upstream yet. Never forces. */
export async function pushBranch(worktreePath: string, hasUpstream: boolean, remote: string | null): Promise<void> {
  if (!hasUpstream && !remote) throw new Error('This repository has no remote to push to.')
  const args = hasUpstream ? ['push'] : ['push', '-u', remote ?? '', 'HEAD']
  await runGit(worktreePath, args, [], PUSH_TIMEOUT_MS)
}

/** `git log --graph` of the branch next to its base, newest first, with each commit's fields. */
export async function readGraph(worktreePath: string, base: string | null): Promise<CommitGraph> {
  const refs = base ? ['HEAD', base] : ['HEAD']
  const out = await runGit(worktreePath, [
    'log',
    '--graph',
    '--date-order',
    '-n',
    String(GRAPH_COMMITS),
    '--format=%x1e%h%x1f%s%x1f%an%x1f%ct%x1f%D',
    ...refs,
    '--'
  ])
  const lines: string[] = []
  const commits: GraphCommit[] = []
  for (const line of out.split('\n')) {
    const at = line.indexOf('\x1e')
    // Lines with no commit only carry the graph's connecting lines.
    if (at < 0) {
      if (line.trim()) lines.push(line.trimEnd())
      continue
    }
    const [sha, subject, author, seconds, refNames] = line.slice(at + 1).split('\x1f')
    commits.push({ sha, subject, author, at: Number(seconds) * 1000, refs: refNames ?? '' })
    lines.push(`${line.slice(0, at)}${sha} ${subject} · ${author}${refNames ? ` (${refNames})` : ''}`)
  }
  return { text: lines.join('\n'), commits, base }
}

/** One commit's message, file summary and diff, as `git show` prints it. */
export async function readCommit(worktreePath: string, sha: string): Promise<FileDiff> {
  if (!/^[0-9a-f]{4,40}$/.test(sha)) throw new Error(`not a commit id: ${sha}`)
  const out = await runGit(worktreePath, ['show', '--stat', '--patch', '--format=fuller', '--no-color', sha])
  if (out.length <= MAX_DIFF_CHARS) return { diff: out, truncated: false }
  return { diff: out.slice(0, out.lastIndexOf('\n', MAX_DIFF_CHARS) + 1), truncated: true }
}
