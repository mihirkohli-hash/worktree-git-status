// The worktree's page, laid out like a GitHub pull request: a header with the PR's state, then
// tabs for its conversation, commits, checks and files, and a Local tab for what Orca adds.
import { Badge, Box, Button, Callout, Grid, Heading, type OrcaNode, plugin, read, RelativeTime, Row, Skeleton, Stack, Tab, Tabs, Text, update } from 'orca'
import { changeCount, conversationCount, isBotLogin, type PullRequestInfo, type Reviewer, statusChips, type StatusTone, tilesOf, verdictOf, type WorktreeView } from '../model'
import { prs, tabs } from './state'
import { act } from './actions'
import { agentList } from './chats'
import { checksTab, conversationTab, prStateBadge } from './pull-request'
import { commitsTab } from './history'
import { diffStat, OUTLINE, outlineOf } from './widgets'
import { filesChanged } from './files'
import { prFilesTab } from './pr-files'

const REVIEWER_LOOKS: Record<Reviewer['state'], { mark: string; tone: StatusTone; label: string }> = {
  // GitHub marks a reviewer it is still waiting on with a yellow dot; the badge draws the dot.
  REQUESTED: { mark: '', tone: 'warning', label: 'review requested' },
  APPROVED: { mark: '✓', tone: 'success', label: 'approved' },
  CHANGES_REQUESTED: { mark: '✕', tone: 'danger', label: 'requested changes' },
  COMMENTED: { mark: '·', tone: 'neutral', label: 'commented' },
  DISMISSED: { mark: '·', tone: 'neutral', label: 'dismissed' }
}

function pullRequestOf(workspaceId: string): { pr: PullRequestInfo | null; fetchedAt: number } | null {
  const held = read(prs)[workspaceId]
  if (!held || held === 'loading' || held.error) return null
  return { pr: held.pr, fetchedAt: held.fetchedAt }
}

function reviewerTag(reviewer: Reviewer, pr: PullRequestInfo): string {
  if (reviewer.isTeam) return ' (team)'
  if (pr.viewer !== null && reviewer.name === pr.viewer) return ' (you)'
  return isBotLogin(reviewer.name, pr.bots) ? ' (bot)' : ''
}

/** A colored banner with what most decides the PR's next step. */
function verdictBanner(pr: PullRequestInfo) {
  const verdict = verdictOf(pr)
  const icon = verdict.tone === 'success' ? 'check' : verdict.tone === 'danger' ? 'error' : verdict.tone === 'warning' ? 'warning' : 'info'
  return (
    <Callout tone={verdict.tone} title={verdict.title} icon={icon}>
      <Text size="xs">{verdict.detail}</Text>
    </Callout>
  )
}

/** Checks, reviews, conversations and files as small tiles, each bordered in the color of how it stands. */
function statTiles(pr: PullRequestInfo) {
  return (
    <Grid columns={4} gap="xs">
      {tilesOf(pr).map((tile) => (
        <Box
          key={`tile:${tile.label}`}
          border={outlineOf(tile.tone)}
          background="card"
          radius="md"
          padding="xs"
        >
          <Stack gap="none">
            <Text size="xs" weight="medium">{tile.label}</Text>
            <Text tone={tile.tone} size="md" weight="semibold">{tile.value}</Text>
          </Stack>
        </Box>
      ))}
    </Grid>
  )
}

