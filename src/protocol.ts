// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.
import type { ActiveTab, ChangeKind, ChatWorktrees, CommitGraph, FileDiff, PrSummary, PullRequestState, Snapshot, WorktreeView } from './model'

declare module 'orca' {
  interface PluginRequests {
    /** Every local worktree with its git status and the agents running in it. */
    'status.list': { output: Snapshot }
    /** Re-reads git status now, for one worktree or all of them. */
    'status.refresh': { input: { workspaceId?: string }; output: Snapshot }
    /** Shows the worktree in Orca, as clicking it in the sidebar does. */
    'worktree.open': { input: { workspaceId: string }; output: { ok: true } }
    /** Opens a changed file of the worktree in an editor tab. */
    'file.open': { input: { workspaceId: string; path: string }; output: { ok: true } }
    /** The unified diff of one changed file, from the list it is shown in. */
    'file.diff': {
      input: { workspaceId: string; path: string; origPath: string | null; kind: ChangeKind }
      output: FileDiff
    }
    /** Opens the file in Orca's side-by-side diff tab and switches to it. */
    'file.diffTab': { input: { workspaceId: string; path: string; staged: boolean }; output: { ok: true } }
    /** The GitHub pull request of the worktree's branch, read with `gh`. */
    'pr.get': { input: { workspaceId: string; force?: boolean }; output: PullRequestState }
    /** Merges the base branch into the PR on GitHub, then answers the PR as it is now. */
    'pr.updateBranch': { input: { workspaceId: string; number: number }; output: PullRequestState }
    /** Turns GitHub auto-merge on or off for the PR, then answers the PR as it is now. */
    'pr.autoMerge': {
      input: { workspaceId: string; number: number; enable: boolean }
      output: PullRequestState
    }
    /** Stages files (paths relative to the worktree). */
    'git.stage': { input: { workspaceId: string; paths: string[] }; output: { ok: true } }
    /** Unstages files and keeps their edits. */
    'git.unstage': { input: { workspaceId: string; paths: string[] }; output: { ok: true } }
    /** Throws away one file's uncommitted edits; deletes it when untracked. */
    'git.discard': { input: { workspaceId: string; path: string; untracked: boolean }; output: { ok: true } }
    /** Commits what is staged; answers git's one-line summary. */
    'git.commit': { input: { workspaceId: string; message: string }; output: { summary: string } }
    /** Pushes the branch, publishing it to origin when it has no upstream. Never forces. */
    'git.push': { input: { workspaceId: string }; output: { ok: true } }
    /** `git log --graph` of the branch next to its base. */
    'git.graph': { input: { workspaceId: string }; output: CommitGraph }
    /** One commit's message, file summary and diff. */
    'git.show': { input: { workspaceId: string; sha: string }; output: FileDiff }
    /** One file's diff in the worktree's pull request, against its base branch. */
    'pr.fileDiff': { input: { workspaceId: string; path: string }; output: FileDiff }
    /** The open pull requests of these worktrees, with their state at a glance. */
    'pr.overview': { input: { workspaceIds: string[] }; output: { items: PrSummary[] } }
    /** Replies to an inline review conversation, then answers the PR as it is now. */
    'pr.reply': { input: { workspaceId: string; threadId: string; body: string }; output: PullRequestState }
    /** Resolves or reopens an inline review conversation. */
    'pr.resolve': { input: { workspaceId: string; threadId: string; resolved: boolean }; output: PullRequestState }
    /** Comments on the pull request's conversation. */
    'pr.comment': { input: { workspaceId: string; body: string }; output: PullRequestState }
    /** Re-runs the failed GitHub Actions jobs behind failing checks. */
    'pr.rerunFailed': { input: { workspaceId: string }; output: PullRequestState }
    /** Takes the pull request out of draft. */
    'pr.ready': { input: { workspaceId: string }; output: PullRequestState }
    /** Merges the pull request now. The panel confirms first. */
    'pr.merge': { input: { workspaceId: string; number: number }; output: PullRequestState }
    /**
     * The worktrees a chat of the focused workspace runs in or mentions, and the PRs stacked on or
     * under them. `sessionId` picks the chat, or ALL_CHATS; unset picks the most recently active.
     * `stacked: false` answers quickly without the stacked PRs, which need a GitHub read per worktree.
     * `skip` names chats not to follow; with no chat picked, the most recently active other one is used.
     */
    'chat.worktrees': {
      input: { workspaceId: string | null; sessionId?: string | null; stacked?: boolean; skip?: string[] }
      output: ChatWorktrees
    }
    /**
     * The chat tab in front, from Orca's saved tab state. `available` is false when that state
     * cannot be read, and the panel then follows the chat that starts a turn instead.
     */
    'chat.activeTab': { output: { tab: ActiveTab | null; available: boolean } }
    /** Focuses the terminal an agent runs in. */
    'agent.focus': { input: { terminalId: string }; output: { focused: boolean } }
  }
  interface PluginPanelEvents {
    /** One worktree's git status or agents changed. */
    'worktree.updated': { worktree: WorktreeView }
    /** A watched worktree's pull request changed (reviews, checks, merge state). */
    'pr.updated': { workspaceId: string } & PullRequestState
    /** Another tab came to the front, or the tab state could be read again or no longer. */
    'chat.activeTab': { tab: ActiveTab | null; available: boolean }
    /** Worktrees were added or removed: ask for `status.list` again. */
    'worktrees.changed': { count: number }
  }
}
