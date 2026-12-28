// The plugin's worker: answers the panel, runs the palette command, and hears Orca's events.
// The status bar item keeps this worker running while the plugin is enabled, so the watchers
// stay live when no panel is open.
import { homedir } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { ActiveTabWatcher } from './active-tab'
import { ALL_CHATS, type ChatChoice, matchWorkspace, projectKeyOf, stackOf } from './model'
import { realServices, type Services } from './services'
import { ChatLinks } from './sessions'
import { Tracker } from './tracker'

/** The name a chat goes by when neither Orca nor its agent gave it one. */
const UNTITLED_CHAT = 'Chat'

let tracker: Tracker | null = null
let tabWatcher: ActiveTabWatcher | null = null

export default function activate(orca: OrcaWorkerApi): void {
  activateWith(orca, realServices)
}

/** The worker with its git, GitHub and Orca CLI calls given; tests pass stand-ins. */
export function activateWith(orca: OrcaWorkerApi, services: Services): void {
  tracker?.dispose()
  tabWatcher?.dispose()
  const current = new Tracker(orca, services)
  tracker = current
  const tabs = services.activeTab
    ? new ActiveTabWatcher(services.activeTab, () => postActiveTab(), (message) => orca.log(message))
    : null
  tabWatcher = tabs
  const activeTab = () => ({ tab: tabs?.tab ?? null, available: tabs?.working ?? false })
  const postActiveTab = () => {
    try {
      orca.panels.post('chat.activeTab', activeTab())
    } catch (error) {
      orca.log(`post failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  orca.panels.handle('status.list', async () => {
    await current.ready
    return current.snapshot()
  })

  orca.panels.handle('pr.get', async ({ workspaceId, force }) => {
    await current.ready
    return current.pullRequest(workspaceId, force ?? false)
  })

  // These two change the pull request on GitHub. The panel asks the person to confirm each one
  // first, and Update branch warns when it would dismiss approvals.
  orca.panels.handle('pr.updateBranch', async ({ workspaceId, number }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    await services.updateBranch(view.path, number)
    orca.log(`updated PR #${number} from its base branch`)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.autoMerge', async ({ workspaceId, number, enable }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    const known = await current.pullRequest(workspaceId, false)
    await services.setAutoMerge(view.path, number, enable, known.pr?.autoMergeMethod ?? null)
    orca.log(`turned auto-merge ${enable ? 'on' : 'off'} for PR #${number}`)
    return current.pullRequest(workspaceId, true)
  })

  /** The worktree's path and pull request, for an action that changes it on GitHub. */
  const withPullRequest = async (workspaceId: string) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    const { pr } = await current.pullRequest(workspaceId, false)
    if (!pr) throw new Error('This worktree has no pull request.')
    return { path: view.path, pr }
  }

  // Each change re-reads the PR before answering, so the panel shows GitHub's state, not a guess.
  orca.panels.handle('pr.reply', async ({ workspaceId, threadId, body }) => {
    const { path } = await withPullRequest(workspaceId)
    await services.replyToThread(path, threadId, body)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.resolve', async ({ workspaceId, threadId, resolved }) => {
    const { path } = await withPullRequest(workspaceId)
    await services.setThreadResolved(path, threadId, resolved)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.comment', async ({ workspaceId, body }) => {
    const { path, pr } = await withPullRequest(workspaceId)
    await services.commentOnPullRequest(path, pr.number, body)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.rerunFailed', async ({ workspaceId }) => {
    const { path, pr } = await withPullRequest(workspaceId)
    const runs = await services.rerunFailedChecks(path, pr)
    orca.log(`re-ran the failed jobs of ${runs} run(s) for PR #${pr.number}`)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.ready', async ({ workspaceId }) => {
    const { path, pr } = await withPullRequest(workspaceId)
    await services.markReadyForReview(path, pr.number)
    return current.pullRequest(workspaceId, true)
  })

  // The panel confirms first, and says so when review is not done.
  orca.panels.handle('pr.merge', async ({ workspaceId, number }) => {
    const { path, pr } = await withPullRequest(workspaceId)
    // The number guards against merging a different PR than the one the person confirmed.
    if (pr.number !== number) throw new Error(`This worktree's pull request is now #${pr.number}, not #${number}.`)
    await services.mergePullRequest(path, number, pr.autoMergeMethod)
    orca.log(`merged PR #${number}`)
    return current.pullRequest(workspaceId, true)
  })

  orca.panels.handle('pr.overview', async ({ workspaceIds }) => {
    await current.ready
    return { items: await current.openPullRequests(workspaceIds) }
  })

  orca.panels.handle('pr.fileDiff', async ({ workspaceId, path }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    const { pr } = await current.pullRequest(workspaceId, false)
    if (!pr) throw new Error('This worktree has no pull request.')
    return services.readPrFileDiff(view.path, pr, path)
  })

  orca.panels.handle('status.refresh', async ({ workspaceId }) => {
    await current.ready
    await current.refresh(workspaceId)
    return current.snapshot()
  })

  orca.panels.handle('worktree.open', async ({ workspaceId }) => {
    await orca.host.call('workspace.open', { workspaceId })
    return { ok: true as const }
  })

  orca.panels.handle('file.open', async ({ workspaceId, path }) => {
    // Orca takes the path relative to the worktree root, as git status reports it.
    await orca.host.call('editor.open', { workspaceId, path })
    return { ok: true as const }
  })

  orca.panels.handle('file.diff', async ({ workspaceId, path, origPath, kind }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    return services.readFileDiff(view.path, { path, origPath, kind })
  })

  orca.panels.handle('file.diffTab', async ({ workspaceId, path, staged }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    await services.openDiffTab(view.path, path, staged)
    return { ok: true as const }
  })

  const worktreePath = (workspaceId: string): string => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    return view.path
  }

  // Each change re-reads status before answering, so the panel shows the result right away.
  orca.panels.handle('git.stage', async ({ workspaceId, paths }) => {
    await services.stagePaths(worktreePath(workspaceId), paths)
    await current.refreshOne(workspaceId)
    return { ok: true as const }
  })

  orca.panels.handle('git.unstage', async ({ workspaceId, paths }) => {
    await services.unstagePaths(worktreePath(workspaceId), paths)
    await current.refreshOne(workspaceId)
    return { ok: true as const }
  })

  // The panel confirms first: this deletes uncommitted work.
  orca.panels.handle('git.discard', async ({ workspaceId, path, untracked }) => {
    await services.discardPath(worktreePath(workspaceId), path, untracked)
    await current.refreshOne(workspaceId)
    return { ok: true as const }
  })

  orca.panels.handle('git.commit', async ({ workspaceId, message }) => {
    if (!message.trim()) throw new Error('A commit needs a message')
    const summary = await services.commitStaged(worktreePath(workspaceId), message)
    await current.refreshOne(workspaceId)
    return { summary }
  })

  // The panel confirms first and warns when the push dismisses approvals on the PR.
  orca.panels.handle('git.push', async ({ workspaceId }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    await services.pushBranch(view.path, Boolean(view.git?.upstream), view.git?.remote ?? null)
    await current.refreshOne(workspaceId)
    return { ok: true as const }
  })

  orca.panels.handle('git.graph', async ({ workspaceId }) => {
    const view = current.viewOf(workspaceId)
    if (!view) throw new Error(`unknown worktree ${workspaceId}`)
    return services.readGraph(view.path, view.git?.commitsBase ?? null)
  })

  orca.panels.handle('git.show', async ({ workspaceId, sha }) => services.readCommit(worktreePath(workspaceId), sha))

  const links = new ChatLinks(services.searchSessions, Date.now, homedir())

  /** The chats of a workspace that Orca knows a session of, the most recently active first. */
  const chatsIn = async (workspaceId: string): Promise<ChatChoice[]> => {
    let agents: Awaited<ReturnType<typeof orca.host.call<'agents.list'>>>['agents']
    try {
      ;({ agents } = await orca.host.call('agents.list', { workspaceId }))
    } catch (error) {
      // Orca refuses a workspace it no longer has; the chat then shows its own worktree only.
      orca.log(`agents.list failed for ${workspaceId}: ${error instanceof Error ? error.message : String(error)}`)
      return []
    }
    const chats = new Map<string, ChatChoice>()
    for (const a of agents) {
      if (!a.sessionId) continue
      // One session can show in several panes; its latest change is when it was last used.
      const known = chats.get(a.sessionId)
      if (known && known.since >= a.stateStartedAt) continue
      chats.set(a.sessionId, {
        sessionId: a.sessionId,
        title: a.title || a.agent || UNTITLED_CHAT,
        agent: a.agent,
        since: a.stateStartedAt,
        state: a.state
      })
    }
    return [...chats.values()].sort((a, b) => b.since - a.since)
  }

  orca.panels.handle('chat.worktrees', async ({ workspaceId, sessionId, stacked: withStack, skip }) => {
    await current.ready
    const views = current.snapshot().worktrees
    const own = matchWorkspace(views, workspaceId)?.workspaceId ?? null
    const chats = workspaceId ? await chatsIn(workspaceId) : []
    // The panel names the chat of the tab in front when it can tell. That chat may have no live
    // agent (it finished, or Orca has not reported it yet), so it joins the list as the tab
    // names it, rather than another chat standing in while the person looks at this one.
    const front = tabs?.tab
    if (front?.sessionId && front.sessionId === sessionId && !chats.some((c) => c.sessionId === sessionId)) {
      chats.push({ sessionId, title: front.title ?? front.agent ?? UNTITLED_CHAT, agent: front.agent, since: 0 })
    }
    // With no chat named, the chat whose state changed last stands in, as the one most likely in use.
    const chosen = sessionId === ALL_CHATS ? chats : chats.filter((c) => c.sessionId === sessionId)
    // With no chat picked, a chat the person marked not to follow is passed over while another is left.
    const followable = chats.filter((c) => !(skip ?? []).includes(c.sessionId))
    const used = chosen.length > 0 ? chosen : (followable.length > 0 ? followable : chats).slice(0, 1)
    const sessions = used.map((c) => c.sessionId)
    const mentioned = (await links.worktreesMentionedBy(sessions, views)).filter((id) => id !== own)
    const found = [...(own ? [own] : []), ...mentioned]
    // Stacked PRs live in the same repository, so only those worktrees' PRs are read.
    const projects = new Set(views.filter((v) => found.includes(v.workspaceId)).map(projectKeyOf))
    // The quick answer reads only the chat's own PR, to order the list; stacks need every PR.
    const quick = withStack === false
    const candidates = quick ? views.filter((v) => v.workspaceId === own) : views.filter((v) => projects.has(projectKeyOf(v)))
    const projectOf = new Map(candidates.map((v) => [v.workspaceId, projectKeyOf(v)]))
    const items = await current.openPullRequests(candidates.map((v) => v.workspaceId))
    // A chat in a task worktree (one with a PR) works there. A chat in a main checkout works in
    // the worktrees it names, so those lead, the one named last first.
    const ownHasPr = own !== null && items.some((item) => item.workspaceId === own)
    const chat = own === null ? mentioned : ownHasPr ? [own, ...mentioned] : [...mentioned, own]
    const stacked = quick
      ? []
      : stackOf(
          chat,
          items.map((item) => ({ ...item, project: projectOf.get(item.workspaceId) ?? item.workspaceId }))
        )
    const usedId = sessionId === ALL_CHATS && chats.length > 0 ? ALL_CHATS : (used[0]?.sessionId ?? null)
    return { chat, stacked, sessions: sessions.length, chats, sessionId: usedId, stackChecked: !quick }
  })

  orca.panels.handle('chat.activeTab', async () => {
    await tabs?.start()
    return activeTab()
  })

  orca.panels.handle('agent.focus', async ({ terminalId }) => {
    const { focused } = await orca.host.call('terminal.focus', { terminalId })
    return { focused }
  })

  orca.commands.register('refresh', async () => {
    await current.ready
    await current.refresh()
    return `Refreshed ${current.snapshot().worktrees.length} worktrees`
  })

  orca.events.on('workspace.changed', ({ context }) => current.setFocus(context))
  orca.events.on('workspace.created', () => current.sync())
  orca.events.on('workspace.removed', () => current.sync())
  orca.events.on('agent.status.changed', (event) =>
    // workspaceListId (host API 1.7) is the id workspace.list uses; workspaceId is the older one.
    current.onAgentStatus([event.workspaceListId, event.workspaceId])
  )

  current.start()
  void tabs?.start()
}

export function deactivate(): void {
  tracker?.dispose()
  tracker = null
  tabWatcher?.dispose()
  tabWatcher = null
}