/** The PR's title, state, branches and size, what it waits on, and who reviews it. */
export function prHeader(worktree: WorktreeView) {
  const held = read(prs)[worktree.workspaceId]
  if (!held || held === 'loading') return <Skeleton lines={3} label="Loading pull request" />
  if (held.error) {
    return (
      <Callout tone="warning" title="Could not read the pull request">
        <Text size="xs">{held.error}</Text>
      </Callout>
    )
  }
  const pr = held.pr
  if (!pr) {
    const branch = worktree.git?.branch
    return (
      <Row gap="xs" wrap>
        <Badge>No pull request</Badge>
        <Text muted size="xs">
          {branch ? `${branch} has no pull request on GitHub yet.` : 'HEAD is detached, so there is no branch to look up.'}
        </Text>
      </Row>
    )
  }
  const commits = `${pr.commitCount} commit${pr.commitCount === 1 ? '' : 's'}`
  // Reviews, checks and threads have tiles of their own; the chips add what the tiles leave out.
  const chips = statusChips(pr).filter((chip) => chip.kind === 'branch' || chip.kind === 'merge' || chip.kind === 'state')
  return (
    <Box key={`header:${worktree.workspaceId}`} border={OUTLINE} radius="lg" padding="sm" background="card">
    <Stack gap="xs">
      {verdictBanner(pr)}
      <Heading level={2}>{`${pr.title} #${pr.number}`}</Heading>
      <Row gap="xs" wrap>
        {prStateBadge(pr)}
        <Text muted size="xs">{`${pr.author} wants to merge ${commits} into ${pr.baseRefName} from ${pr.headRefName}`}</Text>
      </Row>
      <Row gap="sm" wrap>
        {diffStat(pr.additions, pr.deletions)}
        <Text muted size="xs">{`${pr.changedFiles} file${pr.changedFiles === 1 ? '' : 's'}`}</Text>
      </Row>
      {statTiles(pr)}
      {chips.length ? (
        <Row gap="xs" wrap>
          {chips.map((chip) => (
            <Badge key={chip.label} tone={chip.tone}>
              {chip.label}
            </Badge>
          ))}
        </Row>
      ) : null}
      {pr.reviewers.length ? (
        <Row gap="xs" wrap>
          <Text muted size="xs">Reviewers</Text>
          {pr.reviewers.map((reviewer) => {
            const looks = REVIEWER_LOOKS[reviewer.state]
            return (
              <Badge key={reviewer.name} tone={looks.tone}>
                {`${looks.mark ? `${looks.mark} ` : ''}${reviewer.name}${reviewerTag(reviewer, pr)}`}
              </Badge>
            )
          })}
        </Row>
      ) : null}
      {pr.labels.length || pr.assignees.length ? (
        <Row gap="xs" wrap>
          {pr.labels.map((label) => (
            <Badge key={`label:${label}`} tone="accent">
              {label}
            </Badge>
          ))}
          {pr.assignees.length ? <Text muted size="xs">{`Assigned to ${pr.assignees.join(', ')}`}</Text> : null}
        </Row>
      ) : null}
    </Stack>
    </Box>
  )
}

/** What Orca adds to the PR view: the chats in this worktree and its uncommitted changes. */
function localTab(worktree: WorktreeView, isChatWorktree: boolean) {
  return (
    <Stack gap="md">
      {agentList(worktree.workspaceId, worktree.agents)}
      {filesChanged(worktree)}
      <Row justify="between">
        <Text muted size="xs">
          Updated <RelativeTime at={worktree.updatedAt} />
        </Text>
        {isChatWorktree ? null : (
          <Button
            size="xs"
            variant="ghost"
            icon="open-external"
            onPress={act(() => plugin.request('worktree.open', { workspaceId: worktree.workspaceId }))}
          >
            Go to worktree
          </Button>
        )}
      </Row>
    </Stack>
  )
}

type TabSpec = { value: string; label: string; draw: () => OrcaNode }

/** GitHub's tabs with their counts, then Local. Without a pull request: Local, then Commits. */
export function worktreeTabs(worktree: WorktreeView, isChatWorktree: boolean) {
  const { workspaceId, git } = worktree
  const loaded = pullRequestOf(workspaceId)
  const pr = loaded?.pr ?? null
  const localCount = changeCount(git)
  const local: TabSpec = {
    value: 'local',
    label: `Local ${localCount}`,
    draw: () => localTab(worktree, isChatWorktree)
  }
  const commits: TabSpec = {
    value: 'commits',
    label: `Commits ${pr ? pr.commitCount : (git?.commits.length ?? 0)}`,
    draw: () => commitsTab(worktree, pr)
  }
  const specs: TabSpec[] =
    pr && loaded
      ? [
          {
            value: 'conversation',
            label: `Conversation ${conversationCount(pr)}`,
            draw: () => conversationTab(workspaceId, pr, loaded.fetchedAt)
          },
          commits,
          { value: 'checks', label: `Checks ${pr.checkList.length}`, draw: () => checksTab(workspaceId, pr) },
          { value: 'files', label: `Files ${pr.changedFiles}`, draw: () => prFilesTab(workspaceId, pr) },
          local
        ]
      : [local, commits]
  const chosen = read(tabs)[workspaceId]
  const value = specs.some((t) => t.value === chosen) ? chosen : specs[0].value
  return (
    <Tabs
      key={`tabs:${workspaceId}`}
      label="Pull request"
      value={value}
      onChange={(next) => update(tabs, (all) => ({ ...all, [workspaceId]: next }))}
    >
      {specs.map((spec) => (
        <Tab key={spec.value} value={spec.value} label={spec.label}>
          {spec.value === value ? spec.draw() : null}
        </Tab>
      ))}
    </Tabs>
  )
}
