// Shapes and pure helpers shared by the panel and the worker. Nothing here touches Node or Orca,
// so the panel can import it too.

export type FileChange = {
  /** Path relative to the worktree root, with forward slashes. */
  path: string
  /** The old path of a rename or copy, else null. */
  origPath: string | null
  /** Git's status letter: M, A, D, R, C, T, ?, or a two-letter conflict code such as UU. */
  code: string
  /** Lines added and deleted; null for a binary file, a folder, or when git gives no count. */
  added: number | null
  deleted: number | null
}

/** Which side of a change a file is listed under; picks which diff git shows. */
export type ChangeKind = 'conflicted' | 'staged' | 'unstaged' | 'untracked'

export type CommitInfo = {
  sha: string
  subject: string
  /** Commit time in ms since the epoch. */
  at: number
}

export type GitStatus = {
  /** Null when HEAD is detached. */
  branch: string | null
  /** Short commit id, or null before the first commit. */
  head: string | null
  upstream: string | null
  ahead: number
  behind: number
  conflicted: FileChange[]
  staged: FileChange[]
  unstaged: FileChange[]
  untracked: FileChange[]
  /** Files left out past the per-worktree cap, so a huge change set cannot flood the panel. */
  truncated: number
  /** The remote this branch pushes to (see `chooseRemote`); null when the repository has none. */
  remote: string | null
  /** The branch the commits below are compared with: the upstream, else the remote's default. */
  commitsBase: string | null
  /** Newest first: commits on this branch that are not on `commitsBase`, at most 20. */
  commits: CommitInfo[]
}

export type GraphCommit = {
  sha: string
  subject: string
  author: string
  /** Commit time in ms since the epoch. */
  at: number
  /** Branch and tag names on it, as `git log --format=%D` prints them. */
  refs: string
}

export type CommitGraph = {
  /** `git log --graph` lines: the graph drawing, then each commit's id, subject and author. */
  text: string
  commits: GraphCommit[]
  /** The branch drawn next to HEAD, or null when there is none to compare with. */
  base: string | null
}

export type FileDiff = {
  /** Unified diff text, as `git diff` prints it. */
  diff: string
  /** The diff was cut to keep the panel fast; the side-by-side tab shows all of it. */
  truncated: boolean
}

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'

export type AgentInfo = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  /** When the agent entered `state`, in ms since the epoch. */
  since: number
}

export type WorktreeView = {
  workspaceId: string
  name: string
  project: string | null
  /** Orca's id for the repository; worktrees that share it are related. */
  projectId: string | null
  path: string
  /** Null until the first `git status` finishes. */
  git: GitStatus | null
  gitError: string | null
  agents: AgentInfo[]
  /** When the git status or the agents last changed. */
  updatedAt: number
}

export type Snapshot = { worktrees: WorktreeView[] }

export type CheckSummary = {
  successful: number
  failed: number
  /** Queued or still running. */
  pending: number
  skipped: number
  /** Names of failing checks, at most 5. */
  failedNames: string[]
}

export type CheckOutcome = 'successful' | 'failed' | 'pending' | 'skipped'

export type MergeMethod = 'merge' | 'squash' | 'rebase'

/** The method auto-merge uses: a merge commit when the repository allows it, else squash, else rebase. */
export function preferredMergeMethod(allowed: Record<MergeMethod, boolean>): MergeMethod | null {
  const order: MergeMethod[] = ['merge', 'squash', 'rebase']
  return order.find((method) => allowed[method]) ?? null
}

export type CheckItem = {
  name: string
  outcome: CheckOutcome
  /** The check's log page on GitHub or the CI provider; null when it has none. */
  url: string | null
}

export type ReviewItem = {
  /** GitHub's id for the review; null when it came from `gh pr view`, which gives none. */
  id: string | null
  author: string
  /** APPROVED, CHANGES_REQUESTED, COMMENTED or DISMISSED. */
  state: string
  /** When it was submitted, in ms since the epoch. */
  at: number
  /** Its text, shortened. */
  body: string
}

export type CommentItem = { author: string; at: number; body: string }

export type ThreadComment = CommentItem & {
  /** The comment on GitHub; null when GitHub gives none. */
  url: string | null
  /** The review it was written in; null when GitHub gives none. */
  reviewId: string | null
}

/** One inline review conversation on a line of code, with its replies. */
export type ReviewThread = {
  /** GitHub's id for the thread, used to reply to it or resolve it; null in older answers. */
  id: string | null
  path: string
  /** The line in the current diff; for an outdated thread, the line it was left on. */
  line: number | null
  resolved: boolean
  /** The code it was left on has changed since. */
  outdated: boolean
  /** The lines of the diff the conversation was left on, ending at its line; empty when GitHub gives none. */
  diffHunk: string
  /** Oldest first, as GitHub shows a conversation. */
  comments: ThreadComment[]
  /** Replies left out past the per-thread cap. */
  moreComments: number
}

export type PrCommit = { sha: string; subject: string; author: string; at: number }

