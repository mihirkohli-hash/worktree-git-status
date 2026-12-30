// Reads a branch's GitHub pull request through `gh`. Worker-only: it runs a process.
import { condenseBody } from './comment-body'
import { runGh } from './git'
import { failedRunIds, preferredMergeMethod } from './model'
import type {
  CheckItem,
  CheckOutcome,
  CheckSummary,
  CommentItem,
  MergeMethod,
  PullRequestInfo,
  FileDiff,
  Reviewer,
  ReviewerState,
  ReviewItem,
  ReviewThread
} from './model'

const FIELDS = [
  'number',
  'title',
  'url',
  'state',
  'isDraft',
  'baseRefName',
  'headRefName',
  'reviewDecision',
  'mergeStateStatus',
  'mergeable',
  'statusCheckRollup',
  'reviewRequests',
  'latestReviews',
  'commits',
  'autoMergeRequest',
  'comments',
  'headRefOid',
  'author',
  'body',
  'additions',
  'deletions',
  'changedFiles',
  'labels',
  'assignees',
  'files',
  'createdAt'
].join(',')

const MAX_CHECKS = 60
const MAX_COMMENTS = 10
const MAX_BODY_CHARS = 600
const MAX_THREADS = 50
const MAX_THREAD_COMMENTS = 20
const MAX_REVIEWS = 30
/** Longer descriptions are cut, with the rest left on GitHub, to keep a render within Orca's limits. */
export const MAX_DESCRIPTION_CHARS = 12_000
const MAX_PR_COMMITS = 100
const MAX_PR_FILES = 300

// `gh pr view` has no field for inline review threads, and gives only each person's latest
// review, so threads and every review come from GitHub's GraphQL API. Each comment names its
// review, so the panel nests a review's comments under it.
const THREADS_QUERY = `query($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviews(last: ${MAX_REVIEWS}) {
        nodes { id state body submittedAt author { login __typename } }
      }
      reviewThreads(first: ${MAX_THREADS}) {
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          originalLine
          comments(first: ${MAX_THREAD_COMMENTS}) {
            totalCount
            nodes { author { login __typename } body createdAt url diffHunk pullRequestReview { id } }
          }
        }
      }
    }
  }
}`

/** One entry of `statusCheckRollup`: a GitHub Actions check run or a commit status. */
type RawCheck = {
  __typename?: string
  name?: string
  workflowName?: string
  context?: string
  status?: string
  conclusion?: string | null
  state?: string
  detailsUrl?: string
  targetUrl?: string
}

type RawAuthor = { login?: string } | null | undefined

export type RawPullRequest = {
  number: number
  title: string
  url: string
  state: PullRequestInfo['state']
  isDraft: boolean
  baseRefName: string
  headRefName: string
  reviewDecision?: string | null
  mergeStateStatus?: string
  mergeable?: string
  statusCheckRollup?: RawCheck[] | null
  reviewRequests?: { __typename?: string; login?: string; name?: string; slug?: string }[] | null
  latestReviews?: { state?: string; author?: RawAuthor; submittedAt?: string; body?: string }[] | null
  comments?: { author?: RawAuthor; createdAt?: string; body?: string }[] | null
  commits?: { oid?: string; messageHeadline?: string; committedDate?: string; authors?: { login?: string; name?: string }[] }[] | null
  autoMergeRequest?: unknown
  headRefOid?: string
  author?: RawAuthor
  body?: string
  additions?: number
  deletions?: number
  changedFiles?: number
  labels?: { name?: string }[] | null
  assignees?: { login?: string }[] | null
  files?: { path?: string; additions?: number; deletions?: number; changeType?: string }[] | null
  createdAt?: string
}

