import { assert, test } from 'orca/testing'
import {
  ALL_PROJECTS,
  avatarTone,
  previewOf,
  keepLineBreaks,
  stackOf,
  sameWorkspace,
  timelineOf,
  summarizePullRequest,
  initialsOf,
  isBotLogin,
  reviewConversations,
  tilesOf,
  verdictOf,
  canMergeNow,
  failedRunIds,
  filterPullRequests,
  isReadyToMerge,
  prTags,
  projectKeyOf,
  projectsOf,
  statusChips,
  worktreesInProject,
  type PrSummary,
  type PullRequestInfo,
  type WorktreeView
} from './model'

function worktree(workspaceId: string, project: string | null, projectId: string | null): WorktreeView {
  return {
    workspaceId,
    name: workspaceId,
    project,
    projectId,
    path: `/code/${workspaceId}`,
    git: null,
    gitError: null,
    agents: [],
    updatedAt: 0
  }
}

const list = [
  worktree('web-1', 'web', 'p-web'),
  worktree('api-1', 'api', 'p-api'),
  worktree('web-2', 'web', 'p-web'),
  // Two projects can share a display name; Orca's id keeps them apart.
  worktree('web-fork', 'web', 'p-web-fork'),
  worktree('loose', null, null)
]

test('groups worktrees by project id, then name, then their own folder', () => {
  assert.equal(projectKeyOf(list[0]), 'p-web')
  assert.equal(projectKeyOf(worktree('x', 'web', null)), 'web')
  assert.equal(projectKeyOf(list[4]), '/code/loose')
})

test('lists each project once with its worktree count, by name', () => {
  assert.deepEqual(projectsOf(list), [
    { key: 'p-api', name: 'api', count: 1 },
    { key: '/code/loose', name: 'loose', count: 1 },
    { key: 'p-web', name: 'web', count: 2 },
    { key: 'p-web-fork', name: 'web', count: 1 }
  ])
})

test('filters worktrees to one project, or keeps all of them', () => {
  assert.deepEqual(worktreesInProject(list, 'p-web').map((w) => w.workspaceId), ['web-1', 'web-2'])
  assert.deepEqual(worktreesInProject(list, ALL_PROJECTS).length, 5)
  assert.deepEqual(worktreesInProject(list, 'p-gone'), [])
})

const basePr: PullRequestInfo = {
  number: 1,
  title: 'PR',
  url: 'https://github.com/acme/web/pull/1',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'feature',
  headOid: null,
  author: 'ada',
  createdAt: 0,
  body: '',
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  labels: [],
  assignees: [],
  reviewers: [],
  prCommits: [],
  files: [],
  commitCount: 1,
  reviewDecision: null,
  approvals: 0,
  changesRequested: 0,
  pendingReviewers: 0,
  checks: { successful: 3, failed: 0, pending: 0, skipped: 1, failedNames: [] },
  mergeState: 'CLEAN',
  mergeable: 'MERGEABLE',
  autoMerge: false,
  autoMergeMethod: 'merge',
  behindBy: 0,
  checkList: [],
  reviews: [],
  comments: [],
  threads: [],
  bots: [],
  viewer: null
}

test('calls a PR ready to merge only when GitHub can merge it and no review stands in the way', () => {
  assert.equal(isReadyToMerge(basePr), true)
  assert.equal(isReadyToMerge({ ...basePr, reviewDecision: 'APPROVED' }), true)
  // GitHub says CLEAN when branch rules let it merge despite requested changes.
  assert.equal(isReadyToMerge({ ...basePr, reviewDecision: 'CHANGES_REQUESTED' }), false)
  assert.equal(isReadyToMerge({ ...basePr, reviewDecision: 'REVIEW_REQUIRED' }), false)
  assert.equal(isReadyToMerge({ ...basePr, isDraft: true }), false)
  assert.equal(isReadyToMerge({ ...basePr, mergeState: 'BLOCKED' }), false)
  assert.equal(isReadyToMerge({ ...basePr, state: 'MERGED' }), false)
})

