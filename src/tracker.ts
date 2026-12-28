// Tracks git status, agents and pull requests for every local worktree and pushes changes to
// open panels.
import { existsSync, watch, type FSWatcher } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  changeCount,
  findFocused,
  matchWorkspace,
  needsAttention,
  type AgentInfo,
  type FocusContext,
  type GitStatus,
  summarizePullRequest,
  type PrSummary,
  type PullRequestState,
  type Snapshot,
  type WorktreeView
} from './model'
import type { Services } from './services'

/** Quiet time after the last file event before git status runs. */
const DEBOUNCE_MS = 250
/** A steady stream of events (an install, a build) still refreshes this often. */
const MAX_WAIT_MS = 2_000
/** Catches anything the watchers missed: a failed watch, or a host that cannot watch. */
const POLL_MS = 30_000
/** Open panels see pull request reviews and checks change about this often. */
const PR_POLL_MS = 60_000
/** A pull request read this recently is answered from cache. */
const PR_FRESH_MS = 20_000
/** The overview of every worktree's PR accepts older answers, and never starts polling them. */
const OVERVIEW_FRESH_MS = 2 * 60_000
/** Parallel PR reads for the overview, to stay gentle with GitHub. */
const OVERVIEW_CONCURRENCY = 3
/** Pull requests no panel asked for in this long stop being polled, to spare GitHub's rate limit. */
const PR_WATCH_MS = 10 * 60_000
/** Parallel `git status` runs when many worktrees refresh at once. */
const CONCURRENCY = 4
const STATUS_BAR_ID = 'focused'

type Entry = {
  view: WorktreeView
  watcher: FSWatcher | null
  commonDir: string | null
  timer: ReturnType<typeof setTimeout> | null
  firstQueuedAt: number | null
  running: Promise<void> | null
  again: boolean
}

type ListedWorkspace = {
  id: string
  kind: 'worktree' | 'folder'
  name: string
  project?: string | null
  projectId?: string | null
  path: string
  hostId: string | null
  status?: { terminalCount: number }
}

type ListedAgent = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentInfo['state']
  stateStartedAt: number
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function movedHead(before: GitStatus | null, after: GitStatus | null): boolean {
  return (
    before?.branch !== after?.branch ||
    before?.head !== after?.head ||
    before?.ahead !== after?.ahead ||
    before?.behind !== after?.behind
  )
}

// Inside a worktree, .git changes are left to the shared-folder watcher below.
function ignoredWorktreeEvent(filename: string | null): boolean {
  if (!filename) return false
  const path = filename.replace(/\\/g, '/')
  return path === '.git' || path.startsWith('.git/')
}

// In the shared .git folder, objects and logs change on every commit and fetch but never alone
// change status; refs, HEAD and index do. Lock files come and go around each write.
function ignoredCommonEvent(filename: string | null): boolean {
  if (!filename) return false
  const path = filename.replace(/\\/g, '/')
  return /(^|\/)(objects|logs)(\/|$)/.test(path) || path.endsWith('.lock')
}

export class Tracker {
  private readonly entries = new Map<string, Entry>()
  private readonly commonWatchers = new Map<string, { watcher: FSWatcher; ids: Set<string> }>()
  private focus: FocusContext = null
  private poll: ReturnType<typeof setInterval> | null = null
  private prPoll: ReturnType<typeof setInterval> | null = null
  private readonly prs = new Map<string, PullRequestState>()
  private readonly prRunning = new Map<string, Promise<PullRequestState>>()
  /** When a panel last asked for each worktree's pull request. */
  private readonly prWatched = new Map<string, number>()
  private statusBarText: string | null = null
  private disposed = false
  ready: Promise<void> = Promise.resolve()

  constructor(
    private readonly orca: OrcaWorkerApi,
    private readonly services: Services
  ) {}

  start(): void {
    this.ready = this.sync()
    this.poll = setInterval(() => void this.pollAll(), POLL_MS)
    this.prPoll = setInterval(() => void this.pollPullRequests(), PR_POLL_MS)
  }

  snapshot(): Snapshot {
    return { worktrees: [...this.entries.values()].map((e) => e.view) }
  }

  setFocus(focus: FocusContext): void {
    this.focus = focus
    void this.updateStatusBar()
  }

