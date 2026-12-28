// Which agent sessions (chats) mention a worktree. Orca gives a plugin no link from a chat to the
// worktrees it worked in, so this asks Orca's own session search index. That index covers every
// agent Orca supports, reads only what the person and the agent wrote (not tool output), and
// stays on this machine.
import { homedir } from 'node:os'
import { runOrca } from './git'

/** Hits per search page; Orca allows at most 100. */
const PAGE_SIZE = 100
/** Pages read per worktree, so a path named in thousands of sessions still answers quickly. */
const MAX_PAGES = 5
/** A worktree's sessions read this recently are answered from cache. */
const FRESH_MS = 60_000
/** Parallel searches, to stay gentle with Orca. */
const CONCURRENCY = 4

export type SessionPage = {
  sessionIds: string[]
  cursor: string | null
  /** When each session last named the path, in ms, as far as the hits show; 0 when unknown. */
  lastSeen?: Record<string, number>
}

export type SearchSessions = (path: string, cursor: string | null) => Promise<SessionPage>

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function trimSeparators(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

/**
 * The ways a chat may write a path: as it is, and from the home folder with `~` (agents often
 * write `~/Desktop/app` for `/Users/me/Desktop/app`). `home` is empty when it is not known.
 */
export function pathForms(path: string, home: string): string[] {
  const full = trimSeparators(path)
  const base = trimSeparators(home)
  const forms = [full]
  // Only a path inside the home folder: `/Users/meg` is not inside `/Users/me`.
  if (base && full.length > base.length && full.startsWith(base) && /[\\/]/.test(full[base.length])) {
    forms.push(`~${full.slice(base.length)}`)
  }
  return forms
}

/** Whether the text names this exact form of a path, or a file inside it. */
function mentionsForm(text: string, form: string): boolean {
  if (!form) return false
  // Not part of a longer name on either side; a full stop after the path ends a sentence.
  // A `~` before it makes it a different path: `~/srv/app` is not `/srv/app`.
  return new RegExp(`(?<![\\w./~-])${escapeRegExp(form)}(?![\\w-]|\\.[\\w-])`).test(text)
}

/**
 * Whether the text names this exact path, or a file inside it, in any form `pathForms` lists.
 * The search ranks by relevance, so `/repo/app` can also match a session that only names
 * `/repo/app-fix`; this tells them apart.
 */
export function mentionsPath(text: string, path: string, home = ''): boolean {
  return pathForms(path, home).some((form) => mentionsForm(text, form))
}

type RawHit = { sessionId?: unknown; evidence?: { snippet?: unknown; timestamp?: unknown } }
type RawAnswer = {
  ok?: unknown
  error?: { message?: unknown }
  result?: { hits?: RawHit[]; page?: { cursor?: unknown; hasMore?: unknown } }
}

/** The sessions on one page of `orca search <path> --json` whose evidence names the path. */
export function parseSessionPage(stdout: string, path: string, home = ''): SessionPage {
  let answer: RawAnswer
  try {
    answer = JSON.parse(stdout) as RawAnswer
  } catch {
    throw new Error(`Orca's session search did not answer in JSON: ${stdout.slice(0, 120)}`)
  }
  if (answer.ok === false) {
    const message = typeof answer.error?.message === 'string' ? answer.error.message : 'no reason given'
    throw new Error(`Orca's session search failed: ${message}`)
  }
  const hits = answer.result?.hits ?? []
  const lastSeen: Record<string, number> = {}
  for (const hit of hits) {
    const snippet = typeof hit.evidence?.snippet === 'string' ? hit.evidence.snippet : ''
    if (typeof hit.sessionId !== 'string' || !mentionsPath(snippet, path, home)) continue
    const at = typeof hit.evidence?.timestamp === 'string' ? Date.parse(hit.evidence.timestamp) : NaN
    lastSeen[hit.sessionId] = Math.max(lastSeen[hit.sessionId] ?? 0, Number.isFinite(at) ? at : 0)
  }
  const page = answer.result?.page
  const cursor = page?.hasMore === true && typeof page.cursor === 'string' ? page.cursor : null
  return { sessionIds: Object.keys(lastSeen), cursor, lastSeen }
}

/** One page of the sessions that name this exact text (a path in one form), from Orca's CLI. */
export async function searchSessions(path: string, cursor: string | null): Promise<SessionPage> {
  const args = ['search', path, '--json', '--limit', String(PAGE_SIZE)]
  if (cursor) args.push('--cursor', cursor)
  // The search reads Orca's index, not the folder, so any existing folder works as cwd.
  return parseSessionPage(await runOrca(homedir(), args), path)
}

/** Finds the worktrees a set of sessions mention, with a short cache per worktree. */
export class ChatLinks {
  private readonly cache = new Map<string, { at: number; sessions: Promise<Map<string, number>> }>()

  constructor(
    private readonly search: SearchSessions,
    private readonly now: () => number = Date.now,
    /** The home folder, for paths written with `~`; empty when not known. */
    private readonly home = ''
  ) {}

  /** Every session that mentions the path in any of its forms, across pages, with when it last did. */
  sessionsMentioning(path: string): Promise<Map<string, number>> {
    const cached = this.cache.get(path)
    if (cached && this.now() - cached.at < FRESH_MS) return cached.sessions
    const sessions = (async () => {
      const found = new Map<string, number>()
      for (const form of pathForms(path, this.home)) {
        let cursor: string | null = null
        for (let page = 0; page < MAX_PAGES; page++) {
          const answer: SessionPage = await this.search(form, cursor)
          for (const id of answer.sessionIds) {
            found.set(id, Math.max(found.get(id) ?? 0, answer.lastSeen?.[id] ?? 0))
          }
          cursor = answer.cursor
          if (!cursor) break
        }
      }
      return found
    })()
    this.cache.set(path, { at: this.now(), sessions })
    // A failed search is not cached, so the next ask tries again.
    sessions.catch(() => this.cache.delete(path))
    return sessions
  }

  /**
   * The worktrees any of these sessions mention, the one they named last first. Worktrees with no
   * known time follow, in the order given.
   */
  async worktreesMentionedBy(
    sessionIds: readonly string[],
    worktrees: readonly { workspaceId: string; path: string }[]
  ): Promise<string[]> {
    if (sessionIds.length === 0) return []
    const wanted = new Set(sessionIds)
    const matched = new Map<string, number>()
    const failures: unknown[] = []
    let next = 0
    const lane = async (): Promise<void> => {
      while (next < worktrees.length) {
        const worktree = worktrees[next++]
        try {
          const sessions = await this.sessionsMentioning(worktree.path)
          const times = [...sessions].filter(([id]) => wanted.has(id)).map(([, at]) => at)
          if (times.length > 0) matched.set(worktree.workspaceId, Math.max(...times))
        } catch (error) {
          failures.push(error)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, worktrees.length) }, lane))
    // One busy search should not hide the rest; only a search that never works is an error.
    if (worktrees.length > 0 && failures.length === worktrees.length) throw failures[0]
    const order = worktrees.map((w) => w.workspaceId)
    return order
      .filter((id) => matched.has(id))
      .sort((a, b) => (matched.get(b) ?? 0) - (matched.get(a) ?? 0) || order.indexOf(a) - order.indexOf(b))
  }
}