function outcomeOf(check: RawCheck): CheckOutcome {
  if (check.__typename === 'StatusContext') {
    // A commit status has only a state.
    const state = check.state ?? 'PENDING'
    return state === 'SUCCESS' ? 'successful' : state === 'PENDING' || state === 'EXPECTED' ? 'pending' : 'failed'
  }
  if (check.status !== 'COMPLETED') return 'pending'
  if (check.conclusion === 'SUCCESS' || check.conclusion === 'NEUTRAL') return 'successful'
  if (check.conclusion === 'SKIPPED') return 'skipped'
  return 'failed'
}

function checkName(check: RawCheck): string {
  const name = check.name ?? check.context ?? 'unnamed check'
  return check.workflowName && check.workflowName !== name ? `${check.workflowName} / ${name}` : name
}

const OUTCOME_ORDER: Record<CheckOutcome, number> = { failed: 0, pending: 1, successful: 2, skipped: 3 }

function listChecks(checks: RawCheck[]): CheckItem[] {
  return checks
    .map((check) => ({ name: checkName(check), outcome: outcomeOf(check), url: check.detailsUrl ?? check.targetUrl ?? null }))
    .sort((a, b) => OUTCOME_ORDER[a.outcome] - OUTCOME_ORDER[b.outcome])
    .slice(0, MAX_CHECKS)
}

/** Drops bots' hidden HTML markers and shortens long text, so a comment stays readable. */
export function shortenBody(body: string | undefined): string {
  return condenseBody(body ?? '', MAX_BODY_CHARS)
}

function timeOf(iso: string | undefined): number {
  const ms = iso ? Date.parse(iso) : NaN
  return Number.isFinite(ms) ? ms : 0
}

function summarizeChecks(checks: RawCheck[]): CheckSummary {
  const summary: CheckSummary = { successful: 0, failed: 0, pending: 0, skipped: 0, failedNames: [] }
  for (const check of checks) {
    const outcome = outcomeOf(check)
    summary[outcome]++
    if (outcome === 'failed' && summary.failedNames.length < 5) {
      summary.failedNames.push(check.name ?? check.context ?? 'unnamed check')
    }
  }
  return summary
}

type RawAuthorTyped = { login?: string; __typename?: string } | null | undefined

type RawReview = { id?: string; state?: string; body?: string; submittedAt?: string; author?: RawAuthorTyped }

type RawThread = {
  id?: string
  isResolved?: boolean
  isOutdated?: boolean
  path?: string
  line?: number | null
  originalLine?: number | null
  comments?: {
    totalCount?: number
    nodes?:
      | {
          author?: RawAuthorTyped
          body?: string
          createdAt?: string
          url?: string
          diffHunk?: string
          pullRequestReview?: { id?: string } | null
        }[]
      | null
  } | null
}

/** How many lines of code to show above a conversation, as GitHub does. */
const HUNK_LINES = 8

/** The last `count` lines of a diff hunk: the commented line and the lines just above it. */
export function lastLines(hunk: string, count: number): string {
  const lines = hunk.replace(/\n+$/, '').split('\n').filter((line) => !line.startsWith('@@'))
  return lines.slice(-count).join('\n')
}

type RawPullRequestNodes = {
  reviews?: { nodes?: RawReview[] | null } | null
  reviewThreads?: { nodes?: RawThread[] | null } | null
}

function pullRequestOf(answer: unknown): RawPullRequestNodes | undefined {
  return (answer as { data?: { repository?: { pullRequest?: RawPullRequestNodes | null } | null } } | null)?.data
    ?.repository?.pullRequest ?? undefined
}