  /** Reconciles tracked worktrees with Orca's list: starts new ones, stops removed ones. */
  async sync(): Promise<void> {
    const { workspaces } = await this.orca.host.call('workspace.list', { includeStatus: true })
    if (this.disposed) return
    // The worker runs on this machine, so it can only read worktrees whose files are here.
    const local = (workspaces as ListedWorkspace[]).filter(
      (w) =>
        w.kind === 'worktree' && (w.hostId === 'local' || w.hostId === null) && existsSync(w.path)
    )
    const seen = new Set(local.map((w) => w.id))
    let membershipChanged = false

    for (const [id, entry] of this.entries) {
      if (!seen.has(id)) {
        this.stop(id, entry)
        membershipChanged = true
      }
    }

    const fresh: Entry[] = []
    for (const workspace of local) {
      const existing = this.entries.get(workspace.id)
      if (existing) {
        existing.view.name = workspace.name
        existing.view.project = workspace.project ?? null
        existing.view.projectId = workspace.projectId ?? null
        continue
      }
      const entry: Entry = {
        view: {
          workspaceId: workspace.id,
          name: workspace.name,
          project: workspace.project ?? null,
          projectId: workspace.projectId ?? null,
          path: workspace.path,
          git: null,
          gitError: null,
          agents: [],
          updatedAt: Date.now()
        },
        watcher: null,
        commonDir: null,
        timer: null,
        firstQueuedAt: null,
        running: null,
        again: false
      }
      this.entries.set(workspace.id, entry)
      fresh.push(entry)
      membershipChanged = true
      // Only ask for agents where Orca already counts terminals; most worktrees have none.
      if ((workspace.status?.terminalCount ?? 1) > 0) void this.refreshAgents(entry)
    }

    if (membershipChanged) this.post('worktrees.changed', { count: this.entries.size })
    await this.updateStatusBar()
    // Not awaited: panels show every card at once, and each fills in as its git status arrives.
    // Waiting here held the first answer until git had run in every worktree.
    void this.eachLimited(fresh, async (entry) => {
      await this.refreshGit(entry, false)
      await this.watchEntry(entry)
    })
  }

  /** Re-reads git status now. With no id, every worktree. */
  async refresh(workspaceId?: string): Promise<void> {
    await this.sync()
    const targets = workspaceId
      ? [this.entries.get(workspaceId)].filter((e): e is Entry => Boolean(e))
      : [...this.entries.values()]
    await this.eachLimited(targets, (entry) => this.refreshGit(entry, true))
  }

  /** An agent changed state: refresh its worktree's agents, and its git status soon after. */
  async onAgentStatus(workspaceIds: (string | null | undefined)[]): Promise<void> {
    const views = [...this.entries.values()].map((e) => e.view)
    const view = workspaceIds.map((id) => matchWorkspace(views, id)).find(Boolean)
    const entry = view ? this.entries.get(view.workspaceId) : undefined
    if (!entry) {
      await this.sync()
      return
    }
    await this.refreshAgents(entry)
    // A finished turn usually means edited files; the watcher may already have caught them.
    this.schedule(entry)
  }

  /** Re-reads one worktree's git status now and posts it, after the panel changed it. */
  async refreshOne(workspaceId: string): Promise<void> {
    const entry = this.entries.get(workspaceId)
    if (entry) await this.refreshGit(entry, true)
  }

  viewOf(workspaceId: string): WorktreeView | null {
    return this.entries.get(workspaceId)?.view ?? null
  }

  dispose(): void {
    this.disposed = true
    if (this.poll) clearInterval(this.poll)
    if (this.prPoll) clearInterval(this.prPoll)
    for (const [id, entry] of this.entries) this.stop(id, entry)
  }

  private async pollAll(): Promise<void> {
    try {
      await this.sync()
      await this.eachLimited([...this.entries.values()], (entry) => this.refreshGit(entry, false))
    } catch (error) {
      this.orca.log(`poll failed: ${errorMessage(error)}`)
    }
  }

  private post(
    ...args: Parameters<OrcaWorkerApi['panels']['post']>
  ): void {
    try {
      this.orca.panels.post(...args)
    } catch (error) {
      this.orca.log(`post failed: ${errorMessage(error)}`)
    }
  }

