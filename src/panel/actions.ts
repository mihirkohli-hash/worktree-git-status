// What the panel asks the worker for, and the state each answer updates.
import {
  plugin,
  read,
  set,
  update
} from 'orca'
import { type ActiveTab, ALL_PROJECTS, type ChangeKind, type ChatWorktrees, type CommitGraph, type FileChange, type FileDiff, findFocused, type FocusContext, orderWorktrees, sameWorkspace, projectKeyOf, type ProjectOption, projectsOf, type PullRequestState, worktreesInProject, type WorktreeView } from '../model'
import { actionBusy, actionError, activeTab, chatLinks, type ChatLinksState, chatMuted, chatPinned, chatStates, pickedChat, commentDrafts, commitDiffs, commitDrafts, diffs, type DiffState, focus, gitBusy, gitConfirm, gitError, graphs, type Loaded, loadError, NO_FOCUS, openCommits, openFiles, openGraphs, openPrFiles, overviews, pendingAction, picked, pickedProject, prFileDiffs, prs, replyDrafts, type Scope, scope, shownCommits, tabs, worktrees } from './state'
import { fileKey, prFileKey, SECTIONS } from './format'

export function report(error: unknown): void {
  set(loadError, error instanceof Error ? error.message : String(error))
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const RETRY_DELAY_MS = 1_000

/** Whether a request failed because the worker restarted or was not running yet, not because it said no. */
export function isWorkerRestart(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code
  return code === 'unavailable' || /worker (disconnected|stopped|exited)/i.test(messageOf(error))
}

/**
 * Runs a read once more when the worker restarted under it. Orca restarts the worker after an
 * update or a crash, and a read in flight then fails although asking again would answer.
 */
export async function retrying<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isWorkerRestart(error)) throw error
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS))
    return run()
  }
}

export async function load(): Promise<void> {
  try {
    const snapshot = await retrying(() => plugin.request('status.list'))
    set(worktrees, snapshot.worktrees)
    set(loadError, null)
  } catch (error) {
    report(error)
  }
}

export async function refreshAll(): Promise<void> {
  try {
    const snapshot = await retrying(() => plugin.request('status.refresh', {}, { timeoutMs: 120_000 }))
    set(worktrees, snapshot.worktrees)
    set(loadError, null)
  } catch (error) {
    report(error)
  }
  await loadChatLinksIfShown()
  const selected = selectedId()
  if (selected) await loadPullRequest(selected, true)
  await loadOverview(false)
}

/** The key chat links are held under: the focused workspace, a worktree or a folder. */
export function chatKeyOf(context: FocusContext): string {
  return context?.workspaceId ?? NO_FOCUS
}

/**
 * The worktrees the panel lists in chat scope, or null to list every one. While the chat's links
 * load, its own worktree stands in. When they cannot be read, every worktree shows instead.
 */
export function chatFilter(chosen: Scope, state: ChatLinksState | undefined, focusedId: string | null): ChatWorktrees | null {
  if (chosen === 'all') return null
  if (state === undefined || state === 'loading') {
    return { chat: focusedId ? [focusedId] : [], stacked: [], sessions: 0, chats: [], sessionId: null }
  }
  return 'error' in state ? null : state
}

/** The latest chat-links load of each workspace, so an older one's late answers are dropped. */
const chatLinkLoads = new Map<string, number>()

/**
 * Asks the worker which worktrees the focused chat works in, in two steps: a quick answer
 * without stacked PRs (they need a GitHub read per worktree), then the full one. Each answer
 * redraws the list and loads what it shows. A newer load (another tab clicked, a refresh) makes
 * the answers of this one stale: a slow full answer must not bring back the last chat.
 */
