// The worker with a stand-in GitHub and Orca CLI over a real git repository: the pull request
// cache, the GitHub actions and their errors, without a network or an Orca window.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { runGit } from './git'
import type { MergeMethod, PullRequestInfo, PullRequestState } from './model'
import { realServices, type Services } from './services'
import * as main from './worker'

const EVENTS = ['workspace.changed', 'workspace.created', 'workspace.removed', 'agent.status.changed']

const openPr: PullRequestInfo = {
  number: 7,
  title: 'Add b',
  url: 'https://github.com/acme/web/pull/7',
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
  reviewDecision: 'REVIEW_REQUIRED',
  approvals: 0,
  changesRequested: 0,
  pendingReviewers: 1,
  checks: { successful: 1, failed: 0, pending: 0, skipped: 0, failedNames: [] },
  mergeState: 'BLOCKED',
  mergeable: 'MERGEABLE',
  autoMerge: false,
  autoMergeMethod: 'squash',
  behindBy: 0,
  checkList: [],
  reviews: [],
  comments: [],
  threads: [],
  bots: [],
  viewer: null
}

type Call = { fn: string; args: unknown[] }

/** Real git, recorded stand-ins for GitHub and Orca's CLI. */
function fakeServices(initial: PullRequestInfo | null) {
  const calls: Call[] = []
  let pr: PullRequestInfo | null = initial
  let failRead: string | null = null
  const services: Services = {
    ...realServices,
    // Never the real Orca profile: these tests set the tab state themselves when they need it.
    activeTab: null,
    async readPullRequest(path, branch) {
      calls.push({ fn: 'readPullRequest', args: [path, branch] })
      if (failRead) throw new Error(failRead)
      return pr
    },
    async updateBranch(path, number) {
      calls.push({ fn: 'updateBranch', args: [path, number] })
      if (pr) pr = { ...pr, behindBy: 0 }
    },
    async setAutoMerge(path, number, enable, method: MergeMethod | null) {
      calls.push({ fn: 'setAutoMerge', args: [path, number, enable, method] })
      if (number === 404) throw new Error('Auto merge is not allowed for this repository')
      if (pr) pr = { ...pr, autoMerge: enable }
    },
    async openDiffTab(path, file, staged) {
      calls.push({ fn: 'openDiffTab', args: [path, file, staged] })
    },
    async replyToThread(path, threadId, body) {
      calls.push({ fn: 'replyToThread', args: [path, threadId, body] })
    },
    async setThreadResolved(path, threadId, resolved) {
      calls.push({ fn: 'setThreadResolved', args: [path, threadId, resolved] })
    },
    async commentOnPullRequest(path, number, body) {
      calls.push({ fn: 'commentOnPullRequest', args: [path, number, body] })
    },
    async rerunFailedChecks(path) {
      calls.push({ fn: 'rerunFailedChecks', args: [path] })
      return 1
    },
    async markReadyForReview(path, number) {
      calls.push({ fn: 'markReadyForReview', args: [path, number] })
    },
    async mergePullRequest(path, number, method) {
      calls.push({ fn: 'mergePullRequest', args: [path, number, method] })
    }
  }
  return {
    services,
    calls,
    reads: () => calls.filter((c) => c.fn === 'readPullRequest').length,
    setPr: (next: PullRequestInfo | null) => (pr = next),
    failReads: (message: string | null) => (failRead = message)
  }
}

async function makeRepo(branch: string): Promise<{ root: string; repo: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wgs-services-')))
  const repo = join(root, 'repo')
  await runGit(root, ['init', '-q', '-b', branch, repo])
  await runGit(repo, ['config', 'user.name', 'Test'])
  await runGit(repo, ['config', 'user.email', 'test@example.com'])
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await runGit(repo, ['add', 'a.txt'])
  await runGit(repo, ['commit', '-q', '-m', 'init'])
  return { root, repo }
}

async function mount(repo: string, services: Services) {
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [{ id: 'wt-1', kind: 'worktree', name: 'repo', path: repo, branch: 'feature', hostId: 'local' }],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  })
  const module = {
    default: (orca: OrcaWorkerApi) => main.activateWith(orca, services),
    deactivate: main.deactivate
  }
  return mountWorker(module, { host, events: EVENTS })
}

