import { assert, test } from 'orca/testing'
import { canToggleAutoMerge, canUpdateBranch, mergeStatus, preferredMergeMethod, type PullRequestInfo } from './model'
import {
  botsInThreads,
  commentOnPullRequest,
  lastLines,
  MAX_DESCRIPTION_CHARS,
  mergePullRequest,
  parsePullRequest,
  parseReviews,
  parseThreads,
  replyToThread,
  repoOf,
  rerunFailedChecks,
  setAutoMerge,
  shortenBody,
  splitPatch,
  type RawPullRequest
} from './pr'

const check = (conclusion: string, name = 'test') => ({
  __typename: 'CheckRun',
  name,
  status: 'COMPLETED',
  conclusion
})

// Shaped like `gh pr view --json ...` for a PR waiting on review with one check still queued.
const waiting: RawPullRequest = {
  number: 27649,
  title: 'APP-12: add a source picker to the import form',
  url: 'https://github.com/acme/platform/pull/27649',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'develop',
  headRefName: 'task/APP-12/import-source-picker',
  reviewDecision: 'REVIEW_REQUIRED',
  mergeStateStatus: 'BLOCKED',
  mergeable: 'MERGEABLE',
  statusCheckRollup: [
    { __typename: 'CheckRun', name: 'e2e', status: 'QUEUED', conclusion: null },
    ...Array.from({ length: 20 }, () => check('SKIPPED')),
    ...Array.from({ length: 20 }, () => check('SUCCESS'))
  ],
  reviewRequests: [{}, {}, {}, {}],
  latestReviews: [{ state: 'COMMENTED' }],
  commits: Array.from({ length: 8 }, () => ({}))
}

const waitingInfo: PullRequestInfo = {
  number: 27649,
  title: 'APP-12: add a source picker to the import form',
  url: 'https://github.com/acme/platform/pull/27649',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'develop',
  headRefName: 'task/APP-12/import-source-picker',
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
  commitCount: 8,
  reviewDecision: 'REVIEW_REQUIRED',
  approvals: 0,
  changesRequested: 0,
  pendingReviewers: 4,
  checks: { successful: 20, failed: 0, pending: 1, skipped: 20, failedNames: [] },
  mergeState: 'BLOCKED',
  mergeable: 'MERGEABLE',
  autoMerge: false,
  autoMergeMethod: null,
  behindBy: null,
  checkList: [],
  reviews: [],
  comments: [],
  threads: [],
  bots: [],
  viewer: null
}

test('reduces gh pull request JSON to what the merge box needs', () => {
  const parsed = parsePullRequest(waiting)
  const { checkList, reviews, comments, threads } = parsed
  // Compare the merge-box fields; the page fields have their own test below.
  const pick = (info: PullRequestInfo) => ({
    number: info.number, title: info.title, url: info.url, state: info.state, isDraft: info.isDraft,
    baseRefName: info.baseRefName, headRefName: info.headRefName, commitCount: info.commitCount,
    reviewDecision: info.reviewDecision, approvals: info.approvals, changesRequested: info.changesRequested,
    pendingReviewers: info.pendingReviewers, checks: info.checks, mergeState: info.mergeState,
    mergeable: info.mergeable, autoMerge: info.autoMerge, autoMergeMethod: info.autoMergeMethod, behindBy: info.behindBy
  })
  const summary = pick(parsed)
  const expected = pick(waitingInfo)
  assert.deepEqual(threads, [])
  assert.deepEqual(summary, expected)
  assert.equal(checkList.length, 41)
  // The queued check sorts ahead of passed and skipped ones.
  assert.deepEqual(checkList[0], { name: 'e2e', outcome: 'pending', url: null })
  assert.deepEqual(reviews.map((r) => [r.author, r.state]), [['unknown', 'COMMENTED']])
  assert.deepEqual(comments, [])
  const queued = parsePullRequest({ ...waiting, autoMergeRequest: { mergeMethod: 'MERGE' } }, { behindBy: 3 })
  assert.equal(queued.autoMerge, true)
  assert.equal(queued.behindBy, 3)
})

test('counts failing commit statuses and check runs, and names them', () => {
  const info = parsePullRequest({
    ...waiting,
    statusCheckRollup: [
      check('FAILURE', 'lint'),
      check('TIMED_OUT', 'e2e'),
      check('NEUTRAL'),
      { __typename: 'StatusContext', context: 'ci/deploy-preview', state: 'ERROR' },
      { __typename: 'StatusContext', context: 'ci/coverage', state: 'PENDING' }
    ]
  })
  assert.deepEqual(info.checks, {
    successful: 1,
    failed: 3,
    pending: 1,
    skipped: 0,
    failedNames: ['lint', 'e2e', 'ci/deploy-preview']
  })
})

