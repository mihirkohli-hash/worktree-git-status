// The pull request's Conversation and Checks tabs, its merge box, and the actions that change it.
import { Badge, Box, Button, Callout, Collapsible, EmptyState, List, ListItem, type OrcaNode, Progress, read, RelativeTime, Row, Separator, set, shell, Stack, Text, Textarea, update } from 'orca'
import { canMergeNow, canToggleAutoMerge, canUpdateBranch, type CheckOutcome, failedRunIds, isReadyToMerge, type MergeMethod, mergeStatus, type PullRequestInfo, reviewConversations, type ReviewThread, type TimelineItem, timelineOf } from '../model'
import { CHECK_LOOKS, REVIEW_LOOKS, STATUS_MARKS } from './format'
import { act, commentOn, markReady, replyTo, rerunFailed, resolveThread, runPendingAction } from './actions'
import { actionBusy, actionError, commentDrafts, pendingAction, type PrAction, replyDrafts } from './state'
import { authorLine, CARD, codeSection, framed, outlineOf, type People, richText } from './widgets'

export function prStateBadge(pr: PullRequestInfo) {
  if (pr.state === 'MERGED') return <Badge tone="accent">Merged</Badge>
  if (pr.state === 'CLOSED') return <Badge tone="danger">Closed</Badge>
  return pr.isDraft ? <Badge>Draft</Badge> : <Badge tone="success">Open</Badge>
}