/** Review threads from the GraphQL answer, unresolved first, then by file and line. */
export function parseThreads(answer: unknown): ReviewThread[] {
  return (pullRequestOf(answer)?.reviewThreads?.nodes ?? [])
    .map((t): ReviewThread => {
      const comments = (t.comments?.nodes ?? []).map((c) => ({
        author: c.author?.login ?? 'unknown',
        at: timeOf(c.createdAt),
        body: shortenBody(c.body),
        url: c.url ?? null,
        reviewId: c.pullRequestReview?.id ?? null
      }))
      return {
        id: t.id ?? null,
        path: t.path ?? '',
        line: t.line ?? t.originalLine ?? null,
        resolved: Boolean(t.isResolved),
        outdated: Boolean(t.isOutdated),
        diffHunk: lastLines(t.comments?.nodes?.[0]?.diffHunk ?? '', HUNK_LINES),
        comments,
        moreComments: Math.max(0, (t.comments?.totalCount ?? comments.length) - comments.length)
      }
    })
    .sort(
      (a, b) =>
        Number(a.resolved) - Number(b.resolved) || a.path.localeCompare(b.path) || (a.line ?? 0) - (b.line ?? 0)
    )
}

/**
 * Every submitted review from the GraphQL answer, or null when it holds none, such as an answer
 * from before reviews were asked for. A draft review (PENDING) is only its author's, so it is left out.
 */
export function parseReviews(answer: unknown): ReviewItem[] | null {
  const nodes = pullRequestOf(answer)?.reviews?.nodes
  if (!nodes) return null
  return nodes
    .filter((r) => r.state !== 'PENDING')
    .map(
      (r): ReviewItem => ({
        id: r.id ?? null,
        author: r.author?.login ?? 'unknown',
        state: r.state ?? 'COMMENTED',
        at: timeOf(r.submittedAt),
        body: shortenBody(r.body)
      })
    )
}

async function readThreads(
  worktreePath: string,
  prUrl: string,
  number: number
): Promise<{ threads: ReviewThread[]; reviews: ReviewItem[] | null; bots: string[] }> {
  const repo = repoOf(prUrl)
  if (!repo) return { threads: [], reviews: null, bots: [] }
  const [owner, name] = repo.split('/')
  try {
    const out = await runGh(worktreePath, [
      'api',
      'graphql',
      '-f',
      `query=${THREADS_QUERY}`,
      '-F',
      `owner=${owner}`,
      '-F',
      `repo=${name}`,
      '-F',
      `number=${number}`
    ])
    const answer: unknown = JSON.parse(out)
    return { threads: parseThreads(answer), reviews: parseReviews(answer), bots: botsInThreads(answer) }
  } catch {
    // The merge box still works without threads; GitHub may refuse the query for a token scope.
    return { threads: [], reviews: null, bots: [] }
  }
}

/** Requested reviewers (people and teams) first, then each reviewer's latest review. */
function reviewersOf(raw: RawPullRequest): Reviewer[] {
  const out: Reviewer[] = []
  const seen = new Set<string>()
  for (const r of raw.reviewRequests ?? []) {
    const isTeam = r.__typename === 'Team'
    const name = (isTeam ? (r.slug ?? r.name) : r.login) ?? 'unknown'
    if (seen.has(name)) continue
    seen.add(name)
    out.push({ name, isTeam, state: 'REQUESTED' })
  }
  for (const review of raw.latestReviews ?? []) {
    const name = review.author?.login ?? 'unknown'
    if (seen.has(name)) continue
    seen.add(name)
    const state = review.state as ReviewerState | undefined
    out.push({ name, isTeam: false, state: state && state !== 'REQUESTED' ? state : 'COMMENTED' })
  }
  return out
}

function shortenDescription(body: string | undefined): string {
  const text = (body ?? '').replace(/<!--[\s\S]*?-->/g, '').trim()
  return text.length > MAX_DESCRIPTION_CHARS
    ? `${text.slice(0, MAX_DESCRIPTION_CHARS).trimEnd()}\n\n…the rest is on GitHub.`
    : text
}

/** What `gh pr view` does not give and the reader adds from other calls. */
export type PullRequestExtras = {
  behindBy?: number | null
  autoMergeMethod?: MergeMethod | null
  threads?: ReviewThread[]
  /** Every review, from GraphQL; null falls back to each person's latest review. */
  reviews?: ReviewItem[] | null
  bots?: string[]
  viewer?: string | null
}