test('lists checks failing first with their workflow and log link, and cleans up review text', () => {
  const info = parsePullRequest({
    ...waiting,
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'unit', workflowName: 'CI', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/web/runs/1' },
      { __typename: 'CheckRun', name: 'lint', workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/acme/web/runs/2' },
      { __typename: 'StatusContext', context: 'ci/preview', state: 'PENDING', targetUrl: 'https://preview.example.com/12' }
    ],
    latestReviews: [
      { author: { login: 'ada' }, state: 'APPROVED', submittedAt: '2026-12-10T10:00:00Z', body: 'Looks good.' },
      { author: { login: 'review-bot' }, state: 'COMMENTED', submittedAt: '2026-12-12T10:00:00Z', body: '<!-- run:123 -->\nOne finding.' }
    ],
    comments: [{ author: { login: 'grace' }, createdAt: '2026-12-11T10:00:00Z', body: 'x'.repeat(700) }]
  })
  assert.deepEqual(info.checkList, [
    { name: 'CI / lint', outcome: 'failed', url: 'https://github.com/acme/web/runs/2' },
    { name: 'ci/preview', outcome: 'pending', url: 'https://preview.example.com/12' },
    { name: 'CI / unit', outcome: 'successful', url: 'https://github.com/acme/web/runs/1' }
  ])
  assert.deepEqual(info.reviews, [
    { id: null, author: 'review-bot', state: 'COMMENTED', at: Date.parse('2026-12-12T10:00:00Z'), body: 'One finding.' },
    { id: null, author: 'ada', state: 'APPROVED', at: Date.parse('2026-12-10T10:00:00Z'), body: 'Looks good.' }
  ])
  assert.equal(info.approvals, 1)
  assert.equal(info.comments[0].body, `${'x'.repeat(600)}…`)
})

test('shows a PR waiting on review the way GitHub does', () => {
  assert.deepEqual(
    mergeStatus(waitingInfo).map((row) => [row.tone, row.title, row.detail]),
    [
      ['danger', 'Review required', '4 pending reviews'],
      ['warning', "Some checks haven't completed yet", '1 pending, 20 skipped, 20 successful'],
      ['success', 'This branch has no conflicts with the base branch', ''],
      ['danger', 'Merging is blocked', 'At least 1 approving review is required.']
    ]
  )
})

test('says an approved PR is blocked because its branch is behind, and which checks fail', () => {
  const behind: PullRequestInfo = {
    ...waitingInfo,
    reviewDecision: 'APPROVED',
    approvals: 1,
    pendingReviewers: 0,
    checks: { successful: 3, failed: 1, pending: 0, skipped: 0, failedNames: ['lint'] },
    mergeState: 'BEHIND'
  }
  assert.deepEqual(
    mergeStatus(behind).map((row) => [row.tone, row.title, row.detail]),
    [
      ['success', 'Changes approved', '1 approval'],
      ['danger', 'Some checks were not successful', '1 failing, 3 successful. Failing: lint'],
      ['warning', 'This branch is out-of-date with the base branch', 'Merge the latest changes from develop into this branch.'],
      ['danger', 'Merging is blocked', 'The base branch requires this branch to be up to date.']
    ]
  )
})

test('shows out-of-date from the commit count even while review also blocks the merge', () => {
  const rows = mergeStatus({ ...waitingInfo, behindBy: 2, autoMerge: true })
  assert.deepEqual(
    rows.slice(2).map((row) => [row.title, row.detail]),
    [
      ['This branch is out-of-date with the base branch', 'It is 2 commits behind. Merge the latest changes from develop into this branch.'],
      ['Auto-merge is on', 'GitHub merges this pull request once reviews and required checks pass.']
    ]
  )
})

test('offers Update branch only when behind without conflicts, and auto-merge only before it can merge', () => {
  assert.equal(canUpdateBranch(waitingInfo), false)
  assert.equal(canUpdateBranch({ ...waitingInfo, behindBy: 2 }), true)
  assert.equal(canUpdateBranch({ ...waitingInfo, behindBy: 2, mergeable: 'CONFLICTING' }), false)
  assert.equal(canUpdateBranch({ ...waitingInfo, behindBy: 2, state: 'MERGED' }), false)

  assert.equal(canToggleAutoMerge(waitingInfo), true)
  assert.equal(canToggleAutoMerge({ ...waitingInfo, mergeState: 'CLEAN' }), false)
  assert.equal(canToggleAutoMerge({ ...waitingInfo, isDraft: true }), false)
  assert.equal(canToggleAutoMerge({ ...waitingInfo, mergeState: 'CLEAN', autoMerge: true }), true)
})