test("reads the branch's pull request once, answers from cache, and re-reads when forced", async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(openPr)
  const worker = await mount(repo, fake.services)
  try {
    const first = (await worker.request('pr.get', { workspaceId: 'wt-1' })) as PullRequestState
    assert.equal(first.pr?.number, 7)
    assert.deepEqual(fake.calls[0], { fn: 'readPullRequest', args: [repo, 'feature'] })
    // The first read is a change, so open panels hear it.
    assert.equal(worker.posts.filter((p) => p.event === 'pr.updated').length, 1)

    await worker.request('pr.get', { workspaceId: 'wt-1' })
    assert.equal(fake.reads(), 1)

    fake.setPr({ ...openPr, reviewDecision: 'APPROVED', approvals: 1 })
    const forced = (await worker.request('pr.get', { workspaceId: 'wt-1', force: true })) as PullRequestState
    assert.equal(forced.pr?.reviewDecision, 'APPROVED')
    assert.equal(fake.reads(), 2)
    assert.equal(worker.posts.filter((p) => p.event === 'pr.updated').length, 2)

    // Re-reading an unchanged PR posts nothing.
    await worker.request('pr.get', { workspaceId: 'wt-1', force: true })
    assert.equal(worker.posts.filter((p) => p.event === 'pr.updated').length, 2)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('answers no pull request for a detached HEAD without asking GitHub', async () => {
  const { root, repo } = await makeRepo('feature')
  await runGit(repo, ['checkout', '-q', '--detach'])
  const fake = fakeServices(openPr)
  const worker = await mount(repo, fake.services)
  try {
    const state = (await worker.request('pr.get', { workspaceId: 'wt-1' })) as PullRequestState
    assert.equal(state.pr, null)
    assert.equal(state.error, null)
    assert.equal(fake.reads(), 0)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('passes a GitHub failure to the panel instead of throwing', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(openPr)
  fake.failReads('gh: To get started with GitHub CLI, please run: gh auth login')
  const worker = await mount(repo, fake.services)
  try {
    const state = (await worker.request('pr.get', { workspaceId: 'wt-1' })) as PullRequestState
    assert.equal(state.pr, null)
    assert.match(state.error ?? '', /gh auth login/)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('updates the branch and sets auto-merge with the method GitHub allows, then re-reads the PR', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices({ ...openPr, behindBy: 3 })
  const worker = await mount(repo, fake.services)
  try {
    await worker.request('pr.get', { workspaceId: 'wt-1' })
    const updated = (await worker.request('pr.updateBranch', { workspaceId: 'wt-1', number: 7 })) as PullRequestState
    assert.equal(updated.pr?.behindBy, 0)

    const merged = (await worker.request('pr.autoMerge', { workspaceId: 'wt-1', number: 7, enable: true })) as PullRequestState
    assert.equal(merged.pr?.autoMerge, true)
    assert.deepEqual(
      fake.calls.filter((c) => c.fn !== 'readPullRequest'),
      [
        { fn: 'updateBranch', args: [repo, 7] },
        { fn: 'setAutoMerge', args: [repo, 7, true, 'squash'] }
      ]
    )
    // Each action re-reads the PR so the panel shows GitHub's answer, not a guess.
    assert.equal(fake.reads(), 3)

    await assert.rejects(
      worker.request('pr.autoMerge', { workspaceId: 'wt-1', number: 404, enable: true }),
      /not allowed/
    )
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('re-reads a watched pull request after a commit moves the branch', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(openPr)
  const worker = await mount(repo, fake.services)
  try {
    await worker.request('pr.get', { workspaceId: 'wt-1' })
    await writeFile(join(repo, 'b.txt'), 'b\n')
    await worker.request('git.stage', { workspaceId: 'wt-1', paths: ['b.txt'] })
    await worker.request('git.commit', { workspaceId: 'wt-1', message: 'add b' })
    // The commit changes HEAD; the worker re-reads the PR without being asked.
    const deadline = Date.now() + 5_000
    while (fake.reads() < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25))
    assert.equal(fake.reads(), 2)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('opens the side-by-side tab through Orca and refuses unknown worktrees', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(null)
  const worker = await mount(repo, fake.services)
  try {
    await worker.request('status.list')
    await worker.request('file.diffTab', { workspaceId: 'wt-1', path: 'a.txt', staged: true })
    assert.deepEqual(fake.calls.at(-1), { fn: 'openDiffTab', args: [repo, 'a.txt', true] })

    for (const [name, input] of [
      ['git.stage', { workspaceId: 'nope', paths: ['a.txt'] }],
      ['git.push', { workspaceId: 'nope' }],
      ['file.diff', { workspaceId: 'nope', path: 'a.txt', origPath: null, kind: 'unstaged' }],
      ['pr.updateBranch', { workspaceId: 'nope', number: 1 }]
    ] as const) {
      await assert.rejects(worker.request(name, input as never), /unknown worktree nope/)
    }
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('lists only open PRs for the overview, in the order asked, right after the worker starts', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(openPr)
  const worker = await mount(repo, fake.services)
  try {
    // No status.list first: git status is not read yet, and the overview must read it itself.
    const { items } = (await worker.request('pr.overview', { workspaceIds: ['wt-1', 'missing'] })) as {
      items: { workspaceId: string; number: number; tags: string[] }[]
    }
    assert.deepEqual(items.map((i) => [i.workspaceId, i.number]), [['wt-1', 7]])
    assert.deepEqual(items[0].tags, ['review'])

    // A merged PR is left out of the overview.
    fake.setPr({ ...openPr, state: 'MERGED' })
    await worker.request('pr.get', { workspaceId: 'wt-1', force: true })
    const after = (await worker.request('pr.overview', { workspaceIds: ['wt-1'] })) as { items: unknown[] }
    assert.deepEqual(after.items, [])
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test("finds the worktrees a chat mentions in its sessions, and the PRs stacked on them", async () => {
  const repos = await Promise.all(['task/a', 'task/b', 'task/c'].map((branch) => makeRepo(branch)))
  const [a, b, c] = repos.map((r) => r.repo)
  // task/b builds on task/a; task/c merges into main and builds on nothing here.
  const bases: Record<string, string> = { 'task/a': 'main', 'task/b': 'task/a', 'task/c': 'main' }
  const searched: string[] = []
  const services: Services = {
    ...realServices,
    // Never the real Orca profile: these tests set the tab state themselves when they need it.
    activeTab: null,
    async readPullRequest(_path, branch) {
      // task/c has no pull request yet.
      if (branch === 'task/c') return null
      return { ...openPr, number: branch.charCodeAt(5), headRefName: branch, baseRefName: bases[branch] }
    },
    async searchSessions(path) {
      searched.push(path)
      return { sessionIds: path === a ? ['s-chat'] : ['s-other'], cursor: null }
    }
  }
  const workspace = (id: string, path: string, branch: string) => ({
    id,
    kind: 'worktree',
    name: branch,
    projectId: 'p-web',
    path,
    branch,
    hostId: 'local'
  })
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [workspace('wt-a', a, 'task/a'), workspace('wt-b', b, 'task/b'), workspace('wt-c', c, 'task/c')],
        truncated: false
      },
      'agents.list': { agents: [{ terminalId: 't1', title: 'Claude', agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: 's-chat' }] },
      'statusBar.update': { ok: true }
    }
  })
  const module = { default: (orca: OrcaWorkerApi) => main.activateWith(orca, services), deactivate: main.deactivate }
  const worker = await mountWorker(module, { host, events: EVENTS })
  try {
    // The quick answer skips the stacked PRs: of all the PRs, it reads only the chat's own one.
    const reads: string[] = []
    const readPr = services.readPullRequest
    services.readPullRequest = async (path, branch) => {
      reads.push(branch)
      return readPr(path, branch)
    }
    const quick = await worker.request('chat.worktrees', { workspaceId: 'wt-b', stacked: false })
    assert.deepEqual([quick.chat, quick.stacked, quick.stackChecked], [['wt-b', 'wt-a'], [], false])
    assert.deepEqual(reads, ['task/b'])
    const full = await worker.request('chat.worktrees', { workspaceId: 'wt-b' })
    assert.equal(full.stackChecked, true)
    assert.deepEqual([...new Set(reads)].sort(), ['task/a', 'task/b', 'task/c'])
    services.readPullRequest = readPr

    // A chat outside any worktree: its session names task/a, and task/b is stacked on it.
    const folderChat = await worker.request('chat.worktrees', { workspaceId: 'folder-1' })
    const chats = [{ sessionId: 's-chat', title: 'Claude', agent: 'claude', since: 1, state: 'working' }]
    assert.deepEqual(folderChat, { chat: ['wt-a'], stacked: ['wt-b'], sessions: 1, chats, sessionId: 's-chat', stackChecked: true })
    assert.deepEqual(host.callsOf('agents.list').at(-1), { workspaceId: 'folder-1' })
    assert.deepEqual(searched.sort(), [a, b, c].sort())

    // Two chats in the workspace: the most recently active one leads; the panel can pick either, or both.
    host.respond('agents.list', {
      agents: [
        { terminalId: 't1', title: 'Fix login', agent: 'claude', state: 'done', stateStartedAt: 1, sessionId: 's-chat' },
        { terminalId: 't2', title: 'PR Reviewer', agent: 'claude', state: 'working', stateStartedAt: 9, sessionId: 's-other' }
      ]
    })
    const latest = await worker.request('chat.worktrees', { workspaceId: 'folder-1' })
    assert.deepEqual([latest.sessionId, latest.chat, latest.chats.map((c) => c.title)], ['s-other', ['wt-b', 'wt-c'], ['PR Reviewer', 'Fix login']])
    const picked = await worker.request('chat.worktrees', { workspaceId: 'folder-1', sessionId: 's-chat' })
    assert.deepEqual([picked.sessionId, picked.chat, picked.stacked], ['s-chat', ['wt-a'], ['wt-b']])
    const both = await worker.request('chat.worktrees', { workspaceId: 'folder-1', sessionId: '*' })
    assert.deepEqual([both.sessionId, both.sessions, both.chat], ['*', 2, ['wt-a', 'wt-b', 'wt-c']])
    // Chats marked not to follow are passed over when no chat is picked, unless none is left.
    const skipped = await worker.request('chat.worktrees', { workspaceId: 'folder-1', skip: ['s-other'] })
    assert.equal(skipped.sessionId, 's-chat')
    const allSkipped = await worker.request('chat.worktrees', { workspaceId: 'folder-1', skip: ['s-other', 's-chat'] })
    assert.equal(allSkipped.sessionId, 's-other')
    // A chat picked by hand is used even when marked not to follow.
    const pickedMuted = await worker.request('chat.worktrees', { workspaceId: 'folder-1', sessionId: 's-other', skip: ['s-other'] })
    assert.equal(pickedMuted.sessionId, 's-other')
    // A chat that has since closed falls back to the most recently active one.
    const gone = await worker.request('chat.worktrees', { workspaceId: 'folder-1', sessionId: 's-closed' })
    assert.equal(gone.sessionId, 's-other')

    // A chat whose own worktree has no PR works in the worktrees it names: those come first.
    host.respond('agents.list', { agents: [{ terminalId: 't1', title: 'Fix', agent: 'claude', state: 'working', stateStartedAt: 1, sessionId: 's-chat' }] })
    const inC = await worker.request('chat.worktrees', { workspaceId: 'wt-c' })
    assert.deepEqual([inC.chat, inC.stacked], [['wt-a', 'wt-c'], ['wt-b']])
    // A chat whose own worktree has an open PR keeps it first.
    const inB = await worker.request('chat.worktrees', { workspaceId: 'wt-b' })
    assert.deepEqual([inB.chat, inB.stacked], [['wt-b', 'wt-a'], []])

    // A chat in task/c with no session Orca knows of: just its own worktree, no search.
    host.respond('agents.list', { agents: [] })
    searched.length = 0
    const ownChat = await worker.request('chat.worktrees', { workspaceId: 'wt-c' })
    assert.deepEqual(ownChat, { chat: ['wt-c'], stacked: [], sessions: 0, chats: [], sessionId: null, stackChecked: true })
    assert.deepEqual(searched, [])

    // No chat focused: nothing to show.
    assert.deepEqual(await worker.request('chat.worktrees', { workspaceId: null }), {
      chat: [],
      stacked: [],
      sessions: 0,
      chats: [],
      sessionId: null,
      stackChecked: true
    })
  } finally {
    await worker.deactivate()
    await Promise.all(repos.map((r) => rm(r.root, { recursive: true, force: true })))
  }
})

test('names each chat once, and answers the own worktree when Orca cannot list the chats', async () => {
  const { root, repo } = await makeRepo('task/a')
  const searched: string[] = []
  const services: Services = {
    ...realServices,
    // Never the real Orca profile: these tests set the tab state themselves when they need it.
    activeTab: null,
    async readPullRequest() {
      return null
    },
    async searchSessions(path) {
      searched.push(path)
      return { sessionIds: [], cursor: null }
    }
  }
  const agent = (sessionId: string | null | undefined, title: string | null, agentKind: string | null, since: number) => ({
    terminalId: null,
    title,
    agent: agentKind,
    state: 'done',
    stateStartedAt: since,
    sessionId
  })
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [{ id: 'wt-a', kind: 'worktree', name: 'task/a', path: repo, branch: 'task/a', hostId: 'local' }],
        truncated: false
      },
      'agents.list': (params: { workspaceId: string }) => {
        if (params.workspaceId === 'gone') throw hostError('invalid_params', 'no workspace has it')
        return {
          agents: [
            agent('s1', 'Fix login', 'claude', 5),
            // The same session in a second pane counts once, at its latest change; a pane with no session is skipped.
            agent('s1', 'Fix login', 'claude', 7),
            agent(null, 'Shell', null, 9),
            agent(undefined, 'Old Orca', 'claude', 9),
            // No title: the agent kind names it; neither: a plain name.
            agent('s2', null, 'codex', 8),
            agent('s3', '', null, 1)
          ]
        }
      },
      'statusBar.update': { ok: true }
    }
  })
  const module = { default: (orca: OrcaWorkerApi) => main.activateWith(orca, services), deactivate: main.deactivate }
  const worker = await mountWorker(module, { host, events: EVENTS })
  try {
    // The focus id Orca reports (repo id and path) still finds the worktree.
    const own = await worker.request('chat.worktrees', { workspaceId: `repo-1::${repo}` })
    assert.deepEqual(
      own.chats.map((c) => [c.sessionId, c.title, c.since]),
      [
        ['s2', 'codex', 8],
        ['s1', 'Fix login', 7],
        ['s3', 'Chat', 1]
      ]
    )
    assert.deepEqual([own.chat, own.sessionId, own.sessions], [['wt-a'], 's2', 1])
    assert.deepEqual(searched, [repo])

    // Orca refuses to list a workspace's chats: the panel still gets the chat's own worktree.
    const refused = await worker.request('chat.worktrees', { workspaceId: 'gone' })
    assert.deepEqual(refused, { chat: [], stacked: [], sessions: 0, chats: [], sessionId: null, stackChecked: true })
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('replies, resolves, comments, re-runs and merges through GitHub, re-reading the PR after each', async () => {
  const { root, repo } = await makeRepo('feature')
  const fake = fakeServices(openPr)
  const worker = await mount(repo, fake.services)
  try {
    await worker.request('pr.get', { workspaceId: 'wt-1' })
    await worker.request('pr.reply', { workspaceId: 'wt-1', threadId: 'T1', body: 'done' })
    await worker.request('pr.resolve', { workspaceId: 'wt-1', threadId: 'T1', resolved: true })
    await worker.request('pr.comment', { workspaceId: 'wt-1', body: 'ping' })
    await worker.request('pr.rerunFailed', { workspaceId: 'wt-1' })
    await worker.request('pr.ready', { workspaceId: 'wt-1' })
    await worker.request('pr.merge', { workspaceId: 'wt-1', number: 7 })
    assert.deepEqual(
      fake.calls.filter((c) => c.fn !== 'readPullRequest').map((c) => [c.fn, ...c.args.slice(1)]),
      [
        ['replyToThread', 'T1', 'done'],
        ['setThreadResolved', 'T1', true],
        ['commentOnPullRequest', 7, 'ping'],
        ['rerunFailedChecks'],
        ['markReadyForReview', 7],
        ['mergePullRequest', 7, 'squash']
      ]
    )
    // One read to start, then one after each of the six changes.
    assert.equal(fake.reads(), 7)

    // A merge confirmed for another PR number is refused before GitHub is asked.
    await assert.rejects(worker.request('pr.merge', { workspaceId: 'wt-1', number: 8 }), /now #7, not #8/)
    assert.equal(fake.calls.filter((c) => c.fn === 'mergePullRequest').length, 1)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('tells panels which chat tab is in front, and when it can no longer tell', async () => {
  const { root, repo } = await makeRepo('feature')
  const state = { tab: { tabId: 't-1', worktreeId: `repo-1::${repo}`, sessionId: 's-1', title: 'Front chat', agent: 'claude' }, fail: false, stamp: 1 }
  const services: Services = {
    ...fakeServices(null).services,
    activeTab: {
      stamp: async () => String(state.stamp),
      read: async () => {
        if (state.fail) throw new Error('database is locked')
        return state.tab
      }
    }
  }
  const worker = await mount(repo, services)
  const posted = () => worker.posts.filter((p) => p.event === 'chat.activeTab').map((p) => p.payload)
  const until = async (check: () => boolean) => {
    for (let waited = 0; !check(); waited += 50) {
      if (waited > 5_000) throw new Error('timed out')
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  try {
    assert.deepEqual(await worker.request('chat.activeTab'), { tab: state.tab, available: true })
    await until(() => posted().length === 1)

    state.tab = { ...state.tab, tabId: 't-2', sessionId: 's-2' }
    state.stamp++
    await until(() => posted().length === 2)
    assert.deepEqual(posted()[1], { tab: state.tab, available: true })

    // A failed read keeps the tab but says it is no longer known, so the panel falls back.
    state.fail = true
    state.stamp++
    await until(() => posted().length === 3)
    assert.deepEqual(posted()[2], { tab: state.tab, available: false })
    assert.ok(worker.logs.some((line) => /cannot read Orca's tab state: database is locked/.test(line)))
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('answers that the tab in front is unknown when Orca gave no tab state', async () => {
  const { root, repo } = await makeRepo('feature')
  const worker = await mount(repo, fakeServices(null).services)
  try {
    assert.deepEqual(await worker.request('chat.activeTab'), { tab: null, available: false })
    assert.equal(worker.posts.filter((p) => p.event === 'chat.activeTab').length, 0)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('lists the chat of the tab in front even when Orca reports no agent for it', async () => {
  const { root, repo } = await makeRepo('feature')
  const front = { tabId: 't-1', worktreeId: `repo-1::${repo}`, sessionId: 's-front', title: 'Front chat', agent: 'claude' }
  const services: Services = {
    ...fakeServices(null).services,
    async searchSessions() {
      return { sessionIds: [], cursor: null }
    },
    activeTab: { stamp: async () => 'a', read: async () => front }
  }
  // This host refuses agents.list, as Orca does for a chat whose agent has finished.
  const worker = await mount(repo, services)
  try {
    await worker.request('chat.activeTab')
    const answer = await worker.request('chat.worktrees', { workspaceId: 'wt-1', sessionId: 's-front', stacked: false })
    assert.equal(answer.sessionId, 's-front')
    assert.deepEqual(answer.chats, [{ sessionId: 's-front', title: 'Front chat', agent: 'claude', since: 0 }])
    assert.deepEqual(answer.chat, ['wt-1'])
    // A session that is neither listed nor in front is not made up.
    const other = await worker.request('chat.worktrees', { workspaceId: 'wt-1', sessionId: 's-gone', stacked: false })
    assert.equal(other.sessionId, null)
    assert.deepEqual(other.chats, [])
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})