export function parsePullRequest(raw: RawPullRequest, extras: PullRequestExtras = {}): PullRequestInfo {
  const { behindBy = null, autoMergeMethod = null, threads = [], bots = [], viewer = null } = extras
  // Approvals count each person's latest review only, as GitHub's merge rules do.
  const reviews = raw.latestReviews ?? []
  const timelineReviews =
    extras.reviews ??
    reviews.map(
      (r): ReviewItem => ({
        id: null,
        author: r.author?.login ?? 'unknown',
        state: r.state ?? 'COMMENTED',
        at: timeOf(r.submittedAt),
        body: shortenBody(r.body)
      })
    )
  const decision = raw.reviewDecision
  return {
    number: raw.number,
    title: raw.title,
    url: raw.url,
    state: raw.state,
    isDraft: raw.isDraft,
    baseRefName: raw.baseRefName,
    headRefName: raw.headRefName,
    headOid: raw.headRefOid ?? null,
    author: raw.author?.login ?? 'unknown',
    createdAt: timeOf(raw.createdAt),
    body: shortenDescription(raw.body),
    additions: raw.additions ?? 0,
    deletions: raw.deletions ?? 0,
    changedFiles: raw.changedFiles ?? raw.files?.length ?? 0,
    labels: (raw.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
    assignees: (raw.assignees ?? []).map((a) => a.login ?? '').filter(Boolean),
    reviewers: reviewersOf(raw),
    prCommits: (raw.commits ?? []).slice(-MAX_PR_COMMITS).map((c) => ({
      sha: (c.oid ?? '').slice(0, 7),
      subject: c.messageHeadline ?? '',
      author: c.authors?.[0]?.login || c.authors?.[0]?.name || 'unknown',
      at: timeOf(c.committedDate)
    })),
    files: (raw.files ?? []).slice(0, MAX_PR_FILES).map((f) => ({
      path: f.path ?? '',
      added: f.additions ?? 0,
      deleted: f.deletions ?? 0,
      change: f.changeType ?? 'MODIFIED'
    })),
    commitCount: raw.commits?.length ?? 0,
    reviewDecision:
      decision === 'APPROVED' || decision === 'CHANGES_REQUESTED' || decision === 'REVIEW_REQUIRED'
        ? decision
        : null,
    approvals: reviews.filter((r) => r.state === 'APPROVED').length,
    changesRequested: reviews.filter((r) => r.state === 'CHANGES_REQUESTED').length,
    pendingReviewers: raw.reviewRequests?.length ?? 0,
    checks: summarizeChecks(raw.statusCheckRollup ?? []),
    mergeState: raw.mergeStateStatus ?? 'UNKNOWN',
    mergeable: raw.mergeable ?? 'UNKNOWN',
    autoMerge: Boolean(raw.autoMergeRequest),
    autoMergeMethod,
    behindBy,
    checkList: listChecks(raw.statusCheckRollup ?? []),
    reviews: [...timelineReviews].sort((a, b) => b.at - a.at),
    comments: (raw.comments ?? [])
      .map(
        (c): CommentItem => ({ author: c.author?.login ?? 'unknown', at: timeOf(c.createdAt), body: shortenBody(c.body) })
      )
      .sort((a, b) => b.at - a.at)
      .slice(0, MAX_COMMENTS),
    threads,
    bots,
    viewer
  }
}

/** The pull request whose head is `branch`, or null when there is none. */
export async function readPullRequest(worktreePath: string, branch: string): Promise<PullRequestInfo | null> {
  // Find the number by branch first, asking for nothing else. Looking up by branch reads every
  // past pull request from that branch, and asking for checks and reviews on all of them makes
  // GitHub time out on long-lived branches such as `develop`.
  let found: { number: number }
  try {
    found = JSON.parse(await runGh(worktreePath, ['pr', 'view', branch, '--json', 'number'])) as {
      number: number
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (/no pull requests? found/i.test(message)) return null
    throw error
  }
  const out = await runGh(worktreePath, ['pr', 'view', String(found.number), '--json', FIELDS])
  const raw = JSON.parse(out) as RawPullRequest
  const pending = Promise.all([readThreads(worktreePath, raw.url, raw.number), readViewer(worktreePath)])
  if (raw.state !== 'OPEN') {
    const [{ threads, reviews, bots }, viewer] = await pending
    return parsePullRequest(raw, { threads, reviews, bots, viewer })
  }
  const [behindBy, method] = await Promise.all([commitsBehind(worktreePath, raw), mergeMethodFor(worktreePath, raw.url)])
  const [{ threads, reviews, bots }, viewer] = await pending
  return parsePullRequest(raw, { behindBy, autoMergeMethod: method, threads, reviews, bots, viewer })
}

/** `owner/repo` from a pull request URL such as https://github.com/acme/web/pull/12. */
export function repoOf(prUrl: string): string | null {
  const match = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/\d+/.exec(prUrl)
  return match ? match[1] : null
}

const MERGE_METHODS_TTL_MS = 10 * 60_000
const mergeMethods = new Map<string, { method: MergeMethod | null; at: number }>()

/** The repository's preferred allowed merge method. Repository settings rarely change, so it is cached. */
async function mergeMethodFor(worktreePath: string, prUrl: string): Promise<MergeMethod | null> {
  const repo = repoOf(prUrl)
  if (!repo) return null
  const cached = mergeMethods.get(repo)
  if (cached && Date.now() - cached.at < MERGE_METHODS_TTL_MS) return cached.method
  try {
    const out = await runGh(worktreePath, [
      'api',
      `repos/${repo}`,
      '--jq',
      '{merge: .allow_merge_commit, squash: .allow_squash_merge, rebase: .allow_rebase_merge}'
    ])
    const allowed = JSON.parse(out) as Record<MergeMethod, boolean>
    const method = preferredMergeMethod(allowed)
    mergeMethods.set(repo, { method, at: Date.now() })
    return method
  } catch {
    return null
  }
}

/**
 * How many base-branch commits the head lacks, from GitHub's compare API. mergeStateStatus says
 * BEHIND only when that alone blocks the merge, so it misses a branch that is also waiting on
 * review; GitHub's own page still shows "out-of-date" then.
 */
async function commitsBehind(worktreePath: string, raw: RawPullRequest): Promise<number | null> {
  if (!raw.headRefOid) return null
  try {
    // Compare commit ids: GitHub's compare answers 404 for a branch name with "/" in it, and the
    // PR's own base commit can be older than the base branch's tip.
    const tip = await runGh(worktreePath, [
      'api',
      `repos/{owner}/{repo}/git/ref/heads/${raw.baseRefName}`,
      '--jq',
      '.object.sha'
    ])
    const path = `repos/{owner}/{repo}/compare/${tip.trim()}...${raw.headRefOid}`
    const out = await runGh(worktreePath, ['api', path, '--jq', '.behind_by'])
    const behind = Number(out.trim())
    return Number.isFinite(behind) ? behind : null
  } catch {
    // A head branch on a fork, or one deleted already, has nothing to compare here.
    return null
  }
}

/** Merges the base branch into the PR's head on GitHub, as its "Update branch" button does. */
export async function updateBranch(worktreePath: string, number: number): Promise<void> {
  await runGh(worktreePath, ['pr', 'update-branch', String(number)])
}

/** Turns GitHub auto-merge on (with `method`) or off for the PR. */
export async function setAutoMerge(
  worktreePath: string,
  number: number,
  enable: boolean,
  method: MergeMethod | null
): Promise<void> {
  if (enable && !method) throw new Error('This repository allows no merge method that auto-merge can use.')
  const args = enable
    ? ['pr', 'merge', String(number), '--auto', `--${method}`]
    : ['pr', 'merge', String(number), '--disable-auto']
  await runGh(worktreePath, args)
}

/** Splits `gh pr diff` output into each file's diff, keyed by the file's new path. */
export function splitPatch(patch: string): Map<string, string> {
  const files = new Map<string, string>()
  const starts = [...patch.matchAll(/^diff --git (.*)$/gm)]
  starts.forEach((match, i) => {
    const end = i + 1 < starts.length ? (starts[i + 1].index ?? patch.length) : patch.length
    const chunk = patch.slice(match.index ?? 0, end)
    const path = renamedTo(chunk) ?? headerPath(match[1])
    if (path !== null) files.set(path, chunk)
  })
  return files
}

const C_ESCAPES: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

/**
 * Reads a name git wrote in C quotes (it quotes names with non-ASCII bytes, tabs, newlines or
 * quotes), from the opening quote at `start`. Answers the name and where it ends, or null.
 */
function readQuoted(text: string, start: number): { value: string; end: number } | null {
  if (text[start] !== '"') return null
  const bytes: number[] = []
  const encoder = new TextEncoder()
  let i = start + 1
  while (i < text.length && text[i] !== '"') {
    if (text[i] !== '\\') {
      const code = text.codePointAt(i) ?? 0
      const char = String.fromCodePoint(code)
      bytes.push(...encoder.encode(char))
      i += char.length
      continue
    }
    const next = text[i + 1] ?? ''
    const octal = /^[0-7]{3}/.exec(text.slice(i + 1, i + 4))
    if (octal) {
      bytes.push(parseInt(octal[0], 8))
      i += 4
    } else {
      bytes.push(C_ESCAPES[next] ?? next.charCodeAt(0))
      i += 2
    }
  }
  if (text[i] !== '"') return null
  return { value: new TextDecoder().decode(new Uint8Array(bytes)), end: i + 1 }
}

/** A name in a diff line: C-quoted, or plain to the end of the line. */
function nameAt(text: string): string {
  return readQuoted(text, 0)?.value ?? text
}

/** The new path of a renamed or copied file, from its `rename to` or `copy to` line. */
function renamedTo(chunk: string): string | null {
  const line = /^(?:rename|copy) to (.*)$/m.exec(chunk)
  return line ? nameAt(line[1]) : null
}

/**
 * The path in a `diff --git a/... b/...` header. A file that is not renamed has the same path on
 * both sides, so a plain header splits where its halves match, even when the path holds " b/".
 */
function headerPath(header: string): string | null {
  const quotedB = header.lastIndexOf(' "b/')
  if (header.endsWith('"') && quotedB >= 0) {
    const b = readQuoted(header, quotedB + 1)
    if (b) return b.value.slice(2)
  }
  if (header.startsWith('a/')) {
    const half = (header.length - 1) / 2
    const left = header.slice(0, half)
    const right = header.slice(half + 1)
    if (Number.isInteger(half) && right.startsWith('b/') && left.slice(2) === right.slice(2)) return left.slice(2)
    const at = header.indexOf(' b/')
    if (at >= 0) return header.slice(at + 3)
  }
  return null
}

const PR_DIFF_CACHE_LIMIT = 8
/** Whole-PR diffs by repository, number and head commit; a new push gets a new key. */
const prDiffs = new Map<string, Map<string, string>>()

/** One file's diff in the pull request, against its base, as GitHub shows it under Files changed. */
export async function readPrFileDiff(
  worktreePath: string,
  pr: Pick<PullRequestInfo, 'url' | 'number' | 'headOid'>,
  path: string,
  maxChars: number
): Promise<FileDiff> {
  const key = `${pr.url}@${pr.headOid ?? ''}`
  let files = prDiffs.get(key)
  if (!files) {
    files = splitPatch(await runGh(worktreePath, ['pr', 'diff', String(pr.number), '--color', 'never']))
    prDiffs.set(key, files)
    // Keep only the newest few PRs' diffs.
    while (prDiffs.size > PR_DIFF_CACHE_LIMIT) prDiffs.delete(prDiffs.keys().next().value as string)
  }
  const diff = files.get(path) ?? ''
  if (diff.length <= maxChars) return { diff, truncated: false }
  return { diff: diff.slice(0, diff.lastIndexOf('\n', maxChars) + 1), truncated: true }
}

/** Runs a GraphQL mutation through gh with string variables. */
async function mutate(worktreePath: string, query: string, variables: Record<string, string>): Promise<void> {
  const args = ['api', 'graphql', '-f', `query=${query}`]
  for (const [name, value] of Object.entries(variables)) args.push('-f', `${name}=${value}`)
  await runGh(worktreePath, args)
}

function requireText(body: string, what: string): string {
  const text = body.trim()
  if (!text) throw new Error(`A ${what} needs some text.`)
  return text
}

/** Adds a reply to an inline review conversation. */
export async function replyToThread(worktreePath: string, threadId: string, body: string): Promise<void> {
  await mutate(
    worktreePath,
    'mutation($thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $thread, body: $body}) { comment { id } } }',
    { thread: threadId, body: requireText(body, 'reply') }
  )
}

/** Marks an inline review conversation resolved, or opens it again. */
export async function setThreadResolved(worktreePath: string, threadId: string, resolved: boolean): Promise<void> {
  const field = resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
  await mutate(worktreePath, `mutation($thread: ID!) { ${field}(input: {threadId: $thread}) { thread { id } } }`, {
    thread: threadId
  })
}

/** Adds a comment to the pull request's conversation. */
export async function commentOnPullRequest(worktreePath: string, number: number, body: string): Promise<void> {
  await runGh(worktreePath, ['pr', 'comment', String(number), '--body', requireText(body, 'comment')])
}

/** Re-runs the failed jobs of each GitHub Actions run behind a failing check; answers how many runs. */
export async function rerunFailedChecks(worktreePath: string, pr: Pick<PullRequestInfo, 'checkList'>): Promise<number> {
  const ids = failedRunIds(pr.checkList)
  if (ids.length === 0) throw new Error('No failing check here runs on GitHub Actions, so there is nothing to re-run from Orca.')
  for (const id of ids) await runGh(worktreePath, ['run', 'rerun', id, '--failed'])
  return ids.length
}

/** Takes the pull request out of draft. */
export async function markReadyForReview(worktreePath: string, number: number): Promise<void> {
  await runGh(worktreePath, ['pr', 'ready', String(number)])
}

/** Merges the pull request now with `method`; keeps its branch, since other worktrees may use it. */
export async function mergePullRequest(worktreePath: string, number: number, method: MergeMethod | null): Promise<void> {
  if (!method) throw new Error('This repository allows no merge method that Orca can use.')
  await runGh(worktreePath, ['pr', 'merge', String(number), `--${method}`])
}

/** Logins the GraphQL answer types as Bot, such as GitHub apps that review code. */
export function botsInThreads(answer: unknown): string[] {
  const pr = pullRequestOf(answer)
  const authors = [
    ...(pr?.reviews?.nodes ?? []).map((review) => review.author),
    ...(pr?.reviewThreads?.nodes ?? []).flatMap((thread) => (thread.comments?.nodes ?? []).map((c) => c.author))
  ]
  const bots = new Set<string>()
  for (const author of authors) {
    if (author?.__typename === 'Bot' && author.login) bots.add(author.login)
  }
  return [...bots]
}

let viewerLogin: Promise<string | null> | null = null

/** The signed-in gh user, asked once per worker. */
export function readViewer(worktreePath: string): Promise<string | null> {
  viewerLogin ??= runGh(worktreePath, ['api', 'user', '--jq', '.login'])
    .then((out) => out.trim() || null)
    .catch(() => {
      // Ask again next time rather than remember a failure such as being signed out.
      viewerLogin = null
      return null
    })
  return viewerLogin
}