test('tags each PR with what it waits on and shows it as chips', () => {
  const blocked: PullRequestInfo = {
    ...basePr,
    reviewDecision: 'CHANGES_REQUESTED',
    mergeable: 'CONFLICTING',
    mergeState: 'DIRTY',
    checks: { successful: 2, failed: 1, pending: 0, skipped: 0, failedNames: ['lint'] },
    behindBy: 4
  }
  assert.deepEqual(prTags(blocked), ['changes', 'conflicts', 'failing', 'behind'])
  assert.deepEqual(statusChips(blocked).map((c) => c.label), ['Changes requested', '1 check failing', 'Conflicts'])
  assert.deepEqual(prTags({ ...basePr, reviewDecision: 'APPROVED' }), ['ready', 'approved'])
  assert.deepEqual(statusChips({ ...basePr, reviewDecision: 'APPROVED' }).map((c) => c.label), ['Approved', 'Checks passed', 'Ready to merge'])
  // Mergeable with changes requested is said plainly, not as ready.
  assert.deepEqual(
    statusChips({ ...basePr, reviewDecision: 'CHANGES_REQUESTED' }).map((c) => c.label),
    ['Changes requested', 'Checks passed', 'Mergeable']
  )
  assert.deepEqual(statusChips({ ...basePr, checks: { successful: 2, failed: 0, pending: 3, skipped: 1, failedNames: [] } })[0], {
    tone: 'warning',
    label: 'Checks 2/5',
    kind: 'checks'
  })
})

test('filters the overview by tag and keeps every PR for no filter', () => {
  const item = (workspaceId: string, tags: PrSummary['tags']): PrSummary => ({
    workspaceId,
    worktree: workspaceId,
    number: 1,
    title: workspaceId,
    url: '',
    state: 'OPEN',
    isDraft: false,
    headRefName: workspaceId,
    baseRefName: 'main',
    verdict: { tone: 'neutral', title: 'Open', detail: '' },
    chips: [],
    tags
  })
  const items = [item('a', ['ready', 'approved']), item('b', ['changes', 'conflicts']), item('c', ['approved', 'behind'])]
  assert.deepEqual(filterPullRequests(items, 'approved').map((i) => i.workspaceId), ['a', 'c'])
  assert.deepEqual(filterPullRequests(items, 'conflicts').map((i) => i.workspaceId), ['b'])
  assert.deepEqual(filterPullRequests(items, 'draft'), [])
  assert.equal(filterPullRequests(items, null).length, 3)
})

test('offers Merge only for an open, ready-for-review PR that GitHub can merge with an allowed method', () => {
  assert.equal(canMergeNow(basePr), true)
  assert.equal(canMergeNow({ ...basePr, mergeState: 'UNSTABLE' }), true)
  assert.equal(canMergeNow({ ...basePr, mergeState: 'BLOCKED' }), false)
  assert.equal(canMergeNow({ ...basePr, isDraft: true }), false)
  assert.equal(canMergeNow({ ...basePr, autoMergeMethod: null }), false)
  assert.equal(canMergeNow({ ...basePr, state: 'MERGED' }), false)
})

test('finds the GitHub Actions runs behind failing checks, once each', () => {
  assert.deepEqual(
    failedRunIds([
      { outcome: 'failed', url: 'https://github.com/acme/web/actions/runs/77/job/1' },
      { outcome: 'failed', url: 'https://github.com/acme/web/actions/runs/77/job/2' },
      { outcome: 'failed', url: 'https://ci.example.com/build/5' },
      { outcome: 'successful', url: 'https://github.com/acme/web/actions/runs/80/job/1' },
      { outcome: 'failed', url: null }
    ]),
    ['77']
  )
})