export async function loadChatLinks(): Promise<void> {
  const context = read(focus)
  const key = chatKeyOf(context)
  const load = (chatLinkLoads.get(key) ?? 0) + 1
  chatLinkLoads.set(key, load)
  const stale = () => chatLinkLoads.get(key) !== load
  if (!read(chatLinks)[key]) update(chatLinks, (all) => ({ ...all, [key]: 'loading' as const }))
  const ask = (stacked: boolean) =>
    retrying(() =>
      plugin.request(
        'chat.worktrees',
        {
          workspaceId: context?.workspaceId ?? null,
          sessionId: read(pickedChat)[key] ?? null,
          stacked,
          skip: Object.keys(read(chatMuted))
        },
        { timeoutMs: 120_000 }
      )
    )
  try {
    const quick = await ask(false)
    if (stale()) return
    seedChatStates(quick)
    update(chatLinks, (all) => {
      const held = all[key]
      // A full answer for the same chat stays, so a refresh does not hide its stacked PRs.
      const keep = held && held !== 'loading' && !('error' in held) && held.stackChecked !== false && held.sessionId === quick.sessionId
      return keep ? all : { ...all, [key]: quick }
    })
  } catch (error) {
    if (stale()) return
    // Every worktree shows instead; load what that list shows.
    update(chatLinks, (all) => ({ ...all, [key]: { error: messageOf(error) } }))
    afterChatLinks()
    return
  }
  afterChatLinks()
  try {
    const full = await ask(true)
    if (stale()) return
    update(chatLinks, (all) => ({ ...all, [key]: full }))
    afterChatLinks()
  } catch {
    // The quick answer stays; only the stacked PRs are missing, and the next load tries again.
  }
}

/** Loads the focused chat's worktrees when the panel lists them; the search is skipped otherwise. */
export async function loadChatLinksIfShown(): Promise<void> {
  if (read(scope) === 'chat') await loadChatLinks()
}

/** Follows another chat of the focused workspace: its worktrees load, and its first one shows. */
function followChatSession(sessionId: string): void {
  const context = read(focus)
  update(pickedChat, (all) => ({ ...all, [chatKeyOf(context)]: sessionId }))
  // The worktree picked for the last chat is not this chat's; show this one's first worktree.
  const focusKey = findFocused(read(worktrees) ?? [], context) ?? NO_FOCUS
  update(picked, (all) => {
    const next = { ...all }
    delete next[focusKey]
    return next
  })
  void loadChatLinks()
}

/** The chat being followed: the one asked for last, even while its answer is on its way. */
function followedChat(key: string): string | null {
  const links = read(chatLinks)[key]
  const shown = links && links !== 'loading' && !('error' in links) ? links.sessionId : null
  return read(pickedChat)[key] ?? shown
}

/** Notes which chat tab is in front, and follows it. */
export function followActiveTab(next: { tab: ActiveTab | null; available: boolean }): void {
  set(activeTab, next)
  followTabInFront()
}

/**
 * Follows the chat of the tab in front when that tab belongs to the focused workspace and no
 * chat is pinned. A terminal, editor or browser tab shows no chat, so the panel stays put.
 * Returns whether it moved, which also starts loading the chat's worktrees.
 */
export function followTabInFront(): boolean {
  const { tab, available } = read(activeTab)
  if (!available || !tab?.sessionId || read(scope) !== 'chat') return false
  const context = read(focus)
  // The tab may still be the last workspace's for a moment after a switch; its own event follows.
  if (!sameWorkspace(read(worktrees) ?? [], context?.workspaceId, [tab.worktreeId])) return false
  const key = chatKeyOf(context)
  if (read(chatPinned)[key] || followedChat(key) === tab.sessionId) return false
  followChatSession(tab.sessionId)
  return true
}

/** Picks a chat by hand; the panel then stays on it until unpinned. */
export function pickChat(sessionId: string): void {
  update(chatPinned, (all) => ({ ...all, [chatKeyOf(read(focus))]: true }))
  followChatSession(sessionId)
}

/** Marks a chat not to be followed automatically, or to be followed again. */
export function setChatMuted(sessionId: string, muted: boolean): void {
  update(chatMuted, (all) => {
    const next = { ...all }
    if (muted) next[sessionId] = true
    else delete next[sessionId]
    return next
  })
  // Marking the chat followed now (and not pinned) moves the panel to another chat at once.
  const key = chatKeyOf(read(focus))
  if (!muted || read(chatPinned)[key]) return
  if (followedChat(key) !== sessionId) return
  update(pickedChat, (all) => {
    const next = { ...all }
    delete next[key]
    return next
  })
  void loadChatLinks()
}

/** Notes each listed chat's state, unless an event already said something newer. */
function seedChatStates(answer: ChatWorktrees): void {
  update(chatStates, (all) => {
    const next = { ...all }
    for (const chat of answer.chats) if (chat.state && next[chat.sessionId] === undefined) next[chat.sessionId] = chat.state
    return next
  })
}

/** Goes back to following the chat tab in front, or whichever chat starts a turn next. */
export function unpinChat(): void {
  const key = chatKeyOf(read(focus))
  update(chatPinned, (all) => {
    const next = { ...all }
    delete next[key]
    return next
  })
  followTabInFront()
}

