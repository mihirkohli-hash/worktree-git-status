// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. The worker reads workspace.list, so each scenario seeds it. `demo` answers the panel's
// requests with made-up data, for the screenshots in the README.
import { defineCheck } from 'orca/testing'
import { type GitStatus, type PullRequestInfo, summarizePullRequest, type WorktreeView } from './model'

const minute = 60_000
const now = Date.now()
const ago = (minutes: number) => now - minutes * minute

function git(overrides: Partial<GitStatus>): GitStatus {
  return {
    branch: 'main', head: 'a1b2c3d', upstream: null, ahead: 0, behind: 0, conflicted: [], staged: [],
    unstaged: [], untracked: [], truncated: 0, remote: 'origin', commitsBase: null, commits: [], ...overrides
  }
}

function worktree(workspaceId: string, name: string, overrides: Partial<WorktreeView>): WorktreeView {
  return {
    workspaceId, name, project: 'web', projectId: 'p-web', path: `/demo/web/${name}`, git: git({ branch: name }),
    gitError: null, agents: [], updatedAt: now, ...overrides
  }
}

const login = worktree('wt-login', 'login-redirect', {
  git: git({
    branch: 'login-redirect',
    upstream: 'origin/login-redirect',
    ahead: 1,
    staged: [{ path: 'src/auth/redirect.ts', origPath: null, code: 'M', added: 14, deleted: 3 }],
    unstaged: [{ path: 'src/auth/session.ts', origPath: null, code: 'M', added: 6, deleted: 2 }],
    untracked: [{ path: 'docs/login-flow.md', origPath: null, code: '?', added: 22, deleted: 0 }],
    commitsBase: 'origin/main',
    commits: [
      { sha: 'f3e9a10', subject: 'Send people back to the page they asked for', at: ago(35) },
      { sha: 'c71d2b4', subject: 'Keep the return path through sign-in', at: ago(80) }
    ]
  }),
  agents: [{ terminalId: 't-1', title: 'Login redirect', agent: 'claude', state: 'working', since: ago(2) }]
})
const tokens = worktree('wt-tokens', 'session-tokens', {})
const docs = worktree('wt-docs', 'docs-refresh', { agents: [{ terminalId: 't-2', title: 'Docs', agent: 'codex', state: 'done', since: ago(50) }] })

const loginPr: PullRequestInfo = {
  number: 128,
  title: 'Send people back to the page they asked for after sign-in',
  url: 'https://github.com/acme/web/pull/128',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'session-tokens',
  headRefName: 'login-redirect',
  headOid: 'f3e9a10',
  author: 'ada-lovelace',
  createdAt: ago(240),
  body: 'Signing in always landed on the home page.\nThis keeps the page you asked for and returns you there.\n\n* Stores the return path before sign-in\n* Refuses paths on other sites',
  additions: 42,
  deletions: 9,
  changedFiles: 3,
  labels: ['auth', 'bug'],
  assignees: ['ada-lovelace'],
  reviewers: [
    { name: 'grace-hopper', isTeam: false, state: 'APPROVED' },
    { name: 'alan-turing', isTeam: false, state: 'CHANGES_REQUESTED' },
    { name: 'web-team', isTeam: true, state: 'REQUESTED' }
  ],
  prCommits: [
    { sha: 'c71d2b4', subject: 'Keep the return path through sign-in', author: 'ada-lovelace', at: ago(80) },
    { sha: 'f3e9a10', subject: 'Send people back to the page they asked for', author: 'ada-lovelace', at: ago(35) }
  ],
  files: [
    { path: 'src/auth/redirect.ts', added: 28, deleted: 4, change: 'MODIFIED' },
    { path: 'src/auth/session.ts', added: 6, deleted: 5, change: 'MODIFIED' },
    { path: 'src/auth/redirect.test.ts', added: 8, deleted: 0, change: 'ADDED' }
  ],
  commitCount: 2,
  reviewDecision: 'CHANGES_REQUESTED',
  approvals: 1,
  changesRequested: 1,
  pendingReviewers: 1,
  checks: { successful: 5, failed: 1, pending: 1, skipped: 0, failedNames: ['e2e / safari'] },
  mergeState: 'BLOCKED',
  mergeable: 'MERGEABLE',
  autoMerge: false,
  autoMergeMethod: 'squash',
  behindBy: 0,
  checkList: [
    { name: 'e2e / safari', outcome: 'failed', url: 'https://github.com/acme/web/actions/runs/1' },
    { name: 'e2e / chrome', outcome: 'pending', url: null },
    { name: 'lint', outcome: 'successful', url: null },
    { name: 'unit tests', outcome: 'successful', url: null },
    { name: 'typecheck', outcome: 'successful', url: null },
    { name: 'build', outcome: 'successful', url: null }
  ],
  reviews: [
    { id: 'review-3', author: 'ada-lovelace', state: 'COMMENTED', at: ago(12), body: '' },
    {
      id: 'review-2',
      author: 'alan-turing',
      state: 'CHANGES_REQUESTED',
      at: ago(20),
      body: 'One case left: a return path with a full URL to another site.\n```ts\nredirectTo(\'https://other.example/\')\n```'
    },
    { id: 'review-1', author: 'grace-hopper', state: 'APPROVED', at: ago(60), body: 'Reads well. Thanks for the test.' }
  ],
  comments: [{ author: 'ada-lovelace', at: ago(15), body: 'Good catch, fixing it now.' }],
  threads: [
    {
      id: 'thread-1',
      path: 'src/auth/redirect.ts',
      line: 18,
      resolved: false,
      outdated: false,
      diffHunk: '@@ -12,6 +12,10 @@\n+  const target = new URL(returnTo, origin)\n+  if (target.origin !== origin) return "/"',
      comments: [
        { author: 'alan-turing', at: ago(20), body: 'Should this also refuse `//other.example`?', url: null, reviewId: 'review-2' },
        { author: 'ada-lovelace', at: ago(12), body: 'Yes. The URL check covers it; I added a test.', url: null, reviewId: 'review-3' }
      ],
      moreComments: 0
    }
  ],
  bots: [],
  viewer: 'ada-lovelace'
}