/** A file the pull request changes, against its base branch. */
export type PrFile = { path: string; added: number; deleted: number; change: string }

export type ReviewerState = 'REQUESTED' | 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED'

/** Someone asked to review, or who reviewed, with where they stand now. */
export type Reviewer = { name: string; isTeam: boolean; state: ReviewerState }

/** The parts of a GitHub pull request that its page shows. */
export type PullRequestInfo = {
  number: number
  title: string
  url: string
  state: 'OPEN' | 'CLOSED' | 'MERGED'
  isDraft: boolean
  baseRefName: string
  headRefName: string
  /** The head commit GitHub knows; a per-file PR diff is cached by it. */
  headOid: string | null
  author: string
  /** When it was opened, in ms since the epoch. */
  createdAt: number
  /** Its description, as Markdown, shortened past MAX_DESCRIPTION_CHARS. */
  body: string
  /** Lines and files the whole pull request changes. */
  additions: number
  deletions: number
  changedFiles: number
  labels: string[]
  assignees: string[]
  /** Requested reviewers first, then those who reviewed. */
  reviewers: Reviewer[]
  /** The PR's commits, oldest first, as GitHub lists them. */
  prCommits: PrCommit[]
  /** The files it changes, as GitHub lists them. */
  files: PrFile[]
  commitCount: number
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  approvals: number
  changesRequested: number
  /** People and teams asked to review who have not answered yet. */
  pendingReviewers: number
  checks: CheckSummary
  /** GitHub's mergeStateStatus: CLEAN, BEHIND, BLOCKED, DIRTY, UNSTABLE, HAS_HOOKS, DRAFT or UNKNOWN. */
  mergeState: string
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable: string
  /** GitHub will merge it by itself once reviews and required checks pass. */
  autoMerge: boolean
  /** How auto-merge would merge it, from the repository's allowed methods; null when unknown. */
  autoMergeMethod: MergeMethod | null
  /** Commits on the base branch that the head does not have; null when unknown. */
  behindBy: number | null
  /** Every check, failing first, at most 60. */
  checkList: CheckItem[]
  /** Each reviewer's latest review, newest first. */
  reviews: ReviewItem[]
  /** The newest conversation comments, newest first, at most 10. */
  comments: CommentItem[]
  /** Inline review conversations, unresolved first. */
  threads: ReviewThread[]
  /** Logins GitHub reports as bots in this pull request. */
  bots: string[]
  /** The signed-in `gh` user, to mark their own comments; null when unknown. */
  viewer: string | null
}

export type PullRequestState = {
  /** Null when the branch has no pull request. */
  pr: PullRequestInfo | null
  error: string | null
  fetchedAt: number
}

export type StatusTone = 'success' | 'warning' | 'danger' | 'neutral'

export type StatusRow = {
  tone: StatusTone
  icon: 'check' | 'close' | 'warning' | 'activity' | 'info'
  title: string
  detail: string
}