/**
 * Follows a chat of the focused workspace when it starts a new turn, for when the tab in front
 * cannot be read: a chat starts a turn when the person sends it a message. A chat already
 * working only reports progress, so that does not count. A chat picked by hand stays, and a chat
 * marked not to follow is skipped, so a loop that wakes up on its own does not take the panel
 * away. While the tab in front is known, it decides, and turns in other tabs do not.
 */
export function followWorkingChat(event: {
  workspaceId: string | null
  workspaceListId?: string
  state: string
  sessionId?: string
}): void {
  if (!event.sessionId) return
  const sessionId = event.sessionId
  const before = read(chatStates)[sessionId]
  update(chatStates, (all) => ({ ...all, [sessionId]: event.state }))
  if (read(activeTab).available) return
  if (read(scope) !== 'chat' || event.state !== 'working' || before === 'working') return
  if (read(chatMuted)[sessionId]) return
  const context = read(focus)
  if (!sameWorkspace(read(worktrees) ?? [], context?.workspaceId, [event.workspaceListId, event.workspaceId])) return
  const key = chatKeyOf(context)
  if (read(chatPinned)[key] || followedChat(key) === sessionId) return
  followChatSession(sessionId)
}

/** Switches between the chat's worktrees and every worktree, and loads what now shows. */
export function setScope(next: Scope): void {
  set(scope, next)
  if (next !== 'chat') afterChatLinks()
  else if (!followTabInFront()) void loadChatLinks()
}

/** Loads the pull request on screen and the list, once the chat's worktrees are known. */
export function afterChatLinks(): void {
  loadSelectedPullRequest()
  void loadOverview(true)
}

/** The selection for what the panel holds now. */
export function currentSelection(list: readonly WorktreeView[]): Selection {
  const context = read(focus)
  const focusedId = findFocused(list, context)
  const chat = chatFilter(read(scope), read(chatLinks)[chatKeyOf(context)], focusedId)
  return selectionOf(list, context, read(picked), read(pickedProject), chat)
}

export type Selection = {
  focusedId: string | null
  /** The chat's own project, or null when the chat is not in a worktree. */
  chatProject: string | null
  projects: ProjectOption[]
  /** The project filter's value: a project key or ALL_PROJECTS. */
  project: string
  /** The worktrees the switcher offers: the chat's, or those of `project`. */
  related: WorktreeView[]
  selected: WorktreeView | null
  /** The chat's worktrees and stacked ones in chat scope; null when every worktree is listed. */
  chat: ChatWorktrees | null
  /** What the PR list is held under: the chat's key in chat scope, else the project. */
  listKey: string
}

/**
 * What the panel shows. In chat scope the switcher offers the chat's worktrees, then the stacked
 * ones. Otherwise the project is the one picked, else the chat's own, else all of them. The
 * worktree is the one picked among those, else the chat's own, else the first or busiest.
 */
export function selectionOf(
  list: readonly WorktreeView[],
  focus: FocusContext,
  choices: Record<string, string>,
  projectChoices: Record<string, string>,
  chat: ChatWorktrees | null = null
): Selection {
  const focusedId = findFocused(list, focus)
  const focused = list.find((w) => w.workspaceId === focusedId)
  const chatProject = focused ? projectKeyOf(focused) : null
  const projects = projectsOf(list)
  const key = focusedId ?? NO_FOCUS
  const chosen = projectChoices[key]
  const project =
    chosen && (chosen === ALL_PROJECTS || projects.some((p) => p.key === chosen)) ? chosen : (chatProject ?? ALL_PROJECTS)
  const related = chat ? chatWorktrees(list, chat) : worktreesInProject(list, project)
  const choice = choices[key]
  // In chat scope the worker's order leads: the worktree the chat works in now comes first.
  const selected =
    related.find((w) => w.workspaceId === choice) ??
    (chat ? related[0] : (related.find((w) => w.workspaceId === focusedId) ?? orderWorktrees(related, null)[0])) ??
    null
  const listKey = chat ? `chat:${chatKeyOf(focus)}` : project
  return { focusedId, chatProject, projects, project, related, selected, chat, listKey }
}

/** The chat's worktrees in the order the worker found them, then the stacked ones. */
function chatWorktrees(list: readonly WorktreeView[], chat: ChatWorktrees): WorktreeView[] {
  const byId = new Map(list.map((w) => [w.workspaceId, w]))
  return [...chat.chat, ...chat.stacked].map((id) => byId.get(id)).filter((w): w is WorktreeView => Boolean(w))
}