test('the banner names what decides the next step: blockers first, then waits, then ready', () => {
  const thread = (resolved: boolean) => ({ id: 't', path: 'a', line: 1, resolved, outdated: false, diffHunk: '', comments: [], moreComments: 0 })
  const v = (pr: PullRequestInfo) => [verdictOf(pr).tone, verdictOf(pr).title]
  assert.deepEqual(v({ ...basePr, reviewDecision: 'APPROVED' }), ['success', 'Ready to merge'])
  assert.deepEqual(v({ ...basePr, mergeable: 'CONFLICTING', reviewDecision: 'CHANGES_REQUESTED' }), ['danger', 'Blocked by conflicts'])
  assert.deepEqual(v({ ...basePr, reviewDecision: 'CHANGES_REQUESTED' }), ['danger', 'Changes requested'])
  assert.deepEqual(v({ ...basePr, checks: { ...basePr.checks, failed: 2 } }), ['danger', '2 checks failing'])
  assert.deepEqual(v({ ...basePr, checks: { ...basePr.checks, pending: 1 } }), ['warning', 'Checks running'])
  assert.deepEqual(v({ ...basePr, reviewDecision: 'REVIEW_REQUIRED', pendingReviewers: 2 }), ['warning', 'Waiting for review'])
  assert.equal(verdictOf({ ...basePr, reviewDecision: 'REVIEW_REQUIRED', pendingReviewers: 2 }).detail, 'Waiting on 2 reviewers.')
  assert.deepEqual(v({ ...basePr, isDraft: true }), ['neutral', 'Draft'])
  assert.deepEqual(v({ ...basePr, state: 'MERGED' }), ['accent', 'Merged'])
  // Open conversations are named in the detail whatever the verdict.
  assert.equal(
    verdictOf({ ...basePr, reviewDecision: 'APPROVED', threads: [thread(false), thread(false), thread(true)] }).detail,
    'Reviews and checks are done. 2 conversations still open.'
  )
})

test('colors each tile by how it stands', () => {
  const tiles = tilesOf({
    ...basePr,
    changedFiles: 21,
    checks: { successful: 7, failed: 1, pending: 0, skipped: 1, failedNames: [] },
    reviewers: [
      { name: 'a', isTeam: false, state: 'APPROVED' },
      { name: 'b', isTeam: false, state: 'REQUESTED' }
    ],
    threads: [{ id: 't', path: 'a', line: 1, resolved: false, outdated: false, diffHunk: '', comments: [], moreComments: 0 }]
  })
  assert.deepEqual(tiles, [
    { label: 'Checks', value: '7/8', tone: 'danger' },
    // One approval with another review still requested reads as waiting.
    { label: 'Reviews', value: '1 waiting', tone: 'warning' },
    { label: 'Threads', value: '1 open', tone: 'warning' },
    { label: 'Files', value: '21', tone: 'neutral' }
  ])
  assert.deepEqual(tilesOf(basePr).map((t) => t.value), ['3/3', 'none', 'none', '0'])
})

test('the Reviews tile follows GitHub review decision over the reviewer list', () => {
  const reviewers = [
    { name: 'a', isTeam: false, state: 'APPROVED' as const },
    { name: 'b', isTeam: false, state: 'REQUESTED' as const }
  ]
  const reviewsTile = (pr: PullRequestInfo) => tilesOf(pr)[1]
  // b requested changes and was asked to review again, so the list shows b as requested.
  assert.deepEqual(reviewsTile({ ...basePr, reviewers, reviewDecision: 'CHANGES_REQUESTED' }), { label: 'Reviews', value: 'changes', tone: 'danger' })
  assert.deepEqual(reviewsTile({ ...basePr, reviewers, reviewDecision: 'APPROVED' }), { label: 'Reviews', value: '1 ✓', tone: 'success' })
  assert.deepEqual(reviewsTile({ ...basePr, reviewers, reviewDecision: 'REVIEW_REQUIRED' }), { label: 'Reviews', value: '1 waiting', tone: 'warning' })
})

test('an approved PR GitHub has not finished checking reads as approved, in green', () => {
  assert.deepEqual(
    [verdictOf({ ...basePr, reviewDecision: 'APPROVED', mergeState: 'UNKNOWN', mergeable: 'UNKNOWN' }).tone, verdictOf({ ...basePr, reviewDecision: 'APPROVED', mergeState: 'UNKNOWN', mergeable: 'UNKNOWN' }).title],
    ['success', 'Approved']
  )
  assert.equal(verdictOf({ ...basePr, mergeState: 'UNKNOWN', mergeable: 'UNKNOWN' }).title, 'Open')
})