const tokensPr: PullRequestInfo = {
  ...loginPr,
  number: 121,
  title: 'Rotate session tokens on sign-in',
  url: 'https://github.com/acme/web/pull/121',
  baseRefName: 'main',
  headRefName: 'session-tokens',
  reviewDecision: 'APPROVED',
  approvals: 2,
  changesRequested: 0,
  pendingReviewers: 0,
  checks: { successful: 7, failed: 0, pending: 0, skipped: 0, failedNames: [] },
  mergeState: 'CLEAN',
  reviews: [],
  threads: [],
  comments: []
}

const prOf: Record<string, PullRequestInfo | null> = { 'wt-login': loginPr, 'wt-tokens': tokensPr, 'wt-docs': null }
const viewOf: Record<string, WorktreeView> = { 'wt-login': login, 'wt-tokens': tokens, 'wt-docs': docs }
const chats = [
  { sessionId: 's-login', title: 'Login redirect', agent: 'claude', since: ago(2), state: 'working' as const },
  { sessionId: 's-docs', title: 'Docs refresh', agent: 'codex', since: ago(50), state: 'done' as const }
]

export default defineCheck({
  noWorktrees: {
    results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
  },
  notARepo: {
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'wt-tmp', kind: 'worktree', name: 'scratch', path: '/', branch: 'main', hostId: 'local' }
        ],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  },
  demo: {
    results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } },
    requests: {
      'status.list': () => ({ worktrees: [login, tokens, docs] }),
      'pr.get': ({ workspaceId }) => ({ pr: prOf[workspaceId] ?? null, error: null, fetchedAt: now }),
      'chat.activeTab': () => ({
        tab: { tabId: 't-1', worktreeId: `repo-web::${login.path}`, sessionId: 's-login', title: 'Login redirect', agent: 'claude' },
        available: true
      }),
      'chat.worktrees': () => ({ chat: ['wt-login'], stacked: ['wt-tokens'], sessions: 1, chats, sessionId: 's-login', stackChecked: true }),
      'pr.overview': ({ workspaceIds }) => ({
        items: workspaceIds.flatMap((id) => (prOf[id] ? [summarizePullRequest(viewOf[id], prOf[id]!)] : []))
      })
    },
    events: [
      { event: 'workspace.changed', payload: { context: { workspaceId: `repo-web::${login.path}`, branch: 'login-redirect', displayName: 'login-redirect', terminals: [] } } }
    ]
  }
})