export function selectedId(): string | null {
  const list = read(worktrees)
  if (!list) return null
  return currentSelection(list).selected?.workspaceId ?? null
}

/** Sets the project filter (null goes back to the chat's own project) and loads what it now shows. */
export function pickProject(focusKey: string, project: string | null): void {
  update(pickedProject, (all) => {
    const next = { ...all }
    if (project) next[focusKey] = project
    else delete next[focusKey]
    return next
  })
  loadSelectedPullRequest()
  loadOverview(false)
}

/**
 * Loads the open pull requests of the project on screen. `auto` is the automatic load for a chat
 * outside any worktree: it then also opens the first PR, unless a worktree is already picked,
 * because the busiest worktree is often a branch with no PR.
 */
export async function loadOverview(auto: boolean): Promise<void> {
  const list = read(worktrees)
  if (!list) return
  const { focusedId, related, chat, listKey } = currentSelection(list)
  // The chat's own list is short and is the point of chat scope, so it always loads.
  if (auto && focusedId && !chat) return
  const ids = chat ? related.map((w) => w.workspaceId) : orderWorktrees(related, focusedId).map((w) => w.workspaceId)
  if (!read(overviews)[listKey]) update(overviews, (all) => ({ ...all, [listKey]: 'loading' as const }))
  try {
    const { items } = await retrying(() => plugin.request('pr.overview', { workspaceIds: ids }, { timeoutMs: 120_000 }))
    update(overviews, (all) => ({ ...all, [listKey]: { items } }))
    if (auto && !focusedId && items.length > 0 && !read(picked)[NO_FOCUS]) openPullRequest(NO_FOCUS, items[0].workspaceId)
  } catch (error) {
    update(overviews, (all) => ({ ...all, [listKey]: { error: messageOf(error) } }))
  }
}

/** Shows a worktree's pull request page on its Conversation tab, from the overview list. */
export function openPullRequest(focusKey: string, workspaceId: string): void {
  update(tabs, (all) => ({ ...all, [workspaceId]: 'conversation' }))
  pick(focusKey, workspaceId)
}

/** Asks the worker for a pull request; without `force` an answer already held is kept. */
export async function loadPullRequest(workspaceId: string, force: boolean): Promise<void> {
  const held = read(prs)[workspaceId]
  if (held && !force) return
  // A refresh keeps showing the last answer instead of flashing a placeholder.
  if (!held) update(prs, (all) => ({ ...all, [workspaceId]: 'loading' as const }))
  let next: PullRequestState
  try {
    next = await retrying(() => plugin.request('pr.get', { workspaceId, force }, { timeoutMs: 60_000 }))
  } catch (error) {
    next = { pr: null, error: messageOf(error), fetchedAt: Date.now() }
  }
  update(prs, (all) => ({ ...all, [workspaceId]: next }))
  if (next.pr) reloadOpenPrFileDiffs(workspaceId)
}

/** Loads one diff into `target` under `key`, keeping the last answer on screen while it reloads. */
async function loadInto(
  target: typeof diffs,
  key: string,
  fetch: () => Promise<{ diff: string; truncated: boolean }>
): Promise<void> {
  const loading: DiffState = { state: 'loading' }
  update(target, (all) => (all[key]?.state === 'ready' ? all : { ...all, [key]: loading }))
  let next: DiffState
  try {
    next = { state: 'ready', ...(await fetch()) }
  } catch (error) {
    next = { state: 'error', message: messageOf(error) }
  }
  update(target, (all) => ({ ...all, [key]: next }))
}

/** One file's diff in the pull request, as GitHub's Files changed tab shows it. */
export function loadPrFileDiff(workspaceId: string, path: string): Promise<void> {
  return loadInto(prFileDiffs, prFileKey(workspaceId, path), () =>
    plugin.request('pr.fileDiff', { workspaceId, path }, { timeoutMs: 60_000 })
  )
}

/** Re-reads the open PR file diffs of a worktree; the worker caches them by head commit. */
export function reloadOpenPrFileDiffs(workspaceId: string): void {
  const prefix = prFileKey(workspaceId, '')
  for (const [key, open] of Object.entries(read(openPrFiles))) {
    if (open && key.startsWith(prefix)) void loadPrFileDiff(workspaceId, key.slice(prefix.length))
  }
}