/** GitHub's merge box: each merge-status row, the actions, and a link to the pull request. */
export function mergeBox(workspaceId: string, pr: PullRequestInfo, fetchedAt: number) {
  return (
    <Box key={`merge:${workspaceId}`} {...CARD} radius="md" padding="sm">
      <Stack gap="sm">
        <Text weight="semibold">Merge status</Text>
        {pr.state === 'OPEN' ? (
          <Stack gap="xs">
            {mergeStatus(pr).map((row) => (
              <Box
                key={row.title}
                border={outlineOf(row.tone)}
                background="none"
                radius="md"
                padding="xs"
              >
                <Row gap="sm" align="start">
                  <Text tone={row.tone} size="md" weight="semibold">{STATUS_MARKS[row.tone]}</Text>
                  <Stack gap="none">
                    <Text size="sm" weight="semibold">{row.title}</Text>
                    {row.detail ? <Text tone={row.tone} size="xs">{row.detail}</Text> : null}
                  </Stack>
                </Row>
              </Box>
            ))}
          </Stack>
        ) : (
          <Text size="xs">
            {pr.state === 'MERGED' ? 'This pull request was merged.' : 'This pull request was closed.'}
          </Text>
        )}
        {prActions(workspaceId, pr)}
        <Row justify="between">
          <Text size="xs">
            Checked <RelativeTime at={fetchedAt} />
          </Text>
          <Button size="xs" variant="outline" icon="open-external" onPress={act(() => shell.openExternal(pr.url))}>
            Open on GitHub
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}


/**
 * One review of the timeline, as GitHub draws it: a line saying who did what ("ada approved
 * these changes"), then what the review wrote, on a rail under that line: its comment, the
 * conversations it started on the code, and its replies to others, each under the
 * conversation it answers.
 */
function reviewEntry(workspaceId: string, pr: PullRequestInfo, item: Extract<TimelineItem, { kind: 'review' }>) {
  // Keyed by who and when, not by place, so a new review leaves the open ones open.
  const key = `timeline:${workspaceId}:review:${item.author}:${item.at}`
  const looks = REVIEW_LOOKS[item.state] ?? REVIEW_LOOKS.COMMENTED
  const wrote = reviewConversations(pr.threads, item)
  // A review of replies alone reads as replies, not as an empty review.
  const repliesOnly = item.state === 'COMMENTED' && !item.body && wrote.started.length === 0 && wrote.replies.length > 0
  const hasContent = item.body !== '' || wrote.started.length > 0 || wrote.replies.length > 0
  return (
    <Stack key={key} gap="xs">
      <Row gap="xs" align="center">
        <Text tone={looks.tone} size="md" weight="semibold">{looks.mark}</Text>
        {authorLine(item.author, item.at, pr, repliesOnly ? 'replied' : looks.verb)}
      </Row>
      {hasContent ? (
        <Row gap="sm" align="stretch">
          {/* GitHub's timeline rail: a thin line from the review down along what it wrote. */}
          <Box width={0} border="accent" margin="none" shrink={false} />
          <Box grow>
            <Stack gap="xs">
              {item.body ? commentCard(`${key}:body`, item.author, item.at, item.body, pr, 'left a comment') : null}
              {wrote.started.map((i) => framed(`started:${i}`, threadView(workspaceId, pr.threads[i], i, pr)))}
              {wrote.replies.map(({ thread, comment }) =>
                framed(`reply:${thread}:${comment}`, replyInContext(key, pr.threads[thread], comment, pr))
              )}
            </Stack>
          </Box>
        </Row>
      ) : null}
    </Stack>
  )
}

/** Indents `child` under what it belongs to, as GitHub nests replies. */
function nested(key: string, child: OrcaNode) {
  return (
    <Row key={key} gap="xs" align="start">
      <Text muted size="sm">↳</Text>
      <Box grow>{child}</Box>
    </Row>
  )
}

/** A reply shown under a review: where it was left and whom it answers, then the reply. */
function replyInContext(key: string, thread: ReviewThread, index: number, people: People) {
  const reply = thread.comments[index]
  const first = thread.comments[0]
  const where = first ? `${first.author} on ${threadTitle(thread)}` : threadTitle(thread)
  return (
    <Stack gap="xs">
      <Text size="xs">{`In reply to ${where}`}</Text>
      {commentCard(`${key}:reply:${threadTitle(thread)}:${index}`, reply.author, reply.at, reply.body, people, '')}
    </Stack>
  )
}

/**
 * GitHub's Conversation tab, top to bottom: the description, then reviews and comments from the
 * oldest, each review with what it wrote on the code nested under it, and last the merge box and
 * the comment box. Comments show open, as on GitHub; only code and <details> sections start closed.
 */
export function conversationTab(workspaceId: string, pr: PullRequestInfo, fetchedAt: number) {
  const timeline = timelineOf(pr)
  // Conversations no review in the timeline claims, so none is left out.
  const nestedThreads = new Set(
    timeline.flatMap((item) => (item.kind === 'review' ? reviewConversations(pr.threads, item).started : []))
  )
  return (
    <Stack gap="md">
      {commentCard(`description:${workspaceId}`, pr.author, pr.createdAt, pr.body || '_No description provided._', pr)}
      {timeline.map((item) =>
        item.kind === 'review'
          ? reviewEntry(workspaceId, pr, item)
          : commentCard(`timeline:${workspaceId}:comment:${item.author}:${item.at}`, item.author, item.at, item.body, pr)
      )}
      {otherThreads(workspaceId, pr, nestedThreads)}
      {prFailure(workspaceId)}
      {mergeBox(workspaceId, pr, fetchedAt)}
      {pr.state === 'OPEN' ? commentBox(workspaceId, pr) : null}
    </Stack>
  )
}

const CHECK_GROUPS: { outcome: CheckOutcome; title: string; open: boolean }[] = [
  { outcome: 'failed', title: 'Failing', open: true },
  { outcome: 'pending', title: 'Running or queued', open: true },
  { outcome: 'successful', title: 'Passed', open: false },
  { outcome: 'skipped', title: 'Skipped', open: false }
]

/** GitHub's Checks tab: how many passed, then each result group as a dropdown; press a check for its log. */
export function checksTab(workspaceId: string, pr: PullRequestInfo) {
  if (pr.checkList.length === 0) {
    return <EmptyState icon="check" title="No checks" description="Nothing has run on this pull request yet." />
  }
  const c = pr.checks
  const ran = c.successful + c.failed + c.pending
  const rerunnable = failedRunIds(pr.checkList).length
  return (
    <Stack gap="sm">
      {prFailure(workspaceId)}
      {rerunnable > 0 ? (
        <Row justify="between">
          <Text size="xs">{`${rerunnable} GitHub Actions run${rerunnable === 1 ? '' : 's'} failed`}</Text>
          <Button size="xs" variant="outline" icon="refresh" disabled={read(actionBusy)} onPress={() => rerunFailed(workspaceId)}>
            Re-run failed checks
          </Button>
        </Row>
      ) : null}
      {ran > 0 ? (
        <Progress label={`${c.successful} of ${ran} checks passed`} value={Math.round((c.successful / ran) * 100)} />
      ) : null}
      {CHECK_GROUPS.map((group) => {
        const checks = pr.checkList.filter((check) => check.outcome === group.outcome)
        if (checks.length === 0) return null
        const looks = CHECK_LOOKS[group.outcome]
        return framed(
          `checks:${workspaceId}:${group.outcome}`,
          <Collapsible
            key={`checks:${workspaceId}:${group.outcome}`}
            title={`${group.title} (${checks.length})`}
            description={looks.label}
            defaultOpen={group.open}
          >
            <List label={group.title}>
              {checks.map((check, i) => {
                const url = check.url
                return (
                  <ListItem
                    key={`${i}:${check.name}`}
                    title={check.name}
                    icon={looks.icon}
                    disabled={!url}
                    onPress={url ? act(() => shell.openExternal(url)) : undefined}
                  >
                    <Text tone={looks.tone} size="xs">{url ? `${looks.label} · open log` : looks.label}</Text>
                  </ListItem>
                )
              })}
            </List>
          </Collapsible>
        )
      })}
    </Stack>
  )
}

export function threadTitle(thread: ReviewThread): string {
  return thread.line ? `${thread.path}:${thread.line}` : thread.path || 'Pull request'
}

function threadView(workspaceId: string, thread: ReviewThread, index: number, people: People) {
  const count = thread.comments.length + thread.moreComments
  const state = [
    thread.resolved ? 'Resolved' : 'Unresolved',
    thread.outdated ? 'outdated' : '',
    `${count} comment${count === 1 ? '' : 's'}`,
    thread.comments[0] ? `started by ${thread.comments[0].author}` : ''
  ]
    .filter(Boolean)
    .join(' · ')
  const link = thread.comments[0]?.url ?? null
  const threadId = thread.id
  const busy = read(actionBusy)
  const draft = threadId ? (read(replyDrafts)[threadId] ?? '') : ''
  const key = `thread:${workspaceId}:${index}`
  const [first, ...replies] = thread.comments
  return (
    <Collapsible key={key} title={threadTitle(thread)} description={state} defaultOpen={!thread.resolved}>
      <Stack gap="sm">
        {thread.diffHunk ? codeSection(`${key}:code`, thread.diffHunk, 'diff', 'Code', `Code at ${threadTitle(thread)}`) : null}
        {first ? commentCard(`${key}:c:0`, first.author, first.at, first.body, people, '') : null}
        {/* Replies sit indented under the comment that started the conversation, as on GitHub. */}
        {replies.map((comment, i) =>
          nested(`r:${i}`, commentCard(`${key}:c:${i + 1}`, comment.author, comment.at, comment.body, people, ''))
        )}
        {thread.moreComments > 0 ? (
          <Text size="xs">{`${thread.moreComments} more replies on GitHub`}</Text>
        ) : null}
        {threadId ? (
          <Textarea
            label={`Reply to ${threadTitle(thread)}`}
            labelHidden
            placeholder="Reply…"
            rows={2}
            value={draft}
            disabled={busy}
            onChange={(value) => update(replyDrafts, (all) => ({ ...all, [threadId]: value }))}
          />
        ) : null}
        <Row gap="xs" wrap>
          {threadId ? (
            <Button size="xs" variant="solid" disabled={busy || !draft.trim()} onPress={() => replyTo(workspaceId, threadId)}>
              Reply
            </Button>
          ) : null}
          {threadId ? (
            <Button
              size="xs"
              variant="outline"
              icon={thread.resolved ? 'refresh' : 'check'}
              disabled={busy}
              onPress={() => resolveThread(workspaceId, threadId, !thread.resolved)}
            >
              {thread.resolved ? 'Unresolve' : 'Resolve conversation'}
            </Button>
          ) : null}
          {link ? (
            <Button size="xs" variant="ghost" icon="open-external" onPress={act(() => shell.openExternal(link))}>
              View on GitHub
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Collapsible>
  )
}

/**
 * One comment as GitHub draws it: a header ("ada commented 2 hours ago"), a rule, then its text.
 * Inside a conversation on the code the header leaves out the action, as on GitHub.
 */
function commentCard(key: string, author: string, at: number, body: string, people: People, action = 'commented') {
  return (
    <Box key={key} {...CARD} radius="md" padding="none">
      <Stack gap="none">
        <Box paddingX="sm" paddingY="xs">
          {authorLine(author, at, people, action)}
        </Box>
        {body ? <Separator /> : null}
        {body ? <Box padding="sm">{richText(body, `${key}:body`)}</Box> : null}
      </Stack>
    </Box>
  )
}

/** Why GitHub refused the last change made from this worktree's page. */
export function prFailure(workspaceId: string) {
  const failure = read(actionError)
  if (!failure || failure.workspaceId !== workspaceId) return null
  return (
    <Callout tone="danger" title="GitHub refused it">
      <Text size="xs">{failure.message}</Text>
    </Callout>
  )
}

/** GitHub's comment box at the foot of the conversation. */
function commentBox(workspaceId: string, pr: PullRequestInfo) {
  const busy = read(actionBusy)
  const draft = read(commentDrafts)[workspaceId] ?? ''
  return (
    <Box key={`comment:${workspaceId}`} {...CARD} radius="md" padding="sm">
      <Stack gap="xs">
        <Text size="xs" weight="semibold">Add a comment</Text>
        <Textarea
          label="Add a comment"
          labelHidden
          placeholder="Leave a comment on the pull request"
          rows={3}
          value={draft}
          disabled={busy}
          onChange={(value) => update(commentDrafts, (all) => ({ ...all, [workspaceId]: value }))}
        />
        <Row justify="between">
          <Button size="xs" variant="ghost" icon="open-external" onPress={act(() => shell.openExternal(`${pr.url}/files`))}>
            Review on GitHub
          </Button>
          <Button size="xs" variant="solid" disabled={busy || !draft.trim()} onPress={() => commentOn(workspaceId)}>
            {busy ? 'Working…' : 'Comment'}
          </Button>
        </Row>
      </Stack>
    </Box>
  )
}

/**
 * Conversations on the code that no review in the timeline nests, such as those of reviews
 * older than the ones read: unresolved first, each in its own box.
 */
function otherThreads(workspaceId: string, pr: PullRequestInfo, nestedThreads: ReadonlySet<number>) {
  // Keep each thread's index in pr.threads, so its key stays put when another is resolved.
  const rest = pr.threads.map((thread, i) => ({ thread, i })).filter(({ i }) => !nestedThreads.has(i))
  if (rest.length === 0) return null
  const ordered = [...rest.filter(({ thread }) => !thread.resolved), ...rest.filter(({ thread }) => thread.resolved)]
  return (
    <Stack key={`threads:${workspaceId}`} gap="xs">
      <Text size="sm" weight="semibold">{`Conversations on the code (${rest.length})`}</Text>
      {ordered.map(({ thread, i }) => framed(`thread:${workspaceId}:${i}`, threadView(workspaceId, thread, i, pr)))}
    </Stack>
  )
}

const MERGE_METHOD_WORDS: Record<MergeMethod, string> = {
  merge: 'with a merge commit',
  squash: 'squashed into one commit',
  rebase: 'rebased onto the base branch'
}

function confirmText(action: PrAction, pr: PullRequestInfo): { title: string; body: string; button: string } {
  if (action.kind === 'merge') {
    const how = pr.autoMergeMethod ? ` ${MERGE_METHOD_WORDS[pr.autoMergeMethod]}` : ''
    const warning = isReadyToMerge(pr)
      ? ''
      : pr.reviewDecision === 'CHANGES_REQUESTED'
        ? ' A reviewer requested changes that are not addressed.'
        : pr.reviewDecision === 'REVIEW_REQUIRED'
          ? ' No approving review yet.'
          : ' Some checks are not passing.'
    return {
      title: `Merge #${pr.number} into ${pr.baseRefName}?`,
      body: `GitHub merges ${pr.headRefName} into ${pr.baseRefName}${how}. The branch stays.${warning}`,
      button: 'Merge pull request'
    }
  }
  if (action.kind === 'update') {
    const approvals =
      pr.approvals > 0
        ? ` This dismisses the ${pr.approvals} approval${pr.approvals === 1 ? '' : 's'} on this pull request, and reviewers must approve again.`
        : ''
    return {
      title: `Update this branch from ${pr.baseRefName}?`,
      body: `GitHub merges the latest ${pr.baseRefName} into ${pr.headRefName} and pushes the merge commit.${approvals}`,
      button: 'Update branch'
    }
  }
  if (action.kind === 'auto-on') {
    return {
      title: 'Turn on auto-merge?',
      body: `GitHub merges this pull request into ${pr.baseRefName} by itself${
        pr.autoMergeMethod ? `, ${MERGE_METHOD_WORDS[pr.autoMergeMethod]}` : ''
      }, once reviews and required checks pass.`,
      button: 'Enable auto-merge'
    }
  }
  return {
    title: 'Turn off auto-merge?',
    body: 'GitHub stops waiting to merge this pull request. You merge it yourself.',
    button: 'Disable auto-merge'
  }
}

/** "Update branch" and auto-merge, each behind a confirm box: both change the PR on GitHub. */
export function prActions(workspaceId: string, pr: PullRequestInfo) {
  const showUpdate = canUpdateBranch(pr)
  const showAuto = canToggleAutoMerge(pr)
  const showMerge = canMergeNow(pr)
  const showReady = pr.state === 'OPEN' && pr.isDraft
  const pending = read(pendingAction)
  const busy = read(actionBusy)
  const mine = pending && pending.workspaceId === workspaceId && pending.number === pr.number ? pending : null
  if (!showUpdate && !showAuto && !showMerge && !showReady && !mine) return null
  const ask = (kind: PrAction['kind']) => () => {
    set(actionError, null)
    set(pendingAction, { workspaceId, number: pr.number, kind })
  }
  const confirm = mine ? confirmText(mine, pr) : null
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        {showMerge ? (
          <Button size="xs" variant="solid" tone="success" icon="check" disabled={busy} onPress={ask('merge')}>
            Merge pull request
          </Button>
        ) : null}
        {showReady ? (
          <Button size="xs" variant="solid" icon="play" disabled={busy} onPress={() => markReady(workspaceId)}>
            Ready for review
          </Button>
        ) : null}
        {showUpdate ? (
          <Button size="xs" variant="outline" icon="refresh" disabled={busy} onPress={ask('update')}>
            Update branch
          </Button>
        ) : null}
        {showAuto ? (
          <Button
            size="xs"
            variant="outline"
            icon={pr.autoMerge ? 'pause' : 'play'}
            disabled={busy}
            onPress={ask(pr.autoMerge ? 'auto-off' : 'auto-on')}
          >
            {pr.autoMerge ? 'Disable auto-merge' : 'Enable auto-merge'}
          </Button>
        ) : null}
      </Row>
      {mine && confirm ? (
        <Callout tone="warning" title={confirm.title} icon="warning">
          <Stack gap="xs">
            <Text size="xs">{confirm.body}</Text>
            <Row gap="xs">
              <Button size="xs" variant="solid" tone="warning" disabled={busy} onPress={runPendingAction}>
                {busy ? 'Working…' : confirm.button}
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onPress={() => set(pendingAction, null)}>
                Cancel
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}
