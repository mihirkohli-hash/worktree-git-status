import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import {
  chooseRemote,
  commitStaged,
  commonGitDir,
  discardPath,
  MAX_DIFF_CHARS,
  MAX_FILES,
  parseNumstat,
  parseStatus,
  pushBranch,
  readCommit,
  readFileDiff,
  readGraph,
  readStatus,
  runGit,
  stagePaths,
  unstagePaths
} from './git'

const COMMIT = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m']

async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'wgs-git-')))
}

async function initRepo(root: string): Promise<string> {
  const main = join(root, 'main')
  await runGit(root, ['init', '-q', '-b', 'main', main])
  await writeFile(join(main, 'a.txt'), 'one\n')
  await runGit(main, ['add', 'a.txt'])
  await runGit(main, [...COMMIT, 'init'])
  return main
}

test('parses branch headers, staged and unstaged sides, renames, conflicts and untracked files', () => {
  const raw = [
    '# branch.oid 1234567890abcdef1234567890abcdef12345678',
    '# branch.head feature/login',
    '# branch.upstream origin/feature/login',
    '# branch.ab +2 -3',
    '1 MM N... 100644 100644 100644 aaa bbb src/app.ts',
    '1 .D N... 100644 100644 000000 aaa aaa docs/old notes.md',
    '2 R. N... 100644 100644 100644 aaa aaa R100 src/new.ts',
    'src/old.ts',
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc src/merge.ts',
    '? scratch/',
    ''
  ].join('\0')
  const file = (path: string, code: string, origPath: string | null = null) => ({
    path,
    origPath,
    code,
    added: null,
    deleted: null
  })

  assert.deepEqual(parseStatus(raw), {
    branch: 'feature/login',
    head: '1234567',
    upstream: 'origin/feature/login',
    ahead: 2,
    behind: 3,
    conflicted: [file('src/merge.ts', 'UU')],
    staged: [file('src/app.ts', 'M'), file('src/new.ts', 'R', 'src/old.ts')],
    unstaged: [file('src/app.ts', 'M'), file('docs/old notes.md', 'D')],
    untracked: [file('scratch/', '?')],
    truncated: 0,
    remote: null,
    commitsBase: null,
    commits: []
  })
})

test('reads a detached HEAD before the first commit as nulls', () => {
  const status = parseStatus('# branch.oid (initial)\0# branch.head (detached)\0')
  assert.equal(status.head, null)
  assert.equal(status.branch, null)
})

test('stops listing files past the cap and counts the rest', () => {
  const raw = ['? a', '? b', '? c', '1 M. N... 100644 100644 100644 x y d'].join('\0')
  const status = parseStatus(raw, 2)
  assert.deepEqual(
    status.untracked.map((f) => f.path),
    ['a', 'b']
  )
  assert.deepEqual(status.staged, [])
  assert.equal(status.truncated, 2)
})

test('parses line counts, with null for binaries and the new path for renames', () => {
  const raw = ['12\t3\tsrc/app.ts', '-\t-\tlogo.png', '4\t0\t', 'src/old.ts', 'src/new.ts', ''].join('\0')
  assert.deepEqual(
    [...parseNumstat(raw)],
    [
      ['src/app.ts', { added: 12, deleted: 3 }],
      ['logo.png', { added: null, deleted: null }],
      ['src/new.ts', { added: 4, deleted: 0 }]
    ]
  )
})