test('says a clean PR is ready and a conflicted one must be fixed first', () => {
  const passing = { successful: 5, failed: 0, pending: 0, skipped: 0, failedNames: [] }
  const ready = mergeStatus({ ...waitingInfo, reviewDecision: 'APPROVED', checks: passing, mergeState: 'CLEAN' })
  assert.deepEqual(ready.at(-1)?.title, 'Ready to merge')

  const conflicted = mergeStatus({
    ...waitingInfo,
    reviewDecision: 'APPROVED',
    checks: passing,
    mergeState: 'DIRTY',
    mergeable: 'CONFLICTING'
  })
  assert.deepEqual(
    conflicted.slice(2).map((row) => [row.title, row.detail]),
    [
      ['This branch has conflicts that must be resolved', 'Resolve them against develop before merging.'],
      ['Merging is blocked', 'Resolve the conflicts first.']
    ]
  )
})

test('prefers a merge commit, then squash, then rebase, as the repository allows', () => {
  assert.equal(preferredMergeMethod({ merge: true, squash: true, rebase: true }), 'merge')
  assert.equal(preferredMergeMethod({ merge: false, squash: true, rebase: true }), 'squash')
  assert.equal(preferredMergeMethod({ merge: false, squash: false, rebase: true }), 'rebase')
  assert.equal(preferredMergeMethod({ merge: false, squash: false, rebase: false }), null)
})

test('reads owner/repo from a pull request URL on any GitHub host', () => {
  assert.equal(repoOf('https://github.com/acme/web/pull/12'), 'acme/web')
  assert.equal(repoOf('https://github.example.com/team/api/pull/3/files'), 'team/api')
  assert.equal(repoOf('https://github.com/acme/web/issues/12'), null)
})

test('reads review threads unresolved first, with outdated lines and reply counts', () => {
  const comment = (login: string, body: string, at: string) => ({
    author: { login },
    body,
    createdAt: at,
    url: `https://github.com/acme/web/pull/12#discussion_${login}`
  })
  const threads = parseThreads({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              {
                isResolved: true,
                isOutdated: false,
                path: 'src/a.ts',
                line: 10,
                comments: { totalCount: 1, nodes: [comment('ada', 'Done.', '2026-12-01T00:00:00Z')] }
              },
              {
                isResolved: false,
                isOutdated: true,
                path: 'src/b.ts',
                line: null,
                originalLine: 42,
                comments: {
                  totalCount: 25,
                  nodes: [comment('review-bot', '<!-- id -->\nPossible defect.', '2026-12-02T00:00:00Z')]
                }
              }
            ]
          }
        }
      }
    }
  })
  assert.deepEqual(threads, [
    {
      id: null,
      path: 'src/b.ts',
      line: 42,
      resolved: false,
      outdated: true, diffHunk: '',
      comments: [
        {
          author: 'review-bot',
          at: Date.parse('2026-12-02T00:00:00Z'),
          body: 'Possible defect.',
          url: 'https://github.com/acme/web/pull/12#discussion_review-bot',
          reviewId: null
        }
      ],
      moreComments: 24
    },
    {
      id: null,
      path: 'src/a.ts',
      line: 10,
      resolved: true,
      outdated: false, diffHunk: '',
      comments: [
        { author: 'ada', at: Date.parse('2026-12-01T00:00:00Z'), body: 'Done.', url: 'https://github.com/acme/web/pull/12#discussion_ada', reviewId: null }
      ],
      moreComments: 0
    }
  ])
  assert.deepEqual(parseThreads({ data: { repository: null } }), [])
  assert.deepEqual(parseThreads(null), [])
})