/** One commit's message, file summary and diff, opened under it in the Commits tab. */
export function loadCommitDiff(workspaceId: string, sha: string): Promise<void> {
  return loadInto(commitDiffs, `${workspaceId}|${sha}`, () => plugin.request('git.show', { workspaceId, sha }))
}

export function toggleCommit(workspaceId: string, sha: string, open: boolean): void {
  update(openCommits, (all) => ({ ...all, [`${workspaceId}|${sha}`]: open }))
  if (open) void loadCommitDiff(workspaceId, sha)
}

/** Runs the confirmed action on GitHub, then shows the pull request as GitHub now reports it. */
export async function runPendingAction(): Promise<void> {
  const action = read(pendingAction)
  if (!action || read(actionBusy)) return
  set(actionBusy, true)
  set(actionError, null)
  try {
    const { workspaceId, number } = action
    const next =
      action.kind === 'update'
        ? await plugin.request('pr.updateBranch', { workspaceId, number }, { timeoutMs: 60_000 })
        : action.kind === 'merge'
          ? await plugin.request('pr.merge', { workspaceId, number }, { timeoutMs: 120_000 })
          : await plugin.request(
              'pr.autoMerge',
              { workspaceId, number, enable: action.kind === 'auto-on' },
              { timeoutMs: 60_000 }
            )
    update(prs, (all) => ({ ...all, [workspaceId]: next }))
    set(pendingAction, null)
  } catch (error) {
    set(actionError, { workspaceId: action.workspaceId, message: messageOf(error) })
  } finally {
    set(actionBusy, false)
  }
}

/**
 * Runs one change on GitHub that needs no confirm box (a reply, a comment, resolving a thread,
 * re-running checks), then shows the pull request as GitHub answers it. Answers whether it worked.
 */
export async function prWrite(workspaceId: string, run: () => Promise<PullRequestState>): Promise<boolean> {
  if (read(actionBusy)) return false
  set(actionBusy, true)
  set(actionError, null)
  try {
    const next = await run()
    update(prs, (all) => ({ ...all, [workspaceId]: next }))
    return true
  } catch (error) {
    set(actionError, { workspaceId, message: messageOf(error) })
    return false
  } finally {
    set(actionBusy, false)
  }
}

export async function replyTo(workspaceId: string, threadId: string): Promise<void> {
  const body = (read(replyDrafts)[threadId] ?? '').trim()
  if (!body) return
  const done = await prWrite(workspaceId, () => plugin.request('pr.reply', { workspaceId, threadId, body }, { timeoutMs: 60_000 }))
  if (done) update(replyDrafts, (all) => ({ ...all, [threadId]: '' }))
}

export function resolveThread(workspaceId: string, threadId: string, resolved: boolean): Promise<boolean> {
  return prWrite(workspaceId, () => plugin.request('pr.resolve', { workspaceId, threadId, resolved }, { timeoutMs: 60_000 }))
}

export async function commentOn(workspaceId: string): Promise<void> {
  const body = (read(commentDrafts)[workspaceId] ?? '').trim()
  if (!body) return
  const done = await prWrite(workspaceId, () => plugin.request('pr.comment', { workspaceId, body }, { timeoutMs: 60_000 }))
  if (done) update(commentDrafts, (all) => ({ ...all, [workspaceId]: '' }))
}

export function rerunFailed(workspaceId: string): Promise<boolean> {
  return prWrite(workspaceId, () => plugin.request('pr.rerunFailed', { workspaceId }, { timeoutMs: 120_000 }))
}

export function markReady(workspaceId: string): Promise<boolean> {
  return prWrite(workspaceId, () => plugin.request('pr.ready', { workspaceId }, { timeoutMs: 60_000 }))
}

export async function loadGraph(workspaceId: string): Promise<void> {
  if (!read(graphs)[workspaceId]) update(graphs, (all) => ({ ...all, [workspaceId]: 'loading' as const }))
  let next: Loaded<CommitGraph>
  try {
    next = { value: await plugin.request('git.graph', { workspaceId }) }
  } catch (error) {
    next = { error: messageOf(error) }
  }
  update(graphs, (all) => ({ ...all, [workspaceId]: next }))
}

export async function showCommit(workspaceId: string, sha: string): Promise<void> {
  update(shownCommits, (all) => ({ ...all, [workspaceId]: { sha, diff: 'loading' as const } }))
  let diff: Loaded<FileDiff>
  try {
    diff = { value: await plugin.request('git.show', { workspaceId, sha }) }
  } catch (error) {
    diff = { error: messageOf(error) }
  }
  // Keep only the answer for the commit still picked.
  update(shownCommits, (all) => (all[workspaceId]?.sha === sha ? { ...all, [workspaceId]: { sha, diff } } : all))
}

