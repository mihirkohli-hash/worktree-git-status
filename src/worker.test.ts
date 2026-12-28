// Runs src/worker.ts's activate(orca) over a mock host, against a real git repository on disk.
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { runGit } from './git'
import type { WorktreeView } from './model'
import * as main from './worker'

const EVENTS = ['workspace.changed', 'workspace.created', 'workspace.removed', 'agent.status.changed']
const COMMIT = ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m']

/** Waits for a file-system watcher to fire; fails after `ms`. */
async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for the worker')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

async function makeRepo(): Promise<{ root: string; repo: string }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wgs-worker-')))
  const repo = join(root, 'repo')
  await runGit(root, ['init', '-q', '-b', 'main', repo])
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await runGit(repo, ['add', 'a.txt'])
  await runGit(repo, [...COMMIT, 'init'])
  return { root, repo }
}

function updatesFor(posts: readonly { event: string; payload?: unknown }[]): WorktreeView[] {
  return posts
    .filter((p) => p.event === 'worktree.updated')
    .map((p) => (p.payload as { worktree: WorktreeView }).worktree)
}

test('tracks local worktrees, follows file edits and agents, and drives the status bar', async () => {
  const { root, repo } = await makeRepo()
  await writeFile(join(repo, 'notes.md'), 'draft\n')
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          {
            id: 'wt-1',
            kind: 'worktree',
            name: 'login-fix',
            project: 'web',
            path: repo,
            branch: 'refs/heads/main',
            hostId: 'local',
            status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: null }
          },
          // A worktree on an SSH host: its files are not on this machine, so it is skipped.
          {
            id: 'wt-remote',
            kind: 'worktree',
            name: 'remote',
            path: '/srv/remote',
            branch: 'main',
            hostId: 'ssh:box'
          },
          { id: 'folder-1', kind: 'folder', name: 'notes', path: root, branch: null, hostId: 'local' }
        ],
        truncated: false
      },
      'agents.list': {
        agents: [
          { terminalId: 't1', title: 'Claude', agent: 'claude', state: 'working', stateStartedAt: 1000 }
        ]
      },
      'statusBar.update': { ok: true },
      'editor.open': { opened: true }
    }
  })
  const worker = await mountWorker(main, { host, events: EVENTS })
  try {
    // The first answer lists the worktree at once; its git status follows as a post.
    const { worktrees } = await worker.request('status.list')
    assert.deepEqual(
      worktrees.map((w) => w.workspaceId),
      ['wt-1']
    )
    await until(() => updatesFor(worker.posts).some((w) => w.git !== null))
    const view = updatesFor(worker.posts).find((w) => w.git !== null)!
    assert.equal(view.git?.branch, 'main')
    assert.deepEqual(view.git?.untracked, [
      { path: 'notes.md', origPath: null, code: '?', added: 1, deleted: 0 }
    ])
    await until(() => updatesFor(worker.posts).some((w) => w.agents.length === 1))

    // Focus the worktree: the status bar shows its branch and one changed file.
    await worker.emit('workspace.changed', {
      context: { workspaceId: `repo-1::${repo}`, branch: 'main', displayName: 'login-fix', terminals: [] }
    })
    await until(() =>
      host.callsOf('statusBar.update').some((p) => (p as { text: string }).text === 'main ±1')
    )

    // An edit on disk reaches open panels without anyone asking.
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await until(() =>
      updatesFor(worker.posts).some((w) => w.git?.unstaged.some((f) => f.path === 'a.txt'))
    )
    await until(() =>
      host.callsOf('statusBar.update').some((p) => (p as { text: string }).text === 'main ±2')
    )

    // The agent finished: its worktree's agents are read again and posted.
    host.respond('agents.list', {
      agents: [
        { terminalId: 't1', title: 'Claude', agent: 'claude', state: 'done', stateStartedAt: 2000 }
      ]
    })
    await worker.emit('agent.status.changed', {
      workspaceId: `repo-1::${repo}`,
      paneKey: 'p1',
      terminalId: 't1',
      state: 'done',
      receivedAt: 2000
    })
    await until(() => updatesFor(worker.posts).some((w) => w.agents[0]?.state === 'done'))

    const { diff } = await worker.request('file.diff', {
      workspaceId: 'wt-1',
      path: 'a.txt',
      origPath: null,
      kind: 'unstaged'
    })
    assert.ok(diff.includes('-one\n+two\n'), diff)

    await worker.request('file.open', { workspaceId: 'wt-1', path: 'a.txt' })
    assert.deepEqual(host.callsOf('editor.open').at(-1), { workspaceId: 'wt-1', path: 'a.txt' })
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('reports a worktree whose git status fails instead of dropping it', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wgs-nogit-')))
  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'wt-x', kind: 'worktree', name: 'broken', path: root, branch: 'main', hostId: 'local' }
        ],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host, events: EVENTS })
  try {
    const { worktrees } = await worker.request('status.list')
    assert.equal(worktrees.length, 1)
    await until(() => updatesFor(worker.posts).some((w) => w.gitError !== null))
    const [view] = updatesFor(worker.posts)
    assert.equal(view.git, null)
    assert.match(view.gitError ?? '', /not a git repository/i)
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('stages, unstages, discards, commits, pushes and draws history in a real repository', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'wgs-actions-')))
  const origin = join(root, 'origin.git')
  const repo = join(root, 'repo')
  await runGit(root, ['init', '-q', '--bare', '-b', 'main', origin])
  await runGit(root, ['clone', '-q', origin, repo])
  // The worker commits without identity flags, as a person's terminal would.
  await runGit(repo, ['config', 'user.name', 'Test'])
  await runGit(repo, ['config', 'user.email', 'test@example.com'])
  await writeFile(join(repo, 'a.txt'), 'one\n')
  await runGit(repo, ['add', 'a.txt'])
  await runGit(repo, ['commit', '-q', '-m', 'init'])
  await runGit(repo, ['push', '-q', '-u', 'origin', 'main'])

  const host = mockHost({
    results: {
      'workspace.list': {
        workspaces: [{ id: 'wt-1', kind: 'worktree', name: 'repo', path: repo, branch: 'main', hostId: 'local' }],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  })
  const worker = await mountWorker(main, { host, events: EVENTS })
  const workspaceId = 'wt-1'
  const status = async () => (await worker.request('status.list')).worktrees[0].git!
  try {
    await writeFile(join(repo, 'a.txt'), 'two\n')
    await writeFile(join(repo, 'new.txt'), 'x\n')
    await worker.request('status.refresh', { workspaceId })

    await worker.request('git.stage', { workspaceId, paths: ['a.txt'] })
    assert.deepEqual((await status()).staged.map((f) => f.path), ['a.txt'])
    await worker.request('git.unstage', { workspaceId, paths: ['a.txt'] })
    assert.deepEqual((await status()).staged, [])
    assert.deepEqual((await status()).unstaged.map((f) => f.path), ['a.txt'])

    await worker.request('git.discard', { workspaceId, path: 'new.txt', untracked: true })
    assert.deepEqual((await status()).untracked, [])
    await worker.request('git.discard', { workspaceId, path: 'a.txt', untracked: false })
    assert.deepEqual((await status()).unstaged, [])
    assert.equal(await readFile(join(repo, 'a.txt'), 'utf8'), 'one\n')

    await writeFile(join(repo, 'b.txt'), 'b\n')
    await worker.request('git.stage', { workspaceId, paths: ['b.txt'] })
    const { summary } = await worker.request('git.commit', { workspaceId, message: 'add b' })
    assert.ok(summary.includes('add b'), summary)
    assert.equal((await status()).ahead, 1)

    await worker.request('git.push', { workspaceId })
    assert.equal((await status()).ahead, 0)
    assert.equal(await runGit(origin, ['log', '-1', '--format=%s', 'main']), 'add b\n')

    const graph = await worker.request('git.graph', { workspaceId })
    assert.deepEqual(graph.commits.map((c) => c.subject), ['add b', 'init'])
    assert.ok(graph.text.startsWith('* '), graph.text)
    const shown = await worker.request('git.show', { workspaceId, sha: graph.commits[0].sha })
    assert.ok(shown.diff.includes('+b'), shown.diff)

    // An empty message is refused before git runs.
    await assert.rejects(worker.request('git.commit', { workspaceId, message: '  ' }))
  } finally {
    await worker.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})