test('without review ids, finds the conversations a review started by author and submit time', () => {
  const thread = (author: string, at: number) => ({
    id: 't', path: 'a', line: 1, resolved: false, outdated: false, diffHunk: '',
    comments: [{ author, at, body: 'x', url: null, reviewId: null }], moreComments: 0
  })
  const minute = 60_000
  const threads = [thread('ada', 10 * minute), thread('ada', 10 * minute + 30_000), thread('grace', 10 * minute), thread('ada', 40 * minute)]
  const review = (author: string, at: number) => ({ id: null, author, at })
  assert.deepEqual(reviewConversations(threads, review('ada', 10 * minute + 5_000)), { started: [0, 1], replies: [] })
  assert.deepEqual(reviewConversations(threads, review('grace', 10 * minute)), { started: [2], replies: [] })
  assert.deepEqual(reviewConversations(threads, review('ada', 20 * minute)), { started: [], replies: [] })
})

test('with review ids, finds the conversations a review started and the replies it added elsewhere', () => {
  const comment = (author: string, reviewId: string) => ({ author, at: 0, body: 'x', url: null, reviewId })
  const thread = (...comments: ReturnType<typeof comment>[]) => ({
    id: 't', path: 'a', line: 1, resolved: false, outdated: false, diffHunk: '', comments, moreComments: 0
  })
  const threads = [
    thread(comment('bot', 'r1'), comment('ada', 'r2')),
    thread(comment('ada', 'r2')),
    thread(comment('bot', 'r1'), comment('grace', 'r3'), comment('ada', 'r2'))
  ]
  // A reply-only review: its id matches replies, never the bot's opening comments.
  assert.deepEqual(reviewConversations(threads, { id: 'r2', author: 'ada', at: 0 }), {
    started: [1],
    replies: [
      { thread: 0, comment: 1 },
      { thread: 2, comment: 2 }
    ]
  })
  assert.deepEqual(reviewConversations(threads, { id: 'r1', author: 'bot', at: 0 }), { started: [0, 2], replies: [] })
})

test('makes avatar initials from a login: two words, camel case, digits and separators split words', () => {
  assert.equal(initialsOf('GraceHopper'), 'GH')
  assert.equal(initialsOf('ada-lovelace'), 'AL')
  assert.equal(initialsOf('alan4turing'), 'AT')
  assert.equal(initialsOf('review-bot'), 'RB')
  assert.equal(initialsOf('cursor'), 'CU')
  assert.equal(initialsOf('dependabot[bot]'), 'DE')
  assert.equal(initialsOf('x'), 'X')
  assert.equal(initialsOf('42'), '4')
})

test('tells bots by what GitHub reported, or a login ending in bot', () => {
  assert.equal(isBotLogin('cursor', ['cursor']), true)
  assert.equal(isBotLogin('review-bot', []), true)
  assert.equal(isBotLogin('dependabot[bot]', []), true)
  assert.equal(isBotLogin('GraceHopper', ['cursor']), false)
  assert.equal(isBotLogin('robotics-ann', []), false)
})

test('previews a comment by its first readable line, without HTML, Markdown or links', () => {
  assert.equal(previewOf('<details>\n<summary>Decision record</summary>\nRest'), 'Decision record')
  assert.equal(previewOf('## Summary\nFixes it.'), 'Summary')
  assert.equal(previewOf('\n\n**Blocker:** see [the run](https://x/y).'), 'Blocker: see the run.')
  assert.equal(previewOf('<!-- -->\n<br>\n'), '')
  assert.equal(previewOf('x'.repeat(100)).length, 80)
})