test('reads a linked worktree with line counts, diffs and the shared .git folder', async () => {
  const root = await tempDir()
  try {
    const main = await initRepo(root)
    const linked = join(root, 'linked')
    await runGit(main, ['worktree', 'add', '-q', '-b', 'feature', linked])
    await writeFile(join(linked, 'a.txt'), 'two\nthree\n')
    await writeFile(join(linked, 'b.txt'), 'new\n')
    await runGit(linked, ['add', 'b.txt'])
    await writeFile(join(linked, 'c.txt'), 'x\ny\n')

    const status = await readStatus(linked)
    assert.equal(status.branch, 'feature')
    assert.deepEqual(status.staged, [{ path: 'b.txt', origPath: null, code: 'A', added: 1, deleted: 0 }])
    assert.deepEqual(status.unstaged, [{ path: 'a.txt', origPath: null, code: 'M', added: 2, deleted: 1 }])
    assert.deepEqual(status.untracked, [{ path: 'c.txt', origPath: null, code: '?', added: 2, deleted: 0 }])
    // No remote, so there is nothing to compare commits with.
    assert.equal(status.commitsBase, null)
    assert.equal(await commonGitDir(linked), join(main, '.git'))

    const changed = await readFileDiff(linked, { path: 'a.txt', origPath: null, kind: 'unstaged' })
    assert.ok(changed.diff.includes('-one\n+two\n+three\n'), changed.diff)
    assert.equal(changed.truncated, false)
    const staged = await readFileDiff(linked, { path: 'b.txt', origPath: null, kind: 'staged' })
    assert.ok(staged.diff.includes('+new\n'), staged.diff)
    const fresh = await readFileDiff(linked, { path: 'c.txt', origPath: null, kind: 'untracked' })
    assert.ok(fresh.diff.includes('+x\n+y\n'), fresh.diff)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('lists commits not yet on the remote default branch', async () => {
  const root = await tempDir()
  try {
    const main = await initRepo(root)
    const clone = join(root, 'clone')
    // A clone has origin/HEAD, which an unpushed branch is compared with.
    await runGit(root, ['clone', '-q', main, clone])
    await runGit(clone, ['switch', '-q', '-c', 'feature'])
    await writeFile(join(clone, 'a.txt'), 'changed\n')
    await runGit(clone, [...COMMIT, 'change a', 'a.txt'])

    const status = await readStatus(clone)
    assert.equal(status.upstream, null)
    assert.equal(status.remote, 'origin')
    assert.equal(status.commitsBase, 'origin/main')
    assert.deepEqual(
      status.commits.map((c) => c.subject),
      ['change a']
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('picks the remote of the upstream, then the configured default, then the only or origin', () => {
  assert.equal(chooseRemote(['origin', 'fork'], 'fork/feature', null), 'fork')
  // The longest matching remote name owns an upstream such as team/fork/main.
  assert.equal(chooseRemote(['team', 'team/fork'], 'team/fork/main', null), 'team/fork')
  assert.equal(chooseRemote(['origin', 'upstream'], null, 'upstream'), 'upstream')
  assert.equal(chooseRemote(['upstream'], null, null), 'upstream')
  assert.equal(chooseRemote(['fork', 'origin'], null, null), 'origin')
  assert.equal(chooseRemote(['fork', 'mirror'], null, 'gone'), 'fork')
  assert.equal(chooseRemote([], null, null), null)
})

test('compares a branch with a remote that is not called origin', async () => {
  const root = await tempDir()
  try {
    const main = await initRepo(root)
    const clone = join(root, 'clone')
    await runGit(root, ['clone', '-q', '-o', 'upstream', main, clone])
    await runGit(clone, ['switch', '-q', '-c', 'feature'])
    await writeFile(join(clone, 'a.txt'), 'changed\n')
    await runGit(clone, [...COMMIT, 'change a', 'a.txt'])

    const status = await readStatus(clone)
    assert.equal(status.remote, 'upstream')
    assert.equal(status.commitsBase, 'upstream/main')
    assert.deepEqual(status.commits.map((c) => c.subject), ['change a'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** A repository in its own temporary folder with one commit of a.txt, removed afterwards. */
async function withRepo(run: (main: string, root: string) => Promise<void>): Promise<void> {
  const root = await tempDir()
  try {
    const main = await initRepo(root)
    await identify(main)
    await run(main, root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** `commitStaged` runs plain `git commit`, so the repository needs its own identity. */
async function identify(repo: string): Promise<void> {
  await runGit(repo, ['config', 'user.name', 'Test'])
  await runGit(repo, ['config', 'user.email', 'test@example.com'])
  await runGit(repo, ['config', 'commit.gpgsign', 'false'])
}

const paths = (list: readonly { path: string }[]) => list.map((f) => f.path)

test('reads every unmerged code as a conflict, keeping spaces in the path', () => {
  const codes = ['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']
  const raw = codes.map((xy) => `u ${xy} N... 100644 100644 100644 100644 a b c dir/my ${xy} file.ts`).join('\0')
  const status = parseStatus(raw)
  assert.deepEqual(
    status.conflicted.map((f) => [f.code, f.path]),
    codes.map((xy) => [xy, `dir/my ${xy} file.ts`])
  )
  assert.deepEqual([status.staged.length, status.unstaged.length], [0, 0])
})

test('takes copy and rename old paths from the next record, even one that looks like a record', () => {
  const raw = [
    '2 C. N... 100644 100644 100644 a a C75 copy of it.ts',
    '? not untracked.ts',
    '2 RM N... 100644 100644 100644 a a R90 new name.ts',
    '1 old name.ts',
    '? real.ts'
  ].join('\0')
  const status = parseStatus(raw)
  assert.deepEqual(
    status.staged.map((f) => [f.code, f.path, f.origPath]),
    [
      ['C', 'copy of it.ts', '? not untracked.ts'],
      ['R', 'new name.ts', '1 old name.ts']
    ]
  )
  assert.deepEqual(
    status.unstaged.map((f) => [f.code, f.path, f.origPath]),
    [['M', 'new name.ts', '1 old name.ts']]
  )
  assert.deepEqual(paths(status.untracked), ['real.ts'])
})

test('keeps newlines, unicode, tabs and leading dashes in paths, and skips ignored entries', () => {
  const status = parseStatus('? line\nbreak\0? café ☕.txt\0? -rf\0? tab\there\0! node_modules/\0')
  assert.deepEqual(paths(status.untracked), ['line\nbreak', 'café ☕.txt', '-rf', 'tab\there'])
  assert.equal(status.truncated, 0)
})

test('answers an empty status for empty output, and ignores an unknown header or malformed counts', () => {
  const empty = parseStatus('')
  assert.deepEqual([empty.branch, empty.head, empty.upstream, empty.ahead, empty.behind, empty.truncated], [null, null, null, 0, 0, 0])
  const odd = parseStatus('# branch.ab +? -?\0# stash 3\0')
  assert.deepEqual([odd.ahead, odd.behind], [0, 0])
})

test('caps the files of all lists together and counts each side left out', () => {
  const full = Array.from({ length: MAX_FILES }, (_, i) => `? f${i}`).join('\0')
  assert.equal(parseStatus(full).truncated, 0)
  const over = parseStatus(`${full}\x001 MM N... 1 1 1 a b both.ts`)
  assert.equal(over.untracked.length, 200)
  assert.equal(over.truncated, 2)
  assert.deepEqual([over.staged.length, over.unstaged.length], [0, 0])
})

test('parses empty numstat output, and keeps tabs and newlines inside a path', () => {
  assert.equal(parseNumstat('').size, 0)
  assert.deepEqual(
    [...parseNumstat('1\t2\ta\tb\nc\x00-\t-\t\x00old.png\x00new.png\x003\t4\tafter.ts\x00')],
    [
      ['a\tb\nc', { added: 1, deleted: 2 }],
      ['new.png', { added: null, deleted: null }],
      ['after.ts', { added: 3, deleted: 4 }]
    ]
  )
})

test('ignores a remote that only shares a prefix with the upstream, and a local upstream branch', () => {
  assert.equal(chooseRemote(['or', 'fork'], 'origin/main', 'fork'), 'fork')
  assert.equal(chooseRemote(['fork', 'origin'], 'main', null), 'origin')
  assert.equal(chooseRemote([], 'origin/main', 'origin'), null)
})

test('reads a repository with no commits, with its staged file and line count', async () => {
  const root = await tempDir()
  try {
    await runGit(root, ['init', '-q', '-b', 'main'])
    await writeFile(join(root, 'first.txt'), 'a\nb\n')
    await runGit(root, ['add', 'first.txt'])
    const status = await readStatus(root)
    assert.deepEqual([status.branch, status.head, status.remote, status.commitsBase], ['main', null, null, null])
    assert.deepEqual(status.staged, [{ path: 'first.txt', origPath: null, code: 'A', added: 2, deleted: 0 }])
    assert.deepEqual(status.commits, [])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('reads a detached HEAD as no branch with its short commit id', async () => {
  await withRepo(async (main) => {
    await runGit(main, ['switch', '-q', '--detach'])
    const status = await readStatus(main)
    assert.equal(status.branch, null)
    assert.equal(status.head?.length, 7)
    assert.equal(status.upstream, null)
  })
})

test('counts untracked lines with and without a final newline, and none for binaries, huge files or folders', async () => {
  await withRepo(async (main) => {
    await writeFile(join(main, 'empty.txt'), '')
    await writeFile(join(main, 'no-newline.txt'), 'a\nb')
    await writeFile(join(main, 'binary.bin'), 'a\0b\n')
    await writeFile(join(main, 'limit.txt'), 'x'.repeat(1024 * 1024))
    await writeFile(join(main, 'huge.txt'), 'x'.repeat(1024 * 1024 + 1))
    await mkdir(join(main, 'folder'))
    await writeFile(join(main, 'folder', 'in.txt'), 'x\n')
    const status = await readStatus(main)
    assert.deepEqual(
      status.untracked.map((f) => [f.path, f.added, f.deleted]),
      [
        ['binary.bin', null, null],
        ['empty.txt', 0, 0],
        ['folder/', null, null],
        ['huge.txt', null, null],
        ['limit.txt', 1, 0],
        ['no-newline.txt', 2, 0]
      ]
    )
  })
})

test('reads a staged rename of a path with spaces and unicode, and diffs it as a rename', async () => {
  await withRepo(async (main) => {
    await runGit(main, ['mv', 'a.txt', 'né w.txt'])
    const status = await readStatus(main)
    assert.deepEqual(status.staged, [{ path: 'né w.txt', origPath: 'a.txt', code: 'R', added: 0, deleted: 0 }])
    const { diff } = await readFileDiff(main, { path: 'né w.txt', origPath: 'a.txt', kind: 'staged' })
    assert.ok(diff.includes('similarity index 100%\nrename from a.txt\n'), diff)
  })
})

test('reads and diffs a deleted file', async () => {
  await withRepo(async (main) => {
    await rm(join(main, 'a.txt'))
    const status = await readStatus(main)
    assert.deepEqual(status.unstaged, [{ path: 'a.txt', origPath: null, code: 'D', added: 0, deleted: 1 }])
    const { diff } = await readFileDiff(main, { path: 'a.txt', origPath: null, kind: 'unstaged' })
    assert.ok(diff.includes('deleted file mode'), diff)
    assert.ok(diff.endsWith('-one\n'), diff)
  })
})

test('reads and diffs a real merge conflict', async () => {
  await withRepo(async (main) => {
    await runGit(main, ['switch', '-q', '-c', 'other'])
    await writeFile(join(main, 'a.txt'), 'theirs\n')
    await runGit(main, [...COMMIT, 'theirs', 'a.txt'])
    await runGit(main, ['switch', '-q', 'main'])
    await writeFile(join(main, 'a.txt'), 'ours\n')
    await runGit(main, [...COMMIT, 'ours', 'a.txt'])
    // A conflicting merge exits 1.
    await runGit(main, ['merge', '-q', 'other'], [1])
    const status = await readStatus(main)
    assert.deepEqual(status.conflicted.map((f) => [f.code, f.path]), [['UU', 'a.txt']])
    assert.deepEqual([status.staged.length, status.unstaged.length], [0, 0])
    const { diff } = await readFileDiff(main, { path: 'a.txt', origPath: null, kind: 'conflicted' })
    assert.ok(diff.includes('<<<<<<< HEAD'), diff)
  })
})

test('cuts a long diff at a line end and says so', async () => {
  await withRepo(async (main) => {
    await writeFile(join(main, 'long.txt'), 'abcdefghi\n'.repeat(MAX_DIFF_CHARS / 5))
    const cut = await readFileDiff(main, { path: 'long.txt', origPath: null, kind: 'untracked' })
    assert.equal(cut.truncated, true)
    assert.ok(cut.diff.endsWith('+abcdefghi\n'))
    assert.ok(cut.diff.length > 59_980 && cut.diff.length <= 60_001, String(cut.diff.length))

    await stagePaths(main, ['long.txt'])
    await commitStaged(main, 'long')
    const head = (await runGit(main, ['rev-parse', 'HEAD'])).trim()
    const commit = await readCommit(main, head)
    assert.equal(commit.truncated, true)
    assert.ok(commit.diff.endsWith('\n') && commit.diff.length <= 60_001)
  })
})

test('diffs, stages, unstages and discards files whose names start with a dash', async () => {
  await withRepo(async (main) => {
    await writeFile(join(main, '-rf'), 'x\n')
    await writeFile(join(main, '--force'), 'y\n')
    const fresh = await readFileDiff(main, { path: '-rf', origPath: null, kind: 'untracked' })
    assert.ok(fresh.diff.includes('+x\n'), fresh.diff)
    await stagePaths(main, ['-rf', '--force'])
    assert.deepEqual(paths((await readStatus(main)).staged), ['--force', '-rf'])
    await unstagePaths(main, ['-rf'])
    assert.deepEqual(paths((await readStatus(main)).untracked), ['-rf'])
    await discardPath(main, '-rf', true)
    const after = await readStatus(main)
    assert.deepEqual([paths(after.staged), paths(after.untracked)], [['--force'], []])
  })
})

test('stages a deletion, and unstaging keeps the edit in the working tree', async () => {
  await withRepo(async (main) => {
    await rm(join(main, 'a.txt'))
    await stagePaths(main, ['a.txt'])
    assert.deepEqual((await readStatus(main)).staged.map((f) => f.code), ['D'])
    await unstagePaths(main, ['a.txt'])
    const status = await readStatus(main)
    assert.deepEqual([status.staged.length, status.unstaged.map((f) => f.code)], [0, ['D']])
  })
})

test('discards only unstaged edits, keeping the staged version', async () => {
  await withRepo(async (main) => {
    await writeFile(join(main, 'a.txt'), 'staged\n')
    await stagePaths(main, ['a.txt'])
    await writeFile(join(main, 'a.txt'), 'unstaged\n')
    await discardPath(main, 'a.txt', false)
    assert.equal(await readFile(join(main, 'a.txt'), 'utf8'), 'staged\n')
  })
})

test('discards an untracked folder and leaves other untracked files', async () => {
  await withRepo(async (main) => {
    await mkdir(join(main, 'new dir'))
    await writeFile(join(main, 'new dir', 'x'), 'x\n')
    await writeFile(join(main, 'keep'), 'k\n')
    await discardPath(main, 'new dir/', true)
    await assert.rejects(stat(join(main, 'new dir')))
    assert.equal(await readFile(join(main, 'keep'), 'utf8'), 'k\n')
  })
})

test('commits only what is staged and answers git’s first line, keeping a dash-led message', async () => {
  await withRepo(async (main) => {
    await assert.rejects(commitStaged(main, 'nothing'))
    await writeFile(join(main, 'b.txt'), 'b\n')
    await writeFile(join(main, 'c.txt'), 'c\n')
    await stagePaths(main, ['b.txt'])
    const line = await commitStaged(main, '--amend')
    assert.ok(/^\[main [0-9a-f]+\] --amend$/.test(line), line)
    assert.deepEqual(paths((await readStatus(main)).untracked), ['c.txt'])
    assert.equal(await runGit(main, ['rev-list', '--count', 'HEAD']), '2\n')
  })
})

test('publishes a branch without an upstream, then pushes to it and never forces', async () => {
  await withRepo(async (main, root) => {
    const bare = join(root, 'bare.git')
    await runGit(root, ['clone', '-q', '--bare', main, bare])
    const clone = join(root, 'clone')
    await runGit(root, ['clone', '-q', bare, clone])
    await identify(clone)
    await runGit(clone, ['switch', '-q', '-c', 'feature'])

    await pushBranch(clone, false, 'origin')
    assert.equal((await readStatus(clone)).upstream, 'origin/feature')

    await writeFile(join(clone, 'a.txt'), 'two\n')
    await runGit(clone, [...COMMIT, 'two', 'a.txt'])
    await pushBranch(clone, true, 'origin')
    const pushed = await runGit(bare, ['rev-parse', 'feature'])
    assert.equal(pushed, await runGit(clone, ['rev-parse', 'HEAD']))

    // Rewritten history is not a fast-forward, so the remote must keep its commit.
    await runGit(clone, [...COMMIT, 'rewritten', '--amend'])
    await assert.rejects(pushBranch(clone, true, 'origin'), /rejected/)
    assert.equal(await runGit(bare, ['rev-parse', 'feature']), pushed)
  })
})

test('refuses to publish when there is no remote', async () => {
  await assert.rejects(pushBranch('/', false, null), /This repository has no remote to push to\./)
  await assert.rejects(pushBranch('/', false, ''), /This repository has no remote to push to\./)
})

test('refuses anything but a lowercase hex commit id', async () => {
  const bad = ['', 'abc', 'HEAD', 'main', '--output=x', '-p', 'HEAD;rm', 'abcd;rm -rf /', 'abcd..ef01', 'abcd^', 'ABCDEF1', 'abcd\n', 'a'.repeat(41)]
  for (const sha of bad) await assert.rejects(readCommit('/', sha), /not a commit id/)
})

test('shows one commit by a short or full id', async () => {
  await withRepo(async (main) => {
    const head = (await runGit(main, ['rev-parse', 'HEAD'])).trim()
    for (const sha of [head, head.slice(0, 4)]) {
      const shown = await readCommit(main, sha)
      assert.equal(shown.truncated, false)
      assert.ok(shown.diff.includes('    init\n') && shown.diff.includes('+one\n'), shown.diff)
    }
  })
})

test('finds the shared .git folder of a main checkout from a subfolder', async () => {
  await withRepo(async (main) => {
    await mkdir(join(main, 'sub'))
    assert.equal(await commonGitDir(join(main, 'sub')), join(main, '.git'))
  })
})

test('draws the branch next to its base, with refs, newest first', async () => {
  await withRepo(async (main) => {
    await runGit(main, ['switch', '-q', '-c', 'feature'])
    await writeFile(join(main, 'b.txt'), 'b\n')
    await runGit(main, ['add', 'b.txt'])
    await runGit(main, [...COMMIT, 'add b (x)'])
    const graph = await readGraph(main, 'main')
    assert.equal(graph.base, 'main')
    assert.deepEqual(
      graph.commits.map((c) => [c.subject, c.author, c.refs]),
      [
        ['add b (x)', 'Test', 'HEAD -> feature'],
        ['init', 'Test', 'main']
      ]
    )
    assert.ok(graph.text.startsWith('* '), graph.text)
    assert.ok(graph.text.includes('add b (x) · Test (HEAD -> feature)'), graph.text)
    assert.equal((await readGraph(main, null)).base, null)
  })
})

test('treats file names with pattern characters as plain names when discarding, staging and diffing', async () => {
  await withRepo(async (main) => {
    // Next.js route files like [id].tsx are common; as a pattern, [id] would also match i, d.
    for (const name of ['i.txt', '[id].txt', 'keep.md']) await writeFile(join(main, name), 'one\n')
    await runGit(main, ['add', '--', 'i.txt', '[id].txt', 'keep.md'])
    await runGit(main, [...COMMIT, 'files'])
    await writeFile(join(main, 'i.txt'), 'edited\n')
    await writeFile(join(main, '[id].txt'), 'edited\n')

    const diff = await readFileDiff(main, { path: '[id].txt', origPath: null, kind: 'unstaged' })
    assert.ok(diff.diff.includes('[id].txt') && !diff.diff.includes('a/i.txt'), diff.diff)

    await stagePaths(main, ['[id].txt'])
    assert.deepEqual(paths((await readStatus(main)).staged), ['[id].txt'])
    await unstagePaths(main, ['[id].txt'])
    assert.deepEqual(paths((await readStatus(main)).staged), [])

    await discardPath(main, '[id].txt', false)
    assert.equal(await readFile(join(main, '[id].txt'), 'utf8'), 'one\n')
    assert.equal(await readFile(join(main, 'i.txt'), 'utf8'), 'edited\n')

    // An untracked file named *.md is deleted alone, not every .md file.
    await writeFile(join(main, '*.md'), 'x\n')
    await writeFile(join(main, 'new.md'), 'y\n')
    await discardPath(main, '*.md', true)
    assert.deepEqual(paths((await readStatus(main)).untracked), ['new.md'])
  })
})

test('unstages a file in a repository with no commits yet, keeping it as a new file', async () => {
  const root = await tempDir()
  try {
    const repo = join(root, 'empty')
    await runGit(root, ['init', '-q', '-b', 'main', repo])
    await writeFile(join(repo, 'a.txt'), 'one\n')
    await writeFile(join(repo, 'b.txt'), 'two\n')
    await stagePaths(repo, ['a.txt', 'b.txt'])
    await unstagePaths(repo, ['a.txt'])
    const status = await readStatus(repo)
    assert.deepEqual([paths(status.staged), paths(status.untracked)], [['b.txt'], ['a.txt']])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
