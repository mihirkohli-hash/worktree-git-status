// Everything the worker does outside itself: git, GitHub and Orca's CLI. The worker takes these
// as one object, so tests can stand in for GitHub and Orca without a network or an Orca window.
import { type ActiveTabSource, orcaActiveTabSource } from './active-tab'
import * as git from './git'
import type { ChangeKind, CommitGraph, FileDiff, GitStatus, MergeMethod, PullRequestInfo } from './model'
import * as pr from './pr'
import * as sessions from './sessions'

export type Services = {
  readStatus(worktreePath: string): Promise<GitStatus>
  commonGitDir(worktreePath: string): Promise<string>
  readFileDiff(worktreePath: string, file: { path: string; origPath: string | null; kind: ChangeKind }): Promise<FileDiff>
  readGraph(worktreePath: string, base: string | null): Promise<CommitGraph>
  readCommit(worktreePath: string, sha: string): Promise<FileDiff>
  stagePaths(worktreePath: string, paths: readonly string[]): Promise<void>
  unstagePaths(worktreePath: string, paths: readonly string[]): Promise<void>
  discardPath(worktreePath: string, path: string, untracked: boolean): Promise<void>
  commitStaged(worktreePath: string, message: string): Promise<string>
  pushBranch(worktreePath: string, hasUpstream: boolean, remote: string | null): Promise<void>
  readPullRequest(worktreePath: string, branch: string): Promise<PullRequestInfo | null>
  updateBranch(worktreePath: string, number: number): Promise<void>
  setAutoMerge(worktreePath: string, number: number, enable: boolean, method: MergeMethod | null): Promise<void>
  /** One file's diff in the pull request, against its base. */
  readPrFileDiff(worktreePath: string, pr: Pick<PullRequestInfo, 'url' | 'number' | 'headOid'>, path: string): Promise<FileDiff>
  replyToThread(worktreePath: string, threadId: string, body: string): Promise<void>
  setThreadResolved(worktreePath: string, threadId: string, resolved: boolean): Promise<void>
  commentOnPullRequest(worktreePath: string, number: number, body: string): Promise<void>
  rerunFailedChecks(worktreePath: string, pr: Pick<PullRequestInfo, 'checkList'>): Promise<number>
  markReadyForReview(worktreePath: string, number: number): Promise<void>
  mergePullRequest(worktreePath: string, number: number, method: MergeMethod | null): Promise<void>
  /** Opens a file in Orca's side-by-side diff tab and switches to it. */
  openDiffTab(worktreePath: string, path: string, staged: boolean): Promise<void>
  /** One page of the agent sessions that mention a path, from Orca's session search. */
  searchSessions: sessions.SearchSessions
  /** Orca's saved tab state, to tell which chat tab is in front; null when it cannot be found. */
  activeTab: ActiveTabSource | null
}

export const realServices: Services = {
  readStatus: git.readStatus,
  commonGitDir: git.commonGitDir,
  readFileDiff: git.readFileDiff,
  readGraph: git.readGraph,
  readCommit: git.readCommit,
  stagePaths: git.stagePaths,
  unstagePaths: git.unstagePaths,
  discardPath: git.discardPath,
  commitStaged: git.commitStaged,
  pushBranch: git.pushBranch,
  readPullRequest: pr.readPullRequest,
  updateBranch: pr.updateBranch,
  setAutoMerge: pr.setAutoMerge,
  readPrFileDiff: (worktreePath, info, path) => pr.readPrFileDiff(worktreePath, info, path, git.MAX_DIFF_CHARS),
  replyToThread: pr.replyToThread,
  setThreadResolved: pr.setThreadResolved,
  commentOnPullRequest: pr.commentOnPullRequest,
  rerunFailedChecks: pr.rerunFailedChecks,
  markReadyForReview: pr.markReadyForReview,
  mergePullRequest: pr.mergePullRequest,
  searchSessions: sessions.searchSessions,
  // Orca sets this for plugin workers; tests run without it, so they never read a real profile.
  activeTab: orcaActiveTabSource(process.env.ORCA_USER_DATA_PATH),
  async openDiffTab(worktreePath, path, staged) {
    // Plugins have no host method for Orca's diff tab, so this runs Orca's own CLI, which
    // reaches the desktop app on this machine.
    const args = ['file', 'diff', path, '--worktree', `path:${worktreePath}`, '--focus', '--json']
    if (staged) args.push('--staged')
    await git.runOrca(worktreePath, args)
  }
}