test('reads the page fields: author, description, totals, labels, reviewers, commits and files', () => {
  const info = parsePullRequest({
    ...waiting,
    headRefOid: 'abc123def456',
    author: { login: 'mihir' },
    createdAt: '2026-12-22T10:00:00Z',
    body: '<!-- template -->\n## Summary\nFixes the gate.',
    additions: 983,
    deletions: 77,
    changedFiles: 21,
    labels: [{ name: 'backend' }],
    assignees: [{ login: 'grace' }],
    reviewRequests: [
      { __typename: 'User', login: 'linus' },
      { __typename: 'Team', slug: 'core-product', name: 'Core Product' }
    ],
    latestReviews: [
      { author: { login: 'margaret' }, state: 'APPROVED' },
      { author: { login: 'linus' }, state: 'COMMENTED' }
    ],
    commits: [
      { oid: 'da1bca62aaaa', messageHeadline: 'feat: read client names', committedDate: '2026-12-23T10:46:59Z', authors: [{ login: 'mihir', name: 'Mihir' }] },
      { oid: '7e88282bbbbb', messageHeadline: 'fix: read the list once', committedDate: '2026-12-23T11:00:00Z', authors: [{ name: 'Bot' }] }
    ],
    files: [{ path: 'docs/a.md', additions: 1, deletions: 1, changeType: 'MODIFIED' }, { path: 'src/new.py', additions: 40, deletions: 0, changeType: 'ADDED' }]
  })
  assert.equal(info.headOid, 'abc123def456')
  assert.equal(info.author, 'mihir')
  assert.equal(info.createdAt, Date.parse('2026-12-22T10:00:00Z'))
  assert.equal(info.body, '## Summary\nFixes the gate.')
  assert.deepEqual([info.additions, info.deletions, info.changedFiles], [983, 77, 21])
  assert.deepEqual(info.labels, ['backend'])
  assert.deepEqual(info.assignees, ['grace'])
  // A requested reviewer who already commented stays listed once, as still requested.
  assert.deepEqual(info.reviewers, [
    { name: 'linus', isTeam: false, state: 'REQUESTED' },
    { name: 'core-product', isTeam: true, state: 'REQUESTED' },
    { name: 'margaret', isTeam: false, state: 'APPROVED' }
  ])
  assert.deepEqual(info.prCommits, [
    { sha: 'da1bca6', subject: 'feat: read client names', author: 'mihir', at: Date.parse('2026-12-23T10:46:59Z') },
    { sha: '7e88282', subject: 'fix: read the list once', author: 'Bot', at: Date.parse('2026-12-23T11:00:00Z') }
  ])
  assert.deepEqual(info.files, [
    { path: 'docs/a.md', added: 1, deleted: 1, change: 'MODIFIED' },
    { path: 'src/new.py', added: 40, deleted: 0, change: 'ADDED' }
  ])
})

test('cuts a very long description and says the rest is on GitHub', () => {
  const info = parsePullRequest({ ...waiting, body: 'x'.repeat(MAX_DESCRIPTION_CHARS + 50) })
  assert.ok(info.body.endsWith('…the rest is on GitHub.'))
  assert.ok(info.body.length < MAX_DESCRIPTION_CHARS + 40)
})

test('splits a pull request diff into each file, keyed by its new path', () => {
  const patch = [
    'diff --git a/docs/a.md b/docs/a.md',
    '--- a/docs/a.md',
    '+++ b/docs/a.md',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/src/old name.py b/src/new name.py',
    'similarity index 90%',
    'rename from src/old name.py',
    'rename to src/new name.py',
    ''
  ].join('\n')
  const files = splitPatch(patch)
  assert.deepEqual([...files.keys()], ['docs/a.md', 'src/new name.py'])
  assert.equal(files.get('docs/a.md'), 'diff --git a/docs/a.md b/docs/a.md\n--- a/docs/a.md\n+++ b/docs/a.md\n@@ -1 +1 @@\n-old\n+new\n')
  assert.ok(files.get('src/new name.py')?.includes('rename to src/new name.py'))
  assert.equal(splitPatch('').size, 0)
})

test('says a mergeable PR with requested changes is not ready, rather than ready to merge', () => {
  const rows = mergeStatus({
    ...waitingInfo,
    reviewDecision: 'CHANGES_REQUESTED',
    changesRequested: 1,
    pendingReviewers: 0,
    checks: { successful: 7, failed: 0, pending: 0, skipped: 1, failedNames: [] },
    mergeState: 'CLEAN'
  })
  assert.deepEqual(rows.at(-1), {
    tone: 'warning',
    icon: 'warning',
    title: 'Mergeable, but review is not done',
    detail: 'A reviewer requested changes; merging now would skip them.'
  })
})

test('keeps the commented line and the few lines above it, without the hunk header', () => {
  const hunk = ['@@ -10,6 +10,7 @@ def gate():', ' a', ' b', '-c', '+C', ' d', '+e', ''].join('\n')
  assert.equal(lastLines(hunk, 3), ['+C', ' d', '+e'].join('\n'))
  assert.equal(lastLines(hunk, 50), [' a', ' b', '-c', '+C', ' d', '+e'].join('\n'))
  assert.equal(lastLines('', 8), '')
})