function counted(parts: [number, string][]): string {
  return parts
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`)
    .join(', ')
}

/** The rows of GitHub's merge box for an open pull request: reviews, checks, branch, merge. */
export function mergeStatus(pr: PullRequestInfo): StatusRow[] {
  const rows: StatusRow[] = []

  const reviews = counted([
    [pr.approvals, pr.approvals === 1 ? 'approval' : 'approvals'],
    [pr.changesRequested, 'requesting changes'],
    [pr.pendingReviewers, pr.pendingReviewers === 1 ? 'pending review' : 'pending reviews']
  ])
  if (pr.reviewDecision === 'APPROVED') {
    rows.push({ tone: 'success', icon: 'check', title: 'Changes approved', detail: reviews })
  } else if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    rows.push({ tone: 'danger', icon: 'close', title: 'Changes requested', detail: reviews })
  } else if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    rows.push({
      tone: 'danger',
      icon: 'close',
      title: 'Review required',
      detail: reviews || 'At least 1 approving review is required.'
    })
  } else {
    rows.push({ tone: 'neutral', icon: 'info', title: 'No review required', detail: reviews })
  }

  const c = pr.checks
  const checkCounts = counted([
    [c.failed, 'failing'],
    [c.pending, 'pending'],
    [c.skipped, 'skipped'],
    [c.successful, 'successful']
  ])
  if (c.failed + c.pending + c.skipped + c.successful === 0) {
    rows.push({ tone: 'neutral', icon: 'info', title: 'No checks', detail: '' })
  } else if (c.failed > 0) {
    const names = c.failedNames.length ? `. Failing: ${c.failedNames.join(', ')}` : ''
    rows.push({
      tone: 'danger',
      icon: 'close',
      title: 'Some checks were not successful',
      detail: `${checkCounts}${names}`
    })
  } else if (c.pending > 0) {
    rows.push({
      tone: 'warning',
      icon: 'activity',
      title: "Some checks haven't completed yet",
      detail: checkCounts
    })
  } else {
    rows.push({ tone: 'success', icon: 'check', title: 'All checks have passed', detail: checkCounts })
  }

  const conflicted = pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY'
  if (conflicted) {
    rows.push({
      tone: 'danger',
      icon: 'close',
      title: 'This branch has conflicts that must be resolved',
      detail: `Resolve them against ${pr.baseRefName} before merging.`
    })
  } else if (pr.mergeState === 'BEHIND' || (pr.behindBy ?? 0) > 0) {
    const behind = pr.behindBy ? `It is ${pr.behindBy} commit${pr.behindBy === 1 ? '' : 's'} behind. ` : ''
    rows.push({
      tone: 'warning',
      icon: 'warning',
      title: 'This branch is out-of-date with the base branch',
      detail: `${behind}Merge the latest changes from ${pr.baseRefName} into this branch.`
    })
  } else if (pr.mergeable === 'UNKNOWN') {
    rows.push({ tone: 'neutral', icon: 'activity', title: 'Checking for conflicts', detail: '' })
  } else {
    rows.push({
      tone: 'success',
      icon: 'check',
      title: 'This branch has no conflicts with the base branch',
      detail: ''
    })
  }

  if (pr.isDraft || pr.mergeState === 'DRAFT') {
    rows.push({ tone: 'neutral', icon: 'info', title: 'This pull request is still a draft', detail: '' })
  } else if (isReadyToMerge(pr)) {
    rows.push({ tone: 'success', icon: 'check', title: 'Ready to merge', detail: '' })
  } else if (pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS') {
    // GitHub's branch rules allow the merge, but a review still asks for more.
    rows.push({
      tone: 'warning',
      icon: 'warning',
      title: 'Mergeable, but review is not done',
      detail:
        pr.reviewDecision === 'CHANGES_REQUESTED'
          ? 'A reviewer requested changes; merging now would skip them.'
          : 'An approving review is still expected.'
    })
  } else if (pr.autoMerge) {
    rows.push({
      tone: 'warning',
      icon: 'activity',
      title: 'Auto-merge is on',
      detail: 'GitHub merges this pull request once reviews and required checks pass.'
    })
  } else if (pr.mergeState === 'UNSTABLE') {
    rows.push({
      tone: 'warning',
      icon: 'warning',
      title: 'Can merge, but some checks are not passing',
      detail: ''
    })
  } else if (pr.mergeState === 'UNKNOWN') {
    rows.push({
      tone: 'neutral',
      icon: 'activity',
      title: 'GitHub is still checking whether this can merge',
      detail: ''
    })
  } else {
    // BLOCKED, BEHIND and DIRTY all stop the merge; say what is missing first.
    const reason =
      pr.reviewDecision === 'REVIEW_REQUIRED'
        ? 'At least 1 approving review is required.'
        : pr.reviewDecision === 'CHANGES_REQUESTED'
          ? 'A reviewer requested changes.'
          : conflicted
            ? 'Resolve the conflicts first.'
            : pr.mergeState === 'BEHIND'
              ? 'The base branch requires this branch to be up to date.'
              : c.failed + c.pending > 0
                ? 'Required checks have not passed yet.'
                : 'A branch rule blocks the merge.'
    rows.push({ tone: 'danger', icon: 'warning', title: 'Merging is blocked', detail: reason })
  }
  return rows
}

/** Whether the merge box offers "Update branch": an open PR that is behind and has no conflicts. */
export function canUpdateBranch(pr: PullRequestInfo): boolean {
  const conflicted = pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY'
  return pr.state === 'OPEN' && !conflicted && (pr.mergeState === 'BEHIND' || (pr.behindBy ?? 0) > 0)
}

/** Whether it offers auto-merge: an open, ready PR that cannot merge yet, or one with it on. */
export function canToggleAutoMerge(pr: PullRequestInfo): boolean {
  if (pr.state !== 'OPEN') return false
  if (pr.autoMerge) return true
  const mergeableNow = pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS'
  return !pr.isDraft && !mergeableNow
}

/** The "All projects" choice in the project filter. */
export const ALL_PROJECTS = '*'

export type ProjectOption = { key: string; name: string; count: number }

/** The project a worktree belongs to: Orca's project id, else its name; a worktree with neither is its own group. */
export function projectKeyOf(worktree: WorktreeView): string {
  return worktree.projectId ?? worktree.project ?? worktree.path
}

/** Each project that has a worktree, with how many it has, by name. */
export function projectsOf(worktrees: readonly WorktreeView[]): ProjectOption[] {
  const byKey = new Map<string, ProjectOption>()
  for (const w of worktrees) {
    const key = projectKeyOf(w)
    const known = byKey.get(key)
    if (known) known.count++
    else byKey.set(key, { key, name: w.project ?? w.name, count: 1 })
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** The worktrees of one project, or all of them for ALL_PROJECTS. */
export function worktreesInProject(worktrees: readonly WorktreeView[], project: string): WorktreeView[] {
  return project === ALL_PROJECTS ? [...worktrees] : worktrees.filter((w) => projectKeyOf(w) === project)
}

/**
 * Whether an event's workspace is the focused one. Orca names a worktree by its list id or by
 * `<repo>::<path>`, and events may carry either; a folder workspace only matches its own id.
 */
export function sameWorkspace<T extends { workspaceId: string; path: string }>(
  worktrees: readonly T[],
  focusedId: string | null | undefined,
  eventIds: readonly (string | null | undefined)[]
): boolean {
  if (!focusedId) return false
  const focused = matchWorkspace(worktrees, focusedId)?.workspaceId
  return eventIds.some((id) => {
    if (!id) return false
    if (id === focusedId) return true
    return focused !== undefined && matchWorkspace(worktrees, id)?.workspaceId === focused
  })
}

/** The tab in front in Orca, and the chat session it shows when it is a chat. */
export type ActiveTab = {
  tabId: string
  /** Orca's `<repo>::<path>` id of the tab's worktree, or null when the tab has none. */
  worktreeId: string | null
  /** The agent session the tab shows; null for a plain terminal, an editor or a browser tab. */
  sessionId: string | null
  /** The tab's name as Orca shows it, or null. */
  title: string | null
  /** The agent kind the tab runs, such as `claude`, or null. */
  agent: string | null
}

/** What `workspace.readContext` and the `workspace.changed` event report. */
export type FocusContext = { workspaceId?: string; branch: string; displayName: string } | null

export function normalizeBranch(branch: string | null | undefined): string | null {
  if (!branch) return null
  return branch.replace(/^refs\/heads\//, '')
}

export function changeCount(git: GitStatus | null): number {
  if (!git) return 0
  const paths = new Set<string>()
  for (const list of [git.conflicted, git.staged, git.unstaged, git.untracked]) {
    for (const change of list) paths.add(change.path)
  }
  return paths.size + git.truncated
}

export function needsAttention(agent: AgentInfo): boolean {
  // Orca reports a person-needed agent as `blocked` or `waiting` depending on the agent CLI.
  return agent.state === 'blocked' || agent.state === 'waiting'
}

/**
 * Finds a worktree by any id Orca gives it. `workspace.list` names a worktree
 * `identity:wt2:<host>:<id>`, but focus and agent events name it `<repoId>::<path>`, so the
 * path after `::` is the fallback.
 */
export function matchWorkspace<T extends { workspaceId: string; path: string }>(
  worktrees: readonly T[],
  id: string | null | undefined
): T | undefined {
  if (!id) return undefined
  const exact = worktrees.find((w) => w.workspaceId === id)
  if (exact) return exact
  const at = id.indexOf('::')
  if (at < 0) return undefined
  const path = id.slice(at + 2)
  return worktrees.find((w) => w.path === path)
}

/** Finds the worktree Orca has focused, by id first, then by its unique name and branch. */
export function findFocused(worktrees: readonly WorktreeView[], focus: FocusContext): string | null {
  if (!focus) return null
  const byId = matchWorkspace(worktrees, focus.workspaceId)
  if (byId) return byId.workspaceId
  const branch = normalizeBranch(focus.branch)
  const byBoth = worktrees.filter(
    (w) => w.name === focus.displayName && normalizeBranch(w.git?.branch) === branch
  )
  if (byBoth.length === 1) return byBoth[0].workspaceId
  const byName = worktrees.filter((w) => w.name === focus.displayName)
  return byName.length === 1 ? byName[0].workspaceId : null
}

/** Total lines added and deleted across every listed file. */
export function lineTotals(git: GitStatus | null): { added: number; deleted: number } {
  const totals = { added: 0, deleted: 0 }
  if (!git) return totals
  for (const list of [git.conflicted, git.staged, git.unstaged, git.untracked]) {
    for (const change of list) {
      totals.added += change.added ?? 0
      totals.deleted += change.deleted ?? 0
    }
  }
  return totals
}

/** GitHub's five-block bar: green for added lines, red for deleted, grey when there are none. */
export function diffBlocks(
  added: number,
  deleted: number
): { added: number; deleted: number; neutral: number } {
  const total = added + deleted
  if (total === 0) return { added: 0, deleted: 0, neutral: 5 }
  let green = Math.round((added / total) * 5)
  // A side with any lines keeps at least one block, as on GitHub.
  if (added > 0 && green === 0) green = 1
  if (deleted > 0 && green === 5) green = 4
  return { added: green, deleted: 5 - green, neutral: 0 }
}

function rank(worktree: WorktreeView, focusedId: string | null): number {
  if (worktree.workspaceId === focusedId) return 0
  if (worktree.agents.some(needsAttention)) return 1
  if (worktree.agents.some((a) => a.state === 'working')) return 2
  if (changeCount(worktree.git) > 0 || worktree.gitError) return 3
  return 4
}

/** Focused first, then worktrees that need a person, then busy ones, then dirty ones. */
export function orderWorktrees(
  worktrees: readonly WorktreeView[],
  focusedId: string | null
): WorktreeView[] {
  return [...worktrees].sort(
    (a, b) => rank(a, focusedId) - rank(b, focusedId) || a.name.localeCompare(b.name)
  )
}

/** What a chip describes; the page header drops the kinds its tiles already show. */
export type ChipKind = 'state' | 'review' | 'checks' | 'branch' | 'threads' | 'merge'

export type Chip = { tone: StatusTone; label: string; kind: ChipKind }

/**
 * GitHub can merge it now and no review stands in the way. GitHub reports a branch mergeable
 * (CLEAN) even with changes requested when the branch rules allow it; that is not "ready".
 */
export function isReadyToMerge(pr: PullRequestInfo): boolean {
  const mergeable = pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS'
  const reviewBlocks = pr.reviewDecision === 'CHANGES_REQUESTED' || pr.reviewDecision === 'REVIEW_REQUIRED'
  return pr.state === 'OPEN' && mergeable && !reviewBlocks && !pr.isDraft
}

/** The pull request's state at a glance, for the strip under its title: what blocks it, or that it is ready. */
export function statusChips(pr: PullRequestInfo): Chip[] {
  if (pr.state === 'MERGED') return [{ tone: 'success', label: 'Merged', kind: 'state' }]
  if (pr.state === 'CLOSED') return [{ tone: 'danger', label: 'Closed', kind: 'state' }]
  const chips: Chip[] = []
  if (pr.isDraft) chips.push({ tone: 'neutral', label: 'Draft', kind: 'state' })
  if (pr.reviewDecision === 'APPROVED') chips.push({ tone: 'success', label: 'Approved', kind: 'review' })
  else if (pr.reviewDecision === 'CHANGES_REQUESTED') chips.push({ tone: 'danger', label: 'Changes requested', kind: 'review' })
  else if (pr.reviewDecision === 'REVIEW_REQUIRED') chips.push({ tone: 'warning', label: 'Review required', kind: 'review' })
  const c = pr.checks
  const total = c.successful + c.failed + c.pending + c.skipped
  const ran = total - c.skipped
  if (c.failed > 0) chips.push({ tone: 'danger', label: `${c.failed} check${c.failed === 1 ? '' : 's'} failing`, kind: 'checks' })
  else if (c.pending > 0) chips.push({ tone: 'warning', label: `Checks ${c.successful}/${ran}`, kind: 'checks' })
  else if (ran > 0) chips.push({ tone: 'success', label: 'Checks passed', kind: 'checks' })
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') chips.push({ tone: 'danger', label: 'Conflicts', kind: 'branch' })
  else if ((pr.behindBy ?? 0) > 0) chips.push({ tone: 'warning', label: `${pr.behindBy} behind ${pr.baseRefName}`, kind: 'branch' })
  else if (pr.mergeState === 'BEHIND') chips.push({ tone: 'warning', label: `Behind ${pr.baseRefName}`, kind: 'branch' })
  const unresolved = pr.threads.filter((t) => !t.resolved).length
  if (unresolved > 0) chips.push({ tone: 'warning', label: `${unresolved} unresolved`, kind: 'threads' })
  if (pr.autoMerge) chips.push({ tone: 'neutral', label: 'Auto-merge on', kind: 'merge' })
  if (isReadyToMerge(pr)) chips.push({ tone: 'success', label: 'Ready to merge', kind: 'merge' })
  else if (pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS') chips.push({ tone: 'neutral', label: 'Mergeable', kind: 'merge' })
  return chips
}

export type TimelineItem =
  | { kind: 'review'; id: string | null; author: string; at: number; state: string; body: string }
  | { kind: 'comment'; author: string; at: number; body: string }

/** Reviews and conversation comments, newest first, so the latest activity is read first. */
export function timelineOf(pr: PullRequestInfo): TimelineItem[] {
  const items: TimelineItem[] = [
    ...pr.reviews.map((r): TimelineItem => ({ kind: 'review', id: r.id, author: r.author, at: r.at, state: r.state, body: r.body })),
    ...pr.comments.map((c): TimelineItem => ({ kind: 'comment', author: c.author, at: c.at, body: c.body }))
  ]
  return items.sort((a, b) => b.at - a.at)
}

/** The Conversation tab's count: comments, reviews and every inline comment, as GitHub counts them. */
export function conversationCount(pr: PullRequestInfo): number {
  return pr.comments.length + pr.reviews.length + pr.threads.reduce((n, t) => n + t.comments.length + t.moreComments, 0)
}

/** What a pull request waits on or is ready for; the overview filters by these. */
export type PrTag = 'ready' | 'approved' | 'changes' | 'review' | 'conflicts' | 'failing' | 'behind' | 'draft'

/** The overview's filters in the order they show, each with the tag it keeps. */
export const PR_FILTERS: { tag: PrTag; label: string; tone: StatusTone }[] = [
  { tag: 'ready', label: 'Ready to merge', tone: 'success' },
  { tag: 'approved', label: 'Approved', tone: 'success' },
  { tag: 'changes', label: 'Changes requested', tone: 'danger' },
  { tag: 'review', label: 'Review required', tone: 'warning' },
  { tag: 'conflicts', label: 'Conflicts', tone: 'danger' },
  { tag: 'failing', label: 'Checks failing', tone: 'danger' },
  { tag: 'behind', label: 'Behind base', tone: 'warning' },
  { tag: 'draft', label: 'Draft', tone: 'neutral' }
]

export function prTags(pr: PullRequestInfo): PrTag[] {
  const tags: PrTag[] = []
  if (isReadyToMerge(pr)) tags.push('ready')
  if (pr.reviewDecision === 'APPROVED') tags.push('approved')
  if (pr.reviewDecision === 'CHANGES_REQUESTED') tags.push('changes')
  if (pr.reviewDecision === 'REVIEW_REQUIRED') tags.push('review')
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') tags.push('conflicts')
  if (pr.checks.failed > 0) tags.push('failing')
  if ((pr.behindBy ?? 0) > 0 || pr.mergeState === 'BEHIND') tags.push('behind')
  if (pr.isDraft || pr.mergeState === 'DRAFT') tags.push('draft')
  return tags
}

/** The pull requests that carry `tag`; all of them for null. */
export function filterPullRequests(items: readonly PrSummary[], tag: PrTag | null): PrSummary[] {
  return tag ? items.filter((item) => item.tags.includes(tag)) : [...items]
}

/** One pull request in the overview list: enough to see its state and open its page. */
export type PrSummary = {
  workspaceId: string
  /** The worktree's name, to tell apart PRs whose titles look alike. */
  worktree: string
  number: number
  title: string
  url: string
  state: PullRequestInfo['state']
  isDraft: boolean
  headRefName: string
  /** The branch it merges into; another PR's head when the PRs are stacked. */
  baseRefName: string
  verdict: Verdict
  chips: Chip[]
  tags: PrTag[]
}

export function summarizePullRequest(worktree: WorktreeView, pr: PullRequestInfo): PrSummary {
  return {
    workspaceId: worktree.workspaceId,
    worktree: worktree.name,
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: pr.state,
    isDraft: pr.isDraft,
    headRefName: pr.headRefName,
    baseRefName: pr.baseRefName,
    verdict: verdictOf(pr),
    chips: statusChips(pr),
    tags: prTags(pr)
  }
}

/** One chat (agent session) of a workspace, for the chat picker, with its state when listed. */
export type ChatChoice = { sessionId: string; title: string; agent: string | null; since: number; state?: AgentInfo['state'] }

/** The chat picker's value for every chat of the workspace at once. */
export const ALL_CHATS = '*'

/**
 * What `chat.worktrees` answers: the worktrees of the chosen chat, the stacked ones, how many
 * sessions were searched, the workspace's chats, and which one was used (or ALL_CHATS).
 */
export type ChatWorktrees = {
  chat: string[]
  stacked: string[]
  sessions: number
  chats: ChatChoice[]
  sessionId: string | null
  /** False in the quick answer, whose stacked PRs are not read yet. */
  stackChecked?: boolean
}

/** An open pull request's place in a stack: its worktree, repository and branches. */
export type StackItem = { workspaceId: string; project: string; headRefName: string; baseRefName: string }

/**
 * The worktrees of the PRs stacked on or under the given ones, in the order of `items`. A PR is
 * stacked on another when it merges into that PR's branch in the same repository. Only PR heads
 * link, so the many PRs that merge into a shared base such as `main` do not pull each other in.
 */
export function stackOf(workspaceIds: readonly string[], items: readonly StackItem[]): string[] {
  const inStack = new Set(workspaceIds)
  const branchKey = (project: string, branch: string) => `${project}\u0000${branch}`
  let grew = true
  while (grew) {
    grew = false
    const members = items.filter((item) => inStack.has(item.workspaceId))
    const heads = new Set(members.map((m) => branchKey(m.project, m.headRefName)))
    const bases = new Set(members.map((m) => branchKey(m.project, m.baseRefName)))
    for (const item of items) {
      if (inStack.has(item.workspaceId)) continue
      const above = heads.has(branchKey(item.project, item.baseRefName))
      const below = bases.has(branchKey(item.project, item.headRefName))
      if (above || below) {
        inStack.add(item.workspaceId)
        grew = true
      }
    }
  }
  return items.map((item) => item.workspaceId).filter((id) => inStack.has(id) && !workspaceIds.includes(id))
}

/** GitHub Actions run ids of the failing checks; checks from other CI services have none. */
export function failedRunIds(checks: readonly { outcome: string; url: string | null }[]): string[] {
  const ids = new Set<string>()
  for (const check of checks) {
    const match = check.outcome === 'failed' ? /\/actions\/runs\/(\d+)/.exec(check.url ?? '') : null
    if (match) ids.add(match[1])
  }
  return [...ids]
}


/** Whether the merge box offers "Merge pull request": open, out of draft, and GitHub can merge it now. */
export function canMergeNow(pr: PullRequestInfo): boolean {
  const mergeable = pr.mergeState === 'CLEAN' || pr.mergeState === 'HAS_HOOKS' || pr.mergeState === 'UNSTABLE'
  return pr.state === 'OPEN' && !pr.isDraft && mergeable && pr.autoMergeMethod !== null
}

export type Verdict = { tone: StatusTone | 'accent'; title: string; detail: string }

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/**
 * The one thing that most decides what happens next, for the banner at the top of a PR:
 * what blocks it first (conflicts, requested changes, failing checks), then what it waits on,
 * then whether it is ready.
 */
export function verdictOf(pr: PullRequestInfo): Verdict {
  const unresolved = pr.threads.filter((t) => !t.resolved).length
  const open = unresolved ? ` ${plural(unresolved, 'conversation')} still open.` : ''
  if (pr.state === 'MERGED') return { tone: 'accent', title: 'Merged', detail: `${pr.headRefName} is in ${pr.baseRefName}.` }
  if (pr.state === 'CLOSED') return { tone: 'neutral', title: 'Closed', detail: 'This pull request was closed without merging.' }
  if (pr.isDraft) return { tone: 'neutral', title: 'Draft', detail: `Mark it ready for review when it is done.${open}` }
  if (pr.mergeable === 'CONFLICTING' || pr.mergeState === 'DIRTY') {
    return { tone: 'danger', title: 'Blocked by conflicts', detail: `Resolve the conflicts with ${pr.baseRefName} first.${open}` }
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    return { tone: 'danger', title: 'Changes requested', detail: `A reviewer asked for changes.${open}` }
  }
  if (pr.checks.failed > 0) {
    return { tone: 'danger', title: plural(pr.checks.failed, 'check') + ' failing', detail: `Fix or re-run them before merging.${open}` }
  }
  if (pr.checks.pending > 0) {
    return { tone: 'warning', title: 'Checks running', detail: `${plural(pr.checks.pending, 'check')} still running or queued.${open}` }
  }
  if (pr.reviewDecision === 'REVIEW_REQUIRED') {
    const waiting = pr.pendingReviewers ? `Waiting on ${plural(pr.pendingReviewers, 'reviewer')}.` : 'An approving review is needed.'
    return { tone: 'warning', title: 'Waiting for review', detail: `${waiting}${open}` }
  }
  if (pr.mergeState === 'BEHIND') {
    return { tone: 'warning', title: `Behind ${pr.baseRefName}`, detail: `Update the branch before merging.${open}` }
  }
  if (isReadyToMerge(pr)) return { tone: 'success', title: 'Ready to merge', detail: `Reviews and checks are done.${open}` }
  // Approved with nothing failing, but GitHub has not finished working out mergeability (often a
  // stacked PR whose base is another branch). GitHub shows this green too.
  if (pr.reviewDecision === 'APPROVED') {
    return { tone: 'success', title: 'Approved', detail: `GitHub has not said yet whether it can merge.${open}` }
  }
  return { tone: 'neutral', title: 'Open', detail: `GitHub is still working out whether it can merge.${open}` }
}

export type Tile = { label: string; value: string; tone: StatusTone }

/** The numbers under the banner: checks, reviews, conversations and files, each colored by how it stands. */
export function tilesOf(pr: PullRequestInfo): Tile[] {
  const c = pr.checks
  const ran = c.successful + c.failed + c.pending
  const unresolved = pr.threads.filter((t) => !t.resolved).length
  const approvals = pr.reviewers.filter((r) => r.state === 'APPROVED').length
  const changes = pr.reviewers.filter((r) => r.state === 'CHANGES_REQUESTED').length
  const waiting = pr.reviewers.filter((r) => r.state === 'REQUESTED').length
  return [
    {
      label: 'Checks',
      value: ran ? `${c.successful}/${ran}` : 'none',
      tone: c.failed ? 'danger' : c.pending ? 'warning' : ran ? 'success' : 'neutral'
    },
    // GitHub's review decision comes first: a reviewer who requested changes and was asked to
    // review again shows as requested in the reviewer list, but the decision still says changes.
    pr.reviewDecision === 'CHANGES_REQUESTED' || changes
      ? { label: 'Reviews', value: 'changes', tone: 'danger' }
      : pr.reviewDecision === 'APPROVED' || (approvals && !waiting)
        ? { label: 'Reviews', value: `${Math.max(approvals, 1)} ✓`, tone: 'success' }
        : pr.reviewDecision === 'REVIEW_REQUIRED' || waiting
          ? { label: 'Reviews', value: waiting ? `${waiting} waiting` : 'needed', tone: 'warning' }
          : { label: 'Reviews', value: approvals ? `${approvals} ✓` : 'none', tone: approvals ? 'success' : 'neutral' },
    {
      label: 'Threads',
      value: unresolved ? `${unresolved} open` : pr.threads.length ? 'resolved' : 'none',
      tone: unresolved ? 'warning' : pr.threads.length ? 'success' : 'neutral'
    },
    { label: 'Files', value: String(pr.changedFiles), tone: 'neutral' }
  ]
}

/** A review's line comments are written when it is submitted; this allows for a slow submit. */
const REVIEW_THREAD_WINDOW_MS = 5 * 60_000

/** What a review wrote on the code, by index into `threads`. */
export type ReviewConversations = {
  /** Conversations the review started. */
  started: number[]
  /** Replies it added to conversations that others, or earlier reviews, started. */
  replies: { thread: number; comment: number }[]
}

/**
 * The conversations a review started and the replies it added, which GitHub nests under it.
 * Comments name their review when GraphQL gave ids. Without ids, a conversation counts as
 * started by the review when its first comment is by the review's author, written around when
 * the review was submitted; replies cannot be told apart then.
 */
export function reviewConversations(
  threads: readonly ReviewThread[],
  review: { id: string | null; author: string; at: number }
): ReviewConversations {
  const found: ReviewConversations = { started: [], replies: [] }
  threads.forEach((thread, i) => {
    thread.comments.forEach((comment, c) => {
      const mine =
        review.id !== null && comment.reviewId !== null
          ? comment.reviewId === review.id
          : c === 0 && comment.author === review.author && Math.abs(comment.at - review.at) <= REVIEW_THREAD_WINDOW_MS
      if (!mine) return
      if (c === 0) found.started.push(i)
      else found.replies.push({ thread: i, comment: c })
    })
  })
  return found
}

/**
 * Up to two letters for a GitHub login's avatar: the first letter of each of its first two words,
 * where words split at "-", "_", ".", digits and lower-to-upper case changes ("GraceHopper" is GH,
 * "ada-lovelace" is AL). A single word gives its first two letters.
 */
export function initialsOf(login: string): string {
  const name = login.replace(/\[bot\]$/i, '')
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .filter(Boolean)
  if (words.length === 0) return (name[0] ?? '?').toUpperCase()
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return (words[0][0] + words[1][0]).toUpperCase()
}

/** Whether a login is a bot: GitHub said so in this PR, or the login ends in "bot" (a machine user). */
export function isBotLogin(login: string, knownBots: readonly string[]): boolean {
  return knownBots.includes(login) || /(\[bot\]|[-_]bot|bot)$/i.test(login)
}

const PREVIEW_CHARS = 80

/**
 * The first line of a comment worth showing when it is closed: HTML tags (bots wrap text in
 * <details> and <summary>), Markdown marks and links are dropped, and empty lines are skipped.
 */
export function previewOf(body: string): string {
  for (const raw of body.split('\n')) {
    const plain = raw
      .replace(/<[^>]*>/g, ' ')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[#*_`>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (plain) return plain.length > PREVIEW_CHARS ? `${plain.slice(0, PREVIEW_CHARS - 1)}…` : plain
  }
  return ''
}

