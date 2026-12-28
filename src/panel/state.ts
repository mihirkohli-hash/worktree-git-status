// Panel state: the atoms every part of the panel reads and the actions write.
import {
  atom
} from 'orca'
import {
  type ActiveTab,
  type ChatWorktrees,
  type CommitGraph,
  type FileDiff,
  type FocusContext,
  type PrSummary,
  type PullRequestState,
  type WorktreeView
} from '../model'

/** Null until the worker first answers. */
export const worktrees = atom<WorktreeView[] | null>(null)

export const loadError = atom<string | null>(null)

export const focus = atom<FocusContext>(null)

/**
 * The worktree picked in the switcher, by the current chat's worktree (or NO_FOCUS). Unset means
 * the chat's own worktree. Keyed so a reload keeps it.
 */
export const picked = atom<Record<string, string>>('picked', {})

export const NO_FOCUS = '(no worktree)'
/** The project picked in the project filter, by the same key. Unset means the chat's own project. */
export const pickedProject = atom<Record<string, string>>('pickedProject', {})

/** Which worktrees the panel lists: those of the focused chat, or every one. */
export type Scope = 'chat' | 'all'
export const SCOPES: readonly Scope[] = ['chat', 'all']
/** Kept between runs of the panel; a chat's own worktrees are what most people want first. */
export const scope = atom<Scope>('scope', 'chat', { persist: 'plugin' })

export type ChatLinksState = 'loading' | ChatWorktrees | { error: string }
/** The chat picked in a workspace with several, by workspace (`chatKeyOf`); a session id or ALL_CHATS. */
export const pickedChat = atom<Record<string, string>>('pickedChat', {}, { persist: 'plugin' })

/**
 * Workspaces whose chat the person picked by hand, by `chatKeyOf`. Unpinned, the panel follows
 * the chat tab in front (or, when Orca's tab state cannot be read, the chat that starts a turn);
 * pinned, it stays on the pick.
 */
export const chatPinned = atom<Record<string, boolean>>('chatPinned', {}, { persist: 'plugin' })

/**
 * Chats never followed when they start a turn, by session id, such as a review loop that wakes
 * up on its own. Only used when the tab in front cannot be read. Kept between runs.
 */
export const chatMuted = atom<Record<string, true>>('chatMuted', {}, { persist: 'plugin' })

/** The last state seen for each chat session, to tell a new turn from progress in the same one. */
export const chatStates = atom<Record<string, string>>({})

/**
 * The chat tab in front, as the worker last read it from Orca's saved tab state. `available` is
 * false until it is read, and while it cannot be.
 */
export const activeTab = atom<{ tab: ActiveTab | null; available: boolean }>({ tab: null, available: false })

/** Whether the list of chats to follow is open under the "Following" line. */
export const chatPickerOpen = atom(false)

/** The worktrees each chat works in, by the chat's workspace id (`chatKeyOf`). */
export const chatLinks = atom<Record<string, ChatLinksState>>({})

/** Each worktree's pull request, as the worker last read it. */
export const prs = atom<Record<string, PullRequestState | 'loading'>>({})

/** Worktrees whose commit graph is open; keyed so a reload keeps it open. */
export const openGraphs = atom<Record<string, boolean>>('openGraphs', {})

export type Loaded<T> = 'loading' | { error: string } | { value: T }

export const graphs = atom<Record<string, Loaded<CommitGraph>>>({})

/** The commit picked in each worktree's graph, and its `git show`. */
export const shownCommits = atom<Record<string, { sha: string; diff: Loaded<FileDiff> }>>({})

/** Commit message drafts by worktree; keyed so a reload keeps what was typed. */
export const commitDrafts = atom<Record<string, string>>('commitDrafts', {})

/** What git is doing for the panel right now ("Committing…"), so other buttons wait. */
export const gitBusy = atom<string | null>(null)

export const gitError = atom<{ workspaceId: string; message: string } | null>(null)

/** A discard or push the person pressed and has not confirmed yet. */
export type GitConfirm =
  | { kind: 'discard'; workspaceId: string; path: string; untracked: boolean }
  | { kind: 'push'; workspaceId: string }

export const gitConfirm = atom<GitConfirm | null>(null)

/** A GitHub action the person pressed and has not confirmed yet. */
export type PrAction = { workspaceId: string; number: number; kind: 'update' | 'auto-on' | 'auto-off' | 'merge' }

export const pendingAction = atom<PrAction | null>(null)

export const actionBusy = atom(false)

export const actionError = atom<{ workspaceId: string; message: string } | null>(null)

/** Files whose diff is open, by `fileKey`. */
export const openFiles = atom<Record<string, boolean>>('openFiles', {})

export type DiffState = { state: 'loading' } | ({ state: 'ready' } & FileDiff) | { state: 'error'; message: string }

export const diffs = atom<Record<string, DiffState>>({})

/** The tab shown for each worktree; keyed so a reload keeps it. */
export const tabs = atom<Record<string, string>>('tabs', {})
/** Pull request files whose diff is open, by `prFileKey`; keyed so a reload keeps them open. */
export const openPrFiles = atom<Record<string, boolean>>('openPrFiles', {})
export const prFileDiffs = atom<Record<string, DiffState>>({})
/** Commits opened in the Commits tab, by `${workspaceId}|${sha}`; keyed so a reload keeps them open. */
export const openCommits = atom<Record<string, boolean>>('openCommits', {})
export const commitDiffs = atom<Record<string, DiffState>>({})
/** The open pull requests of each project's worktrees, for the overview list, by project key. */
export const overviews = atom<Record<string, 'loading' | { items: PrSummary[] } | { error: string }>>({})
/** The overview's status filter (a PrTag), or unset for all; kept between runs of the panel. */
export const prFilter = atom<string | null>('prFilter', null, { persist: 'plugin' })
/** Reply drafts by review thread id, and comment drafts by worktree; keyed so a reload keeps them. */
export const replyDrafts = atom<Record<string, string>>('replyDrafts', {})
export const commentDrafts = atom<Record<string, string>>('commentDrafts', {})