  private async eachLimited<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
    let next = 0
    const lane = async (): Promise<void> => {
      while (next < items.length && !this.disposed) await run(items[next++])
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, lane))
  }

  private schedule(entry: Entry): void {
    if (this.disposed) return
    const now = Date.now()
    entry.firstQueuedAt ??= now
    if (entry.timer) clearTimeout(entry.timer)
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, entry.firstQueuedAt + MAX_WAIT_MS - now))
    entry.timer = setTimeout(() => {
      entry.timer = null
      entry.firstQueuedAt = null
      void this.refreshGit(entry, false)
    }, wait)
  }

  /** Runs git status and posts when the result changed. Calls during a run coalesce into one rerun. */
  private refreshGit(entry: Entry, force: boolean): Promise<void> {
    if (entry.running) {
      entry.again = true
      return entry.running
    }
    entry.running = (async () => {
      do {
        entry.again = false
        let git = entry.view.git
        let gitError: string | null = null
        try {
          git = await this.services.readStatus(entry.view.path)
        } catch (error) {
          gitError = errorMessage(error)
        }
        if (this.disposed || !this.entries.has(entry.view.workspaceId)) return
        const changed =
          entry.view.git === null || !sameJson(git, entry.view.git) || gitError !== entry.view.gitError
        if (changed || force) {
          const before = entry.view.git
          entry.view.git = git
          entry.view.gitError = gitError
          if (this.prWatched.has(entry.view.workspaceId) && movedHead(before, git)) {
            // A commit, push or branch switch can change the pull request; read it now.
            void this.fetchPullRequest(entry.view.workspaceId)
          }
          if (changed) entry.view.updatedAt = Date.now()
          this.post('worktree.updated', { worktree: entry.view })
          await this.updateStatusBar()
        }
      } while (entry.again)
    })().finally(() => {
      entry.running = null
    })
    return entry.running
  }

  /** The worktree's pull request, from cache when it is fresh. Marks it as watched. */
  async pullRequest(workspaceId: string, force: boolean): Promise<PullRequestState> {
    this.prWatched.set(workspaceId, Date.now())
    const cached = this.prs.get(workspaceId)
    if (!force && cached && Date.now() - cached.fetchedAt < PR_FRESH_MS) return cached
    return this.fetchPullRequest(workspaceId)
  }

  /**
   * The open pull requests of these worktrees, for the overview list. Answers up to two minutes
   * old are reused, and reading a PR here does not add it to the once-a-minute poll.
   */
  async openPullRequests(workspaceIds: readonly string[]): Promise<PrSummary[]> {
    const entries = workspaceIds.map((id) => this.entries.get(id)).filter((e): e is Entry => Boolean(e))
    const found: PrSummary[] = []
    let next = 0
    const lane = async (): Promise<void> => {
      while (next < entries.length && !this.disposed) {
        const entry = entries[next++]
        // Right after the worker starts, git status may not be read yet; without it every
        // worktree would look detached and be left out.
        if (!entry.view.git && !entry.view.gitError) await this.refreshGit(entry, false)
        const view = entry.view
        if (!view.git?.branch) continue
        const cached = this.prs.get(view.workspaceId)
        const state =
          cached && Date.now() - cached.fetchedAt < OVERVIEW_FRESH_MS
            ? cached
            : await this.fetchPullRequest(view.workspaceId).catch(() => null)
        if (state?.pr && state.pr.state === 'OPEN') found.push(summarizePullRequest(view, state.pr))
      }
    }
    await Promise.all(Array.from({ length: Math.min(OVERVIEW_CONCURRENCY, entries.length) }, lane))
    // In the order the worktrees were asked for, so the list does not jump between refreshes.
    return found.sort((a, b) => workspaceIds.indexOf(a.workspaceId) - workspaceIds.indexOf(b.workspaceId))
  }

  private fetchPullRequest(workspaceId: string): Promise<PullRequestState> {
    const running = this.prRunning.get(workspaceId)
    if (running) return running
    const task = (async (): Promise<PullRequestState> => {
      const entry = this.entries.get(workspaceId)
      if (!entry) throw new Error(`unknown worktree ${workspaceId}`)
      // Right after the worker starts, git status may not be read yet; without it every
      // worktree would look detached and get "no pull request".
      if (!entry.view.git && !entry.view.gitError) await this.refreshGit(entry, false)
      const view = entry.view
      const branch = view.git?.branch ?? null
      let next: PullRequestState
      if (!branch) {
        // A detached HEAD has no branch to look a pull request up by.
        next = { pr: null, error: null, fetchedAt: Date.now() }
      } else {
        try {
          next = { pr: await this.services.readPullRequest(view.path, branch), error: null, fetchedAt: Date.now() }
        } catch (error) {
          next = { pr: null, error: errorMessage(error), fetchedAt: Date.now() }
        }
      }
      const before = this.prs.get(workspaceId)
      this.prs.set(workspaceId, next)
      const changed =
        !before || !sameJson([before.pr, before.error], [next.pr, next.error])
      if (changed && !this.disposed) this.post('pr.updated', { workspaceId, ...next })
      return next
    })().finally(() => this.prRunning.delete(workspaceId))
    this.prRunning.set(workspaceId, task)
    return task
  }

  private async pollPullRequests(): Promise<void> {
    const now = Date.now()
    for (const [workspaceId, askedAt] of this.prWatched) {
      if (now - askedAt > PR_WATCH_MS || !this.entries.has(workspaceId)) {
        this.prWatched.delete(workspaceId)
        continue
      }
      await this.fetchPullRequest(workspaceId).catch((error) =>
        this.orca.log(`pull request poll failed: ${errorMessage(error)}`)
      )
    }
  }

  private async refreshAgents(entry: Entry): Promise<void> {
    let agents: AgentInfo[] = []
    try {
      const answer = await this.orca.host.call('agents.list', { workspaceId: entry.view.workspaceId })
      agents = (answer.agents as ListedAgent[]).map((a) => ({
        terminalId: a.terminalId,
        title: a.title,
        agent: a.agent,
        state: a.state,
        since: a.stateStartedAt
      }))
    } catch (error) {
      this.orca.log(`agents.list failed for ${entry.view.name}: ${errorMessage(error)}`)
      return
    }
    if (this.disposed || sameJson(agents, entry.view.agents)) return
    entry.view.agents = agents
    entry.view.updatedAt = Date.now()
    this.post('worktree.updated', { worktree: entry.view })
    await this.updateStatusBar()
  }

  private async watchEntry(entry: Entry): Promise<void> {
    if (this.disposed) return
    entry.watcher = this.openWatcher(entry.view.path, (filename) => {
      if (!ignoredWorktreeEvent(filename)) this.schedule(entry)
    })
    try {
      const dir = await this.services.commonGitDir(entry.view.path)
      entry.commonDir = isAbsolute(dir) ? dir : join(entry.view.path, dir)
    } catch (error) {
      this.orca.log(`no git dir for ${entry.view.name}: ${errorMessage(error)}`)
      return
    }
    if (this.disposed || !this.entries.has(entry.view.workspaceId)) return
    // Worktrees of one repository share a .git folder: watch it once for all of them.
    const shared = this.commonWatchers.get(entry.commonDir)
    if (shared) {
      shared.ids.add(entry.view.workspaceId)
      return
    }
    const ids = new Set([entry.view.workspaceId])
    const watcher = this.openWatcher(entry.commonDir, (filename) => {
      if (ignoredCommonEvent(filename)) return
      for (const id of ids) {
        const target = this.entries.get(id)
        if (target) this.schedule(target)
      }
    })
    if (watcher) this.commonWatchers.set(entry.commonDir, { watcher, ids })
  }

  private openWatcher(path: string, onEvent: (filename: string | null) => void): FSWatcher | null {
    try {
      const watcher = watch(path, { recursive: true, persistent: false }, (_event, filename) =>
        onEvent(filename)
      )
      watcher.on('error', (error) => {
        this.orca.log(`watch stopped for ${path}: ${error.message}`)
        watcher.close()
      })
      return watcher
    } catch (error) {
      this.orca.log(`cannot watch ${path}, polling only: ${errorMessage(error)}`)
      return null
    }
  }

  private stop(id: string, entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer)
    entry.watcher?.close()
    this.entries.delete(id)
    if (!entry.commonDir) return
    const shared = this.commonWatchers.get(entry.commonDir)
    if (!shared) return
    shared.ids.delete(id)
    if (shared.ids.size === 0) {
      shared.watcher.close()
      this.commonWatchers.delete(entry.commonDir)
    }
  }

  /** Shows the focused worktree's branch, change count and agent state in the status bar. */
  private async updateStatusBar(): Promise<void> {
    const views = [...this.entries.values()].map((e) => e.view)
    const focusedId = findFocused(views, this.focus)
    const view = focusedId ? this.entries.get(focusedId)?.view : undefined
    let params: { text: string; tone: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'; tooltip: string }
    if (!view?.git) {
      params = { text: 'Git', tone: 'neutral', tooltip: 'No local worktree focused' }
    } else {
      const count = changeCount(view.git)
      const branch = view.git.branch ?? `detached ${view.git.head ?? ''}`.trim()
      const parts = [branch.length > 40 ? `${branch.slice(0, 39)}…` : branch]
      parts.push(count > 0 ? `±${count}` : '✓')
      if (view.git.ahead) parts.push(`↑${view.git.ahead}`)
      if (view.git.behind) parts.push(`↓${view.git.behind}`)
      const tone = view.git.conflicted.length
        ? 'danger'
        : view.agents.some(needsAttention)
          ? 'warning'
          : count > 0
            ? 'accent'
            : 'success'
      params = {
        text: parts.join(' '),
        tone,
        tooltip: `${view.name}: ${count} changed file${count === 1 ? '' : 's'}. Press to refresh.`
      }
    }
    const key = JSON.stringify(params)
    if (key === this.statusBarText) return
    this.statusBarText = key
    try {
      await this.orca.host.call('statusBar.update', { id: STATUS_BAR_ID, ...params })
    } catch (error) {
      this.orca.log(`status bar update failed: ${errorMessage(error)}`)
    }
  }
}