test('keeps the line breaks of a comment as GitHub shows them', () => {
  // Lines of one paragraph end in a hard break; blank lines and the last line stay as they are.
  assert.equal(keepLineBreaks('Done.\nAll threads replied.\n\nThanks'), 'Done.  \nAll threads replied.\n\nThanks')
  assert.equal(keepLineBreaks('one\r\ntwo'), 'one  \ntwo')
  // A line that already breaks is left alone.
  assert.equal(keepLineBreaks('one  \ntwo\\\nthree'), 'one  \ntwo\\\nthree')
  // Code, tables, HTML and underlined headings keep their exact lines.
  assert.equal(keepLineBreaks('```ts\nconst a = 1\nconst b = 2\n```\nafter'), '```ts\nconst a = 1\nconst b = 2\n```\nafter')
  assert.equal(keepLineBreaks('| a | b |\n| - | - |'), '| a | b |\n| - | - |')
  assert.equal(keepLineBreaks('<details>\n<summary>Why</summary>'), '<details>\n<summary>Why</summary>')
  assert.equal(keepLineBreaks('Summary\n-------\nBody'), 'Summary\n-------\nBody')
})

test('finds the pull requests stacked on and under a worktree, never through a shared base', () => {
  const pr = (workspaceId: string, headRefName: string, baseRefName: string, project = 'web') => ({ workspaceId, project, headRefName, baseRefName })
  const items = [
    pr('w416', 'task/APP-416', 'develop'),
    pr('w417', 'task/APP-417', 'task/APP-416'),
    pr('w418', 'task/APP-418', 'task/APP-417'),
    // Merges into develop too, but builds on nothing in the stack.
    pr('w500', 'task/APP-500', 'develop'),
    // The same branch names in another repository are a different stack.
    pr('api417', 'task/APP-417', 'task/APP-416', 'api')
  ]
  // From the middle, both the PR under it and the PR on top of it, and nothing else.
  assert.deepEqual(stackOf(['w417'], items), ['w416', 'w418'])
  // From the top, down the whole chain.
  assert.deepEqual(stackOf(['w418'], items), ['w416', 'w417'])
  assert.deepEqual(stackOf(['w500'], items), [])
  // A worktree with no open PR adds nothing.
  assert.deepEqual(stackOf(['w-none'], items), [])
})

test('gives each login a stable avatar color, spread across the theme tones', () => {
  assert.equal(avatarTone('GraceHopper'), avatarTone('GraceHopper'))
  // Case does not change a person's color.
  assert.equal(avatarTone('GraceHopper'), avatarTone('gracehopper'))
  const logins = ['GraceHopper', 'ada-lovelace', 'alan4turing', 'review-bot', 'cursor', 'ken-thompson', 'donald-knuth', 'bjarne-s', 'hedy-lamarr', 'edsger-d']
  const tones = new Set(logins.map(avatarTone))
  // Every tone is used across these logins.
  assert.equal(tones.size, 4, [...tones].join(', '))
  // Accent is kept for the signed-in user's own, filled avatar.
  assert.equal(tones.has('accent' as never), false)
  assert.equal(avatarTone('GraceHopper'), 'success')
  assert.equal(avatarTone('ken-thompson'), 'warning')
  assert.equal(avatarTone('bjarne-s'), 'danger')
})

test('follows a stack through a fork, a long chain, and a loop without running forever', () => {
  const pr = (workspaceId: string, headRefName: string, baseRefName: string) => ({ workspaceId, project: 'web', headRefName, baseRefName })
  // Two PRs build on the same parent: from either child, the parent and the other child show.
  const fork = [pr('parent', 'p', 'main'), pr('left', 'l', 'p'), pr('right', 'r', 'p')]
  assert.deepEqual(stackOf(['left'], fork), ['parent', 'right'])
  // Five levels deep, found from the bottom.
  const chain = [pr('w1', 'b1', 'main'), pr('w2', 'b2', 'b1'), pr('w3', 'b3', 'b2'), pr('w4', 'b4', 'b3'), pr('w5', 'b5', 'b4')]
  assert.deepEqual(stackOf(['w1'], chain), ['w2', 'w3', 'w4', 'w5'])
  // Two branches that merge into each other (a mistake on GitHub) still end.
  const loop = [pr('a', 'x', 'y'), pr('b', 'y', 'x')]
  assert.deepEqual(stackOf(['a'], loop), ['b'])
  // Several starting worktrees, and one that is already in the list, are not repeated.
  assert.deepEqual(stackOf(['w2', 'w4'], chain), ['w1', 'w3', 'w5'])
  assert.deepEqual(stackOf([], chain), [])
  assert.deepEqual(stackOf(['w1'], []), [])
})