/** Opens the graph and shows one commit, from a click in the commit list. */
export function openCommit(workspaceId: string, sha: string): void {
  update(openGraphs, (all) => ({ ...all, [workspaceId]: true }))
  void loadGraph(workspaceId)
  void showCommit(workspaceId, sha)
}

export function loadSelectedPullRequest(): void {
  const id = selectedId()
  if (id) void loadPullRequest(id, false)
}

export function pick(focusKey: string, workspaceId: string | null): void {
  update(picked, (all) => {
    const next = { ...all }
    if (workspaceId) next[focusKey] = workspaceId
    else delete next[focusKey]
    return next
  })
  loadSelectedPullRequest()
}

export async function loadDiff(workspaceId: string, kind: ChangeKind, file: FileChange): Promise<void> {
  const key = fileKey(workspaceId, kind, file.path)
  // Keep showing the last diff while a refresh runs, so the view does not flash.
  const loading: DiffState = { state: 'loading' }
  update(diffs, (all) => (all[key]?.state === 'ready' ? all : { ...all, [key]: loading }))
  let next: DiffState
  try {
    const answer = await plugin.request('file.diff', {
      workspaceId,
      path: file.path,
      origPath: file.origPath,
      kind
    })
    next = { state: 'ready', ...answer }
  } catch (error) {
    next = { state: 'error', message: messageOf(error) }
  }
  update(diffs, (all) => ({ ...all, [key]: next }))
}

/** Re-reads every open diff of a worktree after the worker reports it changed. */
export function reloadOpenDiffs(worktree: WorktreeView): void {
  const open = read(openFiles)
  const git = worktree.git
  if (!git) return
  for (const section of SECTIONS) {
    for (const file of section.files(git)) {
      if (open[fileKey(worktree.workspaceId, section.kind, file.path)]) {
        void loadDiff(worktree.workspaceId, section.kind, file)
      }
    }
  }
}

export function act(run: () => Promise<unknown>): () => Promise<void> {
  return async () => {
    try {
      await run()
    } catch (error) {
      report(error)
    }
  }
}

/** Runs one git change for the panel; the worker re-reads status and posts it before answering. */
export async function gitAction(workspaceId: string, label: string, run: () => Promise<unknown>): Promise<boolean> {
  if (read(gitBusy)) return false
  set(gitBusy, label)
  set(gitError, null)
  try {
    await run()
    return true
  } catch (error) {
    set(gitError, { workspaceId, message: messageOf(error) })
    return false
  } finally {
    set(gitBusy, null)
  }
}

export function stage(workspaceId: string, files: FileChange[]): Promise<boolean> {
  const paths = files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]))
  return gitAction(workspaceId, 'Staging…', () => plugin.request('git.stage', { workspaceId, paths }))
}

export function unstage(workspaceId: string, files: FileChange[]): Promise<boolean> {
  // A staged rename must unstage both paths, or the old path stays deleted in the index.
  const paths = files.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path]))
  return gitAction(workspaceId, 'Unstaging…', () => plugin.request('git.unstage', { workspaceId, paths }))
}

export async function runGitConfirm(): Promise<void> {
  const pending = read(gitConfirm)
  if (!pending) return
  const { workspaceId } = pending
  const done =
    pending.kind === 'discard'
      ? await gitAction(workspaceId, 'Discarding…', () =>
          plugin.request('git.discard', { workspaceId, path: pending.path, untracked: pending.untracked })
        )
      : await gitAction(workspaceId, 'Pushing…', () =>
          plugin.request('git.push', { workspaceId }, { timeoutMs: 120_000 })
        )
  if (done) set(gitConfirm, null)
  // A push changes the PR's commits and checks; read it again.
  if (done && pending.kind === 'push') void loadPullRequest(workspaceId, true)
}

export async function commit(workspaceId: string): Promise<void> {
  const message = (read(commitDrafts)[workspaceId] ?? '').trim()
  if (!message) return
  const done = await gitAction(workspaceId, 'Committing… (commit hooks may take a while)', () =>
    plugin.request('git.commit', { workspaceId, message }, { timeoutMs: 120_000 })
  )
  if (done) update(commitDrafts, (all) => ({ ...all, [workspaceId]: '' }))
}
