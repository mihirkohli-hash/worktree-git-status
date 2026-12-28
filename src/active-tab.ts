// Which chat tab is in front. Orca's plugin API does not say, but the desktop app saves its tab
// layout, the active tab included, to the profile's state database within about half a second of
// a click. The worker reads that file without writing it. It is not a public contract, so every
// step here fails soft: when the file or its shape is not what this expects, the panel goes back
// to following the chat that starts a turn.
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ActiveTab } from './model'

/** Reads what the tab state holds now, and a cheap stamp that changes whenever it may have. */
export type ActiveTabSource = {
  stamp(): Promise<string>
  read(): Promise<ActiveTab | null>
}

/** A part of Orca's saved workspace session: its key (a JSON array) and its JSON payload. */
export type SessionPart = { key: string; payload: string }

// The parts of the saved session that name the tab in front, by the first item of their key.
// Orca keys per-worktree parts as ["<name>","<worktree id>"] and single parts as ["<name>"].
const ACTIVE_WORKTREE = 'activeWorktreeId'
const ACTIVE_GROUP = 'activeGroupIdByWorktree'
const GROUPS = 'tabGroups'
const TABS = 'unifiedTabs'
/** The last terminal tab focused anywhere; used when the worktree's group does not name a tab. */
const LAST_TERMINAL_TAB = 'activeTabId'
const PART_NAMES = [ACTIVE_WORKTREE, ACTIVE_GROUP, GROUPS, TABS, LAST_TERMINAL_TAB]
const PARTS_SQL = `select part_key as key, payload from profile_state_document_parts
  where domain = 'workspaceSession' and (${PART_NAMES.map(() => 'part_key like ?').join(' or ')})`
const PARTS_PARAMS = PART_NAMES.map((name) => `["${name}"%`)
/** A structured chat tab: its session is the tab's entity, not a terminal's vault title. */
const AGENT_SESSION = 'agent-session'

/**
 * The tab in front, from the saved session's parts: the active worktree's active tab group names
 * its front tab, and that worktree's tab list describes it. Null when no tab is active or the tab
 * is not listed, which happens for a moment while a tab closes.
 */
export function activeTabOf(parts: readonly SessionPart[]): ActiveTab | null {
  const byName = new Map<string, Map<string | null, unknown>>()
  for (const part of parts) {
    const key = parseJson(part.key)
    if (!Array.isArray(key) || typeof key[0] !== 'string') continue
    const scope = typeof key[1] === 'string' ? key[1] : null
    if (!byName.has(key[0])) byName.set(key[0], new Map())
    byName.get(key[0])!.set(scope, parseJson(part.payload))
  }
  const part = (name: string, scope: string | null = null) => byName.get(name)?.get(scope)
  const worktree = text(part(ACTIVE_WORKTREE))
  const groups = worktree ? part(GROUPS, worktree) : null
  const groupId = worktree ? text(part(ACTIVE_GROUP, worktree)) : null
  const group = Array.isArray(groups)
    ? (groups.find((g) => isRecord(g) && g.id === groupId) ?? (groups.length === 1 ? groups[0] : null))
    : null
  const tabId = text(isRecord(group) ? group.activeTabId : null) ?? text(part(LAST_TERMINAL_TAB))
  if (!tabId) return null
  // The active worktree's list first, then every other one.
  const lists = [...(byName.get(TABS)?.entries() ?? [])].sort(([a], [b]) => Number(b === worktree) - Number(a === worktree))
  for (const [, tabs] of lists) {
    const tab = Array.isArray(tabs) ? tabs.find((t): t is Record<string, unknown> => isRecord(t) && t.id === tabId) : null
    if (tab) return describeTab(tabId, tab)
  }
  return null
}

function describeTab(tabId: string, tab: Record<string, unknown>): ActiveTab {
  const vault = isRecord(tab.aiVaultTitle) ? tab.aiVaultTitle : {}
  const structured = tab.contentType === AGENT_SESSION
  return {
    tabId,
    worktreeId: text(tab.worktreeId),
    sessionId: structured ? text(tab.entityId) : text(vault.sessionId),
    title: text(tab.customLabel) ?? text(vault.title) ?? text(tab.label),
    agent: text(vault.agent) ?? text(tab.agentSessionAgent)
  }
}

/**
 * The active profile's state database under Orca's user data folder, or null when the profile
 * index is missing or names no usable profile.
 */
export async function profileStatePath(userDataPath: string): Promise<string | null> {
  let index: unknown
  try {
    index = JSON.parse(await readFile(join(userDataPath, 'orca-profile-index.json'), 'utf8'))
  } catch {
    return null
  }
  const id = isRecord(index) ? index.activeProfileId : null
  // The id becomes a folder name, so anything that could leave the profiles folder is refused.
  if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || id === '.' || id === '..') return null
  return join(userDataPath, 'profiles', id, 'profile-state.db')
}

