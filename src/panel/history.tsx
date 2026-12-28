// The Commits tab: each commit as a dropdown with its diff, and the commit graph.
import { CodeView, Collapsible, read, RelativeTime, Select, Stack, Text, update } from 'orca'
import { commit, loadGraph, showCommit, toggleCommit } from './actions'
import { type CommitGraph, type FileDiff, type GitStatus, type PullRequestInfo, type WorktreeView } from '../model'
import { commitDiffs, graphs, openCommits, openGraphs, shownCommits } from './state'
import { diffView, framed, loadedView } from './widgets'

/** One commit as a dropdown: its subject, and on click its message, file summary and diff. */
export function commitRow(workspaceId: string, commit: { sha: string; subject: string; at: number; author?: string }) {
  const key = `${workspaceId}|${commit.sha}`
  const open = read(openCommits)[key] ?? false
  const diff = read(commitDiffs)[key]
  const by = commit.author ? ` · ${commit.author}` : ''
  return framed(
    `commit:${key}`,
    <Collapsible
      key={`commit:${key}`}
      title={commit.subject || commit.sha}
      description={`${commit.sha}${by}`}
      open={open}
      onChange={(next) => toggleCommit(workspaceId, commit.sha, next)}
    >
      <Stack gap="xs">
        <Text muted size="xs">
          Committed <RelativeTime at={commit.at} />
        </Text>
        {diffView(diff, `Commit ${commit.sha}`, 'This commit is not in your local repository yet; fetch to see it.')}
      </Stack>
    </Collapsible>
  )
}

/** Local commits not yet on the remote, each a dropdown. */
export function commitList(workspaceId: string, git: GitStatus) {
  if (git.commits.length === 0 || !git.commitsBase) return null
  const more = git.commits.length >= 20 ? ', newest 20' : ''
  return (
    <Stack gap="xs">
      <Text size="sm" weight="semibold">{`Commits not on ${git.commitsBase} (${git.commits.length}${more})`}</Text>
      {git.commits.map((c) => commitRow(workspaceId, c))}
    </Stack>
  )
}

/** GitHub's Commits tab: the pull request's commits oldest first (or the local ones without a PR), then the graph. */
export function commitsTab(worktree: WorktreeView, pr: PullRequestInfo | null) {
  const { workspaceId, git } = worktree
  return (
    <Stack gap="md">
      {pr ? (
        <Stack gap="xs">
          <Text size="sm" weight="semibold">{`${pr.commitCount} commit${pr.commitCount === 1 ? '' : 's'} on ${pr.headRefName}`}</Text>
          {pr.prCommits.map((c) => commitRow(workspaceId, c))}
        </Stack>
      ) : git ? (
        commitList(workspaceId, git) ?? <Text muted size="xs">No commits that are not on the remote yet.</Text>
      ) : null}
      {git ? commitGraph(worktree) : null}
    </Stack>
  )
}

/** `git log --graph` of the branch next to its base; pick a commit to see its changes. */
export function commitGraph(worktree: WorktreeView) {
  const { workspaceId } = worktree
  const open = read(openGraphs)[workspaceId] ?? false
  const base = worktree.git?.commitsBase
  const shown = read(shownCommits)[workspaceId]
  return (
    <Collapsible
      key={`graph:${workspaceId}`}
      title="Commit graph"
      description={base ? `This branch and ${base}, newest 60 commits` : 'This branch, newest 60 commits'}
      open={open}
      onChange={(next) => {
        update(openGraphs, (all) => ({ ...all, [workspaceId]: next }))
        if (next) void loadGraph(workspaceId)
      }}
    >
      {loadedView(read(graphs)[workspaceId], 'commit graph', (graph: CommitGraph) => (
        <Stack gap="sm">
          <CodeView code={graph.text} label="Commit graph" maxHeight="md" />
          <Select
            label="Show a commit"
            placeholder="Pick a commit to see its changes"
            value={shown?.sha}
            options={graph.commits.map((c) => ({ value: c.sha, label: `${c.sha} ${c.subject}` }))}
            onChange={(sha) => void showCommit(workspaceId, sha)}
          />
          {shown
            ? loadedView(shown.diff, 'commit', (diff: FileDiff) => (
                <Stack gap="xs">
                  <CodeView code={diff.diff} language="diff" label={`Commit ${shown.sha}`} maxHeight="lg" />
                  {diff.truncated ? <Text muted size="xs">Commit cut short; it is too large to show whole.</Text> : null}
                </Stack>
              ))
            : null}
        </Stack>
      ))}
    </Collapsible>
  )
}