test('keeps line breaks inside quotes and lists, and leaves code fences of every kind alone', () => {
  assert.equal(keepLineBreaks('> first\n> second'), '> first  \n> second')
  assert.equal(keepLineBreaks('- one\n  still one\n- two'), '- one  \n  still one  \n- two')
  // A tilde fence is not closed by backticks, and a longer fence holds a shorter one.
  assert.equal(keepLineBreaks('~~~\na\n```\nb\n~~~\nc\nd'), '~~~\na\n```\nb\n~~~\nc  \nd')
  assert.equal(keepLineBreaks('````md\n```\nx\n```\n````\ny'), '````md\n```\nx\n```\n````\ny')
  // An unclosed fence keeps everything after it as it is.
  assert.equal(keepLineBreaks('```\na\nb'), '```\na\nb')
  // A line before a fence does not break into it.
  assert.equal(keepLineBreaks('text\n```\ncode\n```'), 'text\n```\ncode\n```')
  // A thematic break and an underlined heading stay as they are.
  assert.equal(keepLineBreaks('Title\n=====\nBody\n***'), 'Title\n=====\nBody\n***')
  assert.equal(keepLineBreaks(''), '')
  assert.equal(keepLineBreaks('one line'), 'one line')
  assert.equal(keepLineBreaks('a\n\n\nb'), 'a\n\n\nb')
  // Blank lines made of spaces count as blank.
  assert.equal(keepLineBreaks('a\n   \nb'), 'a\n   \nb')
})

test('lists reviews and comments newest first, keeping their order when they share a time', () => {
  const timeline = timelineOf({
    ...basePr,
    reviews: [
      { id: null, author: 'ada', state: 'APPROVED', at: 300, body: '' },
      { id: null, author: 'bob', state: 'COMMENTED', at: 100, body: 'early' }
    ],
    comments: [
      { author: 'cy', at: 200, body: 'middle' },
      { author: 'dee', at: 300, body: 'same second as ada' }
    ]
  })
  assert.deepEqual(timeline.map((t) => `${t.kind}:${t.author}`), ['review:ada', 'comment:dee', 'comment:cy', 'review:bob'])
  assert.deepEqual(timelineOf({ ...basePr, reviews: [], comments: [] }), [])
})

test('carries the base branch into the overview, so stacked PRs can be found', () => {
  const summary = summarizePullRequest(worktree('wt', 'web', 'p-web'), { ...basePr, headRefName: 'task/b', baseRefName: 'task/a' })
  assert.deepEqual([summary.headRefName, summary.baseRefName], ['task/b', 'task/a'])
})

test('tells whether an event comes from the focused workspace, whichever id form each uses', () => {
  const list = [worktree('identity:wt-1', 'web', 'p-web'), worktree('identity:wt-2', 'web', 'p-web')].map((w, i) => ({
    ...w,
    path: `/repo/w${i + 1}`
  }))
  // The same id, or the list id and the repo::path id of one worktree.
  assert.equal(sameWorkspace(list, 'repo-1::/repo/w1', ['repo-1::/repo/w1']), true)
  assert.equal(sameWorkspace(list, 'repo-1::/repo/w1', ['identity:wt-1', undefined]), true)
  assert.equal(sameWorkspace(list, 'identity:wt-2', [undefined, 'repo-1::/repo/w2']), true)
  // A folder workspace has no worktree; only the same id matches.
  assert.equal(sameWorkspace(list, 'folder-1', ['folder-1']), true)
  assert.equal(sameWorkspace(list, 'folder-1', ['folder-2', null]), false)
  // Two unknown ids are not the same workspace just because neither is a worktree.
  assert.equal(sameWorkspace(list, 'folder-1', ['repo-9::/elsewhere']), false)
  assert.equal(sameWorkspace(list, 'repo-1::/repo/w1', ['identity:wt-2']), false)
  assert.equal(sameWorkspace(list, null, ['identity:wt-1']), false)
})