/**
 * Opens Orca's state database so that nothing can change it. The file belongs to Orca: the
 * read-only open refuses writes, and `query_only` refuses them again should that open ever not.
 */
export async function openReadOnly(databasePath: string): Promise<DatabaseSync> {
  // Loaded here, not at the top: a runtime without node:sqlite then fails this read, and the
  // panel falls back to turn following, instead of the whole worker failing to start.
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(databasePath, { readOnly: true })
  try {
    db.exec('PRAGMA query_only = ON')
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

/** Reads the session parts from a state database, opened read-only for this one read. */
export async function readSessionParts(databasePath: string): Promise<SessionPart[]> {
  // A fresh handle each time follows Orca when it replaces the file (a migration or a restore).
  const db = await openReadOnly(databasePath)
  try {
    const rows = db.prepare(PARTS_SQL).all(...PARTS_PARAMS)
    return rows.flatMap((row) =>
      isRecord(row) && typeof row.key === 'string' && typeof row.payload === 'string'
        ? [{ key: row.key, payload: row.payload }]
        : []
    )
  } finally {
    db.close()
  }
}

/** The source for this machine's Orca, or null when Orca did not say where its data lives. */
export function orcaActiveTabSource(userDataPath: string | undefined): ActiveTabSource | null {
  if (!userDataPath) return null
  const noProfile = `Orca's profile index under ${userDataPath} names no profile`
  return {
    // The profile index is read each time (a few hundred bytes), so a profile switch is followed.
    async stamp() {
      const file = await profileStatePath(userDataPath)
      if (!file) return 'none'
      // Orca writes the write-ahead log first and folds it into the file later; either can change.
      const parts = await Promise.all([file, `${file}-wal`].map((f) => stat(f).then(
        (s) => `${s.mtimeMs}:${s.size}`,
        () => '-'
      )))
      return [file, ...parts].join('|')
    },
    async read() {
      const file = await profileStatePath(userDataPath)
      if (!file) throw new Error(noProfile)
      return activeTabOf(await readSessionParts(file))
    }
  }
}

export const POLL_MS = 500
/** Read even with an unchanged stamp this often, in case a write kept the same time and size. */
export const RECHECK_MS = 5_000
/** How long to wait after a failed read; the file is locked for a moment during a checkpoint. */
export const RETRY_MS = 2_000

/**
 * Polls a source and reports each change of the active tab, or of whether it can be read. A
 * failed read keeps the last tab and is logged once until a read works again.
 */
export class ActiveTabWatcher {
  private timer: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private lastStamp: string | null = null
  private lastReadAt = 0
  private failing = false
  private current: ActiveTab | null = null
  private known = false
  private first: Promise<void> | null = null

  constructor(
    private readonly source: ActiveTabSource,
    private readonly onChange: () => void,
    private readonly log: (message: string) => void,
    private readonly now: () => number = Date.now
  ) {}

  /** The tab last read, or null before the first read or when none is active. */
  get tab(): ActiveTab | null {
    return this.current
  }

  /** Whether a read has worked since the last failure, so the panel can rely on it. */
  get working(): boolean {
    return this.known && !this.failing
  }

  /** Starts polling; resolves once the first read is done, whether it worked or not. */
  start(): Promise<void> {
    this.first ??= this.tick()
    return this.first
  }

  dispose(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** One poll: reads when the stamp moved or the recheck time passed. Returns the wait until the next. */
  async check(): Promise<number> {
    let delay = POLL_MS
    try {
      const stamp = await this.source.stamp()
      const due = this.now() - this.lastReadAt >= RECHECK_MS
      if (stamp !== this.lastStamp || due || !this.known) {
        const tab = await this.source.read()
        this.lastStamp = stamp
        this.lastReadAt = this.now()
        if (this.failing) this.log('active tab: reading works again')
        const changed = !this.known || this.failing || !sameTab(tab, this.current)
        this.failing = false
        this.known = true
        this.current = tab
        if (changed) this.onChange()
      }
    } catch (error) {
      if (!this.failing) {
        this.log(`active tab: cannot read Orca's tab state: ${error instanceof Error ? error.message : String(error)}`)
        this.failing = true
        if (this.known) this.onChange()
      }
      delay = RETRY_MS
    }
    return delay
  }

  private async tick(): Promise<void> {
    this.timer = null
    this.schedule(await this.check())
  }

  private schedule(delay: number): void {
    if (this.stopped || this.timer) return
    this.timer = setTimeout(() => void this.tick(), delay)
  }
}

function sameTab(a: ActiveTab | null, b: ActiveTab | null): boolean {
  if (a === null || b === null) return a === b
  return a.tabId === b.tabId && a.worktreeId === b.worktreeId && a.sessionId === b.sessionId && a.title === b.title
}

function parseJson(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

/** A non-empty string, else null. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