/** Opens or closes a fenced code block: three or more backticks or tildes. */
const FENCE = /^\s*(`{3,}|~{3,})/
/** Lines Markdown must see exactly: table rows, HTML, and a heading underline or rule. */
const KEEP_AS_IS = /^\s*(\||<)/
const HEADING_UNDERLINE = /^\s*(?:=+|-+|([-*_])(?:\s*\1){2,})\s*$/
/** A line that already ends in a hard break: two spaces or a backslash. */
const BREAKS_ALREADY = /( {2}|\\)$/

/**
 * GitHub shows each new line of a comment as a line break, but Markdown joins the lines of a
 * paragraph into one long line. This ends each such line in a hard break, so comments read as
 * their authors wrote them. Code blocks, tables, HTML and headings keep their lines unchanged.
 */
export function keepLineBreaks(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  let fence: string | null = null
  return lines
    .map((line, i) => {
      const marker = FENCE.exec(line)?.[1]
      if (fence) {
        // A fence closes only with the same character, at least as many times.
        if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null
        return line
      }
      if (marker) {
        fence = marker
        return line
      }
      const next = lines[i + 1]
      if (next === undefined || !line.trim() || !next.trim()) return line
      const exact = [line, next].some((l) => KEEP_AS_IS.test(l) || HEADING_UNDERLINE.test(l))
      if (exact || FENCE.test(next)) return line
      return BREAKS_ALREADY.test(line) ? line : `${line}  `
    })
    .join('\n')
}

/**
 * The tones avatars take turns with. Orca panels offer no other colors, and accent is left out
 * because it marks the signed-in user's own avatar.
 */
export const AVATAR_TONES: readonly StatusTone[] = ['success', 'warning', 'danger', 'neutral']

/** FNV-1a over the lower-cased login, then MurmurHash3's final mix to spread the low bits. */
function hashLogin(login: string): number {
  let hash = 0x811c9dc5
  for (const char of login.toLowerCase()) {
    hash ^= char.charCodeAt(0)
    hash = Math.imul(hash, 0x01000193)
  }
  hash ^= hash >>> 16
  hash = Math.imul(hash, 0x85ebca6b)
  hash ^= hash >>> 13
  hash = Math.imul(hash, 0xc2b2ae35)
  hash ^= hash >>> 16
  return hash >>> 0
}

/**
 * A stable color for a login's avatar, so a person keeps the same color everywhere. It colors
 * only the ring and the letters, so a red or amber avatar does not read like a status.
 */
export function avatarTone(login: string): StatusTone {
  return AVATAR_TONES[hashLogin(login) % AVATAR_TONES.length]
}