test('gives each thread the code its first comment was left on', () => {
  const [thread] = parseThreads({
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              {
                id: 'T',
                isResolved: false,
                isOutdated: false,
                path: 'gate.py',
                line: 12,
                comments: {
                  totalCount: 2,
                  nodes: [
                    { author: { login: 'ada' }, body: 'Why?', createdAt: '2026-12-01T00:00:00Z', url: 'u1', diffHunk: '@@ -1,2 +1,2 @@\n-old\n+new' },
                    { author: { login: 'me' }, body: 'Because.', createdAt: '2026-12-02T00:00:00Z', url: 'u2', diffHunk: 'ignored' }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  })
  assert.equal(thread.diffHunk, '-old\n+new')
  assert.deepEqual(thread.comments.map((c) => c.author), ['ada', 'me'])
})

test('collects the logins GitHub types as Bot in the review threads', () => {
  const answer = {
    data: {
      repository: {
        pullRequest: {
          reviewThreads: {
            nodes: [
              { comments: { nodes: [{ author: { login: 'cursor', __typename: 'Bot' } }, { author: { login: 'mihir', __typename: 'User' } }] } },
              { comments: { nodes: [{ author: { login: 'cursor', __typename: 'Bot' } }, { author: null }] } }
            ]
          }
        }
      }
    }
  }
  assert.deepEqual(botsInThreads(answer), ['cursor'])
  assert.deepEqual(botsInThreads({}), [])
})

/** Only the fields gh always sends. */
const bare: RawPullRequest = {
  number: 1,
  title: 't',
  url: 'https://github.com/acme/web/pull/1',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'f'
}

/** A review thread answer with the given thread nodes. */
const threadsAnswer = (nodes: unknown) => ({ data: { repository: { pullRequest: { reviewThreads: { nodes } } } } })

test('fills every missing or null field of a pull request with an empty value', () => {
  const empty = {
    ...bare,
    headOid: null,
    author: 'unknown',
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
    commitCount: 0,
    reviewDecision: null,
    approvals: 0,
    changesRequested: 0,
    pendingReviewers: 0,
    checks: { successful: 0, failed: 0, pending: 0, skipped: 0, failedNames: [] },
    mergeState: 'UNKNOWN',
    mergeable: 'UNKNOWN',
    autoMerge: false,
    autoMergeMethod: null,
    behindBy: null,
    checkList: [],
    reviews: [],
    comments: [],
    threads: [],
    bots: [],
    viewer: null
  }
  assert.deepEqual(parsePullRequest(bare), empty)
  const nulls: RawPullRequest = {
    ...bare,
    reviewDecision: null,
    statusCheckRollup: null,
    reviewRequests: null,
    latestReviews: null,
    comments: null,
    commits: null,
    autoMergeRequest: null,
    author: null,
    labels: null,
    assignees: null,
    files: null
  }
  assert.deepEqual(parsePullRequest(nulls), empty)
})

test('passes through draft, closed and merged states and the extras', () => {
  assert.equal(parsePullRequest({ ...bare, isDraft: true }).isDraft, true)
  assert.equal(parsePullRequest({ ...bare, state: 'CLOSED' }).state, 'CLOSED')
  const merged = parsePullRequest(
    { ...bare, state: 'MERGED' },
    { behindBy: 0, autoMergeMethod: 'squash', bots: ['cursor'], viewer: 'ada' }
  )
  assert.deepEqual([merged.state, merged.behindBy, merged.autoMergeMethod, merged.bots, merged.viewer], ['MERGED', 0, 'squash', ['cursor'], 'ada'])
})

test('treats an empty or unknown review decision as none', () => {
  assert.equal(parsePullRequest({ ...bare, reviewDecision: '' }).reviewDecision, null)
  assert.equal(parsePullRequest({ ...bare, reviewDecision: 'SOMETHING_NEW' }).reviewDecision, null)
  assert.equal(parsePullRequest({ ...bare, reviewDecision: 'CHANGES_REQUESTED' }).reviewDecision, 'CHANGES_REQUESTED')
})

test('sorts every check run conclusion and status into an outcome', () => {
  const run = (name: string, status: string, conclusion: string | null) => ({ __typename: 'CheckRun', name, status, conclusion })
  const done = (conclusion: string | null) => run(String(conclusion), 'COMPLETED', conclusion)
  const info = parsePullRequest({
    ...bare,
    statusCheckRollup: [
      done('SUCCESS'),
      done('NEUTRAL'),
      done('SKIPPED'),
      done('FAILURE'),
      done('CANCELLED'),
      done('TIMED_OUT'),
      done('ACTION_REQUIRED'),
      done('STALE'),
      done('STARTUP_FAILURE'),
      done(null),
      run('running', 'IN_PROGRESS', null),
      run('queued', 'QUEUED', null),
      run('waiting', 'PENDING', null)
    ]
  })
  assert.deepEqual(
    info.checkList.map((c) => `${c.outcome}:${c.name}`),
    [
      'failed:FAILURE',
      'failed:CANCELLED',
      'failed:TIMED_OUT',
      'failed:ACTION_REQUIRED',
      'failed:STALE',
      'failed:STARTUP_FAILURE',
      'failed:null',
      'pending:running',
      'pending:queued',
      'pending:waiting',
      'successful:SUCCESS',
      'successful:NEUTRAL',
      'skipped:SKIPPED'
    ]
  )
  // Only five failing names are kept, while every failure is counted.
  assert.deepEqual(info.checks, {
    successful: 2,
    failed: 7,
    pending: 3,
    skipped: 1,
    failedNames: ['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STALE']
  })
})

test('reads every commit status state, with a missing one as pending', () => {
  const status = (context: string, state?: string) => ({ __typename: 'StatusContext', context, state })
  const info = parsePullRequest({
    ...bare,
    statusCheckRollup: [status('a', 'SUCCESS'), status('b', 'EXPECTED'), status('c'), status('d', 'FAILURE'), status('e', 'ERROR')]
  })
  assert.deepEqual(info.checks, { successful: 1, failed: 2, pending: 2, skipped: 0, failedNames: ['d', 'e'] })
})

test('names a check without repeating its workflow, or says it is unnamed', () => {
  const info = parsePullRequest({
    ...bare,
    statusCheckRollup: [{ name: 'CI', workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE' }, { status: 'QUEUED' }]
  })
  assert.deepEqual(info.checkList, [
    { name: 'CI', outcome: 'failed', url: null },
    { name: 'unnamed check', outcome: 'pending', url: null }
  ])
})

test('lists at most sixty checks, keeping a late failure, and still counts them all', () => {
  const passed = Array.from({ length: 70 }, (_, i) => check('SUCCESS', `ok${i}`))
  const info = parsePullRequest({ ...bare, statusCheckRollup: [...passed, check('FAILURE', 'late')] })
  assert.equal(info.checkList.length, 60)
  assert.equal(info.checkList[0].name, 'late')
  assert.deepEqual([info.checks.successful, info.checks.failed], [70, 1])
})

test('names teams by slug, falls back for nameless reviewers, and lists nobody twice', () => {
  const info = parsePullRequest({
    ...bare,
    reviewRequests: [
      { __typename: 'Team', name: 'Core Product' },
      { __typename: 'User' },
      { __typename: 'User', login: 'ada' },
      { __typename: 'User', login: 'ada' }
    ],
    latestReviews: [
      { author: { login: 'review-bot' }, state: 'CHANGES_REQUESTED' },
      { author: { login: 'review-bot' }, state: 'APPROVED' },
      { author: { login: 'margaret' }, state: 'DISMISSED' },
      { author: { login: 'grace' } },
      { author: { login: 'linus' }, state: 'REQUESTED' }
    ]
  })
  assert.deepEqual(info.reviewers, [
    { name: 'Core Product', isTeam: true, state: 'REQUESTED' },
    { name: 'unknown', isTeam: false, state: 'REQUESTED' },
    { name: 'ada', isTeam: false, state: 'REQUESTED' },
    { name: 'review-bot', isTeam: false, state: 'CHANGES_REQUESTED' },
    { name: 'margaret', isTeam: false, state: 'DISMISSED' },
    { name: 'grace', isTeam: false, state: 'COMMENTED' },
    { name: 'linus', isTeam: false, state: 'COMMENTED' }
  ])
})

test('keeps the ten newest comments, newest first, with undated ones last', () => {
  const comments = Array.from({ length: 12 }, (_, i) => ({ createdAt: `2026-12-${String(i + 1).padStart(2, '0')}T00:00:00Z`, body: `c${i + 1}` }))
  const info = parsePullRequest({ ...bare, comments: [{ createdAt: 'not a date', body: 'undated' }, ...comments] })
  assert.deepEqual(info.comments.map((c) => c.body), ['c12', 'c11', 'c10', 'c9', 'c8', 'c7', 'c6', 'c5', 'c4', 'c3'])
  assert.equal(info.comments[0].author, 'unknown')
})

test('keeps the last hundred commits and first three hundred files, and counts them all', () => {
  const info = parsePullRequest({
    ...bare,
    commits: Array.from({ length: 101 }, (_, i) => ({ messageHeadline: `m${i}` })),
    files: Array.from({ length: 301 }, (_, i) => ({ path: `f${i}` }))
  })
  assert.deepEqual([info.prCommits.length, info.prCommits[0].subject, info.commitCount], [100, 'm1', 101])
  assert.deepEqual(info.prCommits[0], { sha: '', subject: 'm1', author: 'unknown', at: 0 })
  assert.deepEqual([info.files.length, info.changedFiles], [300, 301])
  assert.deepEqual(info.files[0], { path: 'f0', added: 0, deleted: 0, change: 'MODIFIED' })
})

test('drops unnamed labels and assignees, and falls back to a commit author name for an empty login', () => {
  const info = parsePullRequest({
    ...bare,
    labels: [{}, { name: '' }, { name: 'x' }],
    assignees: [{}, { login: 'ada' }],
    commits: [{ authors: [{ login: '', name: 'Ada L' }] }]
  })
  assert.deepEqual([info.labels, info.assignees, info.prCommits[0].author], [['x'], ['ada'], 'Ada L'])
})

test('shortens a comment only past 600 characters, after removing hidden markers', () => {
  assert.equal(shortenBody(undefined), '')
  assert.equal(shortenBody('  <!-- a\nmultiline\nmarker -->  '), '')
  assert.equal(shortenBody('a<!--1-->b<!--2-->c'), 'abc')
  assert.equal(shortenBody('x <!-- never closed'), 'x <!-- never closed')
  assert.equal(shortenBody('x'.repeat(600)), 'x'.repeat(600))
  assert.equal(shortenBody('x'.repeat(601)), `${'x'.repeat(600)}…`)
  assert.equal(shortenBody(`${'x'.repeat(598)}   tail`), `${'x'.repeat(598)}…`)
})

test('keeps a description at the limit whole', () => {
  assert.equal(parsePullRequest({ ...bare, body: 'x'.repeat(MAX_DESCRIPTION_CHARS) }).body, 'x'.repeat(12_000))
  assert.equal(
    parsePullRequest({ ...bare, body: 'x'.repeat(MAX_DESCRIPTION_CHARS + 1) }).body,
    `${'x'.repeat(12_000)}\n\n…the rest is on GitHub.`
  )
})

test('orders threads by file then line, and fills a thread with no comments', () => {
  const threads = parseThreads(
    threadsAnswer([
      { path: 'b.ts', line: 1 },
      { path: 'a.ts', line: 30 },
      { path: 'a.ts', line: null, originalLine: null },
      { path: 'a.ts', line: 4, comments: { nodes: [] } },
      { comments: null }
    ])
  )
  assert.deepEqual(
    threads.map((t) => [t.path, t.line]),
    [['', null], ['a.ts', null], ['a.ts', 4], ['a.ts', 30], ['b.ts', 1]]
  )
  assert.deepEqual(threads[0], {
    id: null,
    path: '',
    line: null,
    resolved: false,
    outdated: false,
    diffHunk: '',
    comments: [],
    moreComments: 0
  })
  assert.deepEqual(parseThreads(threadsAnswer(null)), [])
  assert.deepEqual(parseThreads(undefined), [])
})

test('reads every review with its id, and the review each comment was written in', () => {
  const answer = {
    data: {
      repository: {
        pullRequest: {
          reviews: {
            nodes: [
              { id: 'R1', state: 'COMMENTED', body: '', submittedAt: '2026-12-02T00:00:00Z', author: { login: 'coderabbitai', __typename: 'Bot' } },
              { id: 'R2', state: 'PENDING', body: 'draft', submittedAt: null, author: { login: 'ada', __typename: 'User' } },
              { id: 'R3', state: 'COMMENTED', body: '', submittedAt: '2026-12-03T00:00:00Z', author: { login: 'ada', __typename: 'User' } }
            ]
          },
          reviewThreads: {
            nodes: [
              {
                path: 'src/a.ts',
                line: 3,
                comments: {
                  totalCount: 2,
                  nodes: [
                    { author: { login: 'coderabbitai', __typename: 'Bot' }, body: 'Bug.', pullRequestReview: { id: 'R1' } },
                    { author: { login: 'ada', __typename: 'User' }, body: 'Fixed.', pullRequestReview: { id: 'R3' } }
                  ]
                }
              }
            ]
          }
        }
      }
    }
  }
  const reviews = parseReviews(answer)

  // A draft review is only its author's, so it is left out.
  assert.deepEqual(reviews?.map((r) => [r.id, r.author]), [['R1', 'coderabbitai'], ['R3', 'ada']])
  assert.deepEqual(parseThreads(answer)[0].comments.map((c) => c.reviewId), ['R1', 'R3'])
  assert.deepEqual(botsInThreads(answer), ['coderabbitai'])
  // The timeline takes every review; approvals still count each person's latest only.
  const info = parsePullRequest({ ...waiting, latestReviews: [] }, { reviews })
  assert.deepEqual(info.reviews.map((r) => r.id), ['R3', 'R1'])
  assert.equal(parseReviews({ data: { repository: { pullRequest: {} } } }), null)
})

test('keeps the finding of a bot comment whose log section would fill the length limit', () => {
  const body = `<details>\n<summary>Analysis chain</summary>\n\n${'log line\n'.repeat(200)}</details>\n\nThe guard is missing.`
  const [thread] = parseThreads(threadsAnswer([{ comments: { totalCount: 1, nodes: [{ body }] } }]))
  assert.ok(thread.comments[0].body.endsWith('The guard is missing.'), thread.comments[0].body)
})

test('reads a thread comment with no author, date or link', () => {
  const [thread] = parseThreads(threadsAnswer([{ comments: { totalCount: 0, nodes: [{ author: null }] } }]))
  assert.deepEqual(thread.comments, [{ author: 'unknown', at: 0, body: '', url: null, reviewId: null }])
  assert.equal(thread.moreComments, 0)
})

test('keeps a hunk shorter than asked, extra trailing newlines aside, and the no-newline marker', () => {
  assert.equal(lastLines('@@ -1 +1 @@\n-a\n+b\n\n\n', 8), '-a\n+b')
  assert.equal(lastLines('@@ -1 +1 @@', 8), '')
  assert.equal(lastLines('-a\n\\ No newline at end of file\n+b', 2), '\\ No newline at end of file\n+b')
})

test('lists no bots for missing comments, unnamed bots or ordinary users', () => {
  assert.deepEqual(botsInThreads(null), [])
  assert.deepEqual(
    botsInThreads(threadsAnswer([{}, { comments: { nodes: null } }, { comments: { nodes: [{ author: { __typename: 'Bot' } }, { author: { login: 'some-bot' } }] } }])),
    []
  )
})

test('splits binary files, mode changes and missing final newlines, and ignores text before the first file', () => {
  const binary = 'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ\n'
  const mode = 'diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n'
  const last = 'diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-diff --git a/fake b/fake\n+x\n\\ No newline at end of file'
  const files = splitPatch(`From abc\nSubject: x\n\n${binary}${mode}${last}`)
  assert.deepEqual([...files], [['logo.png', binary], ['run.sh', mode], ['a.txt', last]])
  assert.equal(splitPatch('not a patch\n').size, 0)
})

test('reads no repository from ssh addresses, bare repository URLs or garbage', () => {
  assert.equal(repoOf('http://ghe.local:8443/a-b/c.d/pull/7#discussion'), 'a-b/c.d')
  for (const url of [
    '',
    'garbage',
    'git@github.com:acme/web.git',
    'ssh://git@github.com/acme/web/pull/1',
    'https://github.com/acme/web.git',
    'https://github.com/acme/web/pull/',
    'https://github.com/acme/pull/1',
    'see https://github.com/acme/web/pull/1'
  ]) {
    assert.equal(repoOf(url), null)
  }
})

test('refuses empty replies and comments before calling gh', async () => {
  await assert.rejects(replyToThread('/', 'T', ' \n\t '), /A reply needs some text\./)
  await assert.rejects(commentOnPullRequest('/', 1, ''), /A comment needs some text\./)
})

test('refuses to merge or auto-merge without an allowed method, before calling gh', async () => {
  await assert.rejects(mergePullRequest('/', 1, null), /allows no merge method that Orca can use/)
  await assert.rejects(setAutoMerge('/', 1, true, null), /allows no merge method that auto-merge can use/)
})

test('refuses to re-run when no failing check is a GitHub Actions run, before calling gh', async () => {
  const none = /nothing to re-run/
  await assert.rejects(rerunFailedChecks('/', { checkList: [] }), none)
  await assert.rejects(
    rerunFailedChecks('/', {
      checkList: [
        { name: 'ci', outcome: 'failed', url: 'https://ci.example.com/1' },
        { name: 'x', outcome: 'failed', url: null },
        { name: 'ok', outcome: 'successful', url: 'https://github.com/acme/web/actions/runs/5/job/6' }
      ]
    }),
    none
  )
})

test('splits a diff whose file names git quoted, or that hold " b/"', () => {
  const quoted = [
    'diff --git a/plain.txt b/plain.txt',
    '+plain',
    'diff --git "a/\\303\\251t\\303\\251.txt" "b/\\303\\251t\\303\\251.txt"',
    '+accented',
    'diff --git "a/tab\\there.txt" "b/tab\\there.txt"',
    '+tab',
    'diff --git "a/say \\"hi\\".txt" "b/say \\"hi\\".txt"',
    '+quotes',
    ''
  ].join('\n')
  const files = splitPatch(quoted)
  assert.deepEqual([...files.keys()], ['plain.txt', 'été.txt', 'tab\there.txt', 'say "hi".txt'])
  assert.ok(files.get('plain.txt')?.endsWith('+plain\n'), files.get('plain.txt'))
  assert.ok(files.get('été.txt')?.includes('+accented') && !files.get('plain.txt')?.includes('accented'))

  // A path holding " b/" is split where the two halves match.
  const spaced = splitPatch('diff --git a/x b/y.txt b/x b/y.txt\n+one\n')
  assert.deepEqual([...spaced.keys()], ['x b/y.txt'])
  // A rename keys by the new path, from its rename line.
  const renamed = splitPatch('diff --git a/old b/new name.txt b/new name.txt\nsimilarity index 90%\nrename from old b/new name.txt\nrename to new name.txt\n')
  assert.deepEqual([...renamed.keys()], ['new name.txt'])
})
