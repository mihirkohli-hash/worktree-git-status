// "Files changed": each file with its diff, stage and discard, then commit and push.
import { Button, Callout, CodeView, Collapsible, Heading, plugin, read, Row, set, Skeleton, Stack, Text, Textarea, update } from 'orca'
import { changeCount, type ChangeKind, type FileChange, type GitStatus, lineTotals, type WorktreeView } from '../model'
import { countsText, FILE_CODES, fileKey, SECTIONS, splitPath } from './format'
import { act, commit, loadDiff, runGitConfirm, stage, unstage } from './actions'
import { commitDrafts, diffs, gitBusy, gitConfirm, gitError, openFiles, prs } from './state'
import { diffStat, framed } from './widgets'

export function fileRow(workspaceId: string, kind: ChangeKind, file: FileChange, open: boolean) {
  const { name, dir } = splitPath(file.path)
  const key = fileKey(workspaceId, kind, file.path)
  const isFolder = file.path.endsWith('/')
  const kindLabel = FILE_CODES[file.code] ?? file.code
  const from = file.origPath ? ` from ${file.origPath}` : ''
  const description = [countsText(file.added, file.deleted), `${kindLabel}${from}`, dir]
    .filter(Boolean)
    .join(' · ')
  const diff = read(diffs)[key]
  return framed(
    `file:${key}`,
    <Collapsible
      key={`file:${key}`}
      title={name}
      description={description}
      open={open}
      onChange={(next) => {
        update(openFiles, (all) => ({ ...all, [key]: next }))
        if (next && !isFolder) void loadDiff(workspaceId, kind, file)
      }}
    >
      <Stack gap="xs">
        {file.added !== null || file.deleted !== null
          ? diffStat(file.added ?? 0, file.deleted ?? 0)
          : null}
        {isFolder ? <Text muted size="xs">A new folder that git does not track yet.</Text> : null}
        {!isFolder && (!diff || diff.state === 'loading') ? <Skeleton lines={3} label="Loading diff" /> : null}
        {diff?.state === 'error' ? (
          <Callout tone="warning" title="Could not read the diff">
            <Text size="xs">{diff.message}</Text>
          </Callout>
        ) : null}
        {diff?.state === 'ready' && diff.diff === '' ? (
          <Text muted size="xs">No text changes (binary file or mode change).</Text>
        ) : null}
        {diff?.state === 'ready' && diff.diff !== '' ? (
          <CodeView code={diff.diff} language="diff" label={`Diff of ${file.path}`} maxHeight="lg" />
        ) : null}
        {diff?.state === 'ready' && diff.truncated ? (
          <Text muted size="xs">Diff cut short. Open it side by side to see all of it.</Text>
        ) : null}
        {fileActions(workspaceId, kind, file)}
        <Row gap="xs">
          {kind !== 'untracked' ? (
            <Button
              size="xs"
              variant="outline"
              icon="layers"
              onPress={act(() =>
                plugin.request('file.diffTab', {
                  workspaceId,
                  path: file.path,
                  staged: kind === 'staged'
                })
              )}
            >
              Side by side
            </Button>
          ) : null}
          {file.code !== 'D' ? (
            <Button
              size="xs"
              variant="ghost"
              icon="file"
              onPress={act(() => plugin.request('file.open', { workspaceId, path: file.path }))}
            >
              Open file
            </Button>
          ) : null}
        </Row>
      </Stack>
    </Collapsible>
  )
}

/** Stage, unstage or mark resolved, and discard behind a confirm box. */
export function fileActions(workspaceId: string, kind: ChangeKind, file: FileChange) {
  const busy = read(gitBusy) !== null
  const pending = read(gitConfirm)
  const asking =
    pending?.kind === 'discard' && pending.workspaceId === workspaceId && pending.path === file.path
  const canDiscard = kind === 'unstaged' || kind === 'untracked'
  return (
    <Stack gap="xs">
      <Row gap="xs" wrap>
        {kind === 'staged' ? (
          <Button size="xs" variant="outline" icon="remove" disabled={busy} onPress={() => unstage(workspaceId, [file])}>
            Unstage
          </Button>
        ) : (
          <Button size="xs" variant="outline" icon="add" disabled={busy} onPress={() => stage(workspaceId, [file])}>
            {kind === 'conflicted' ? 'Mark resolved' : 'Stage'}
          </Button>
        )}
        {canDiscard ? (
          <Button
            size="xs"
            variant="ghost"
            tone="danger"
            icon="delete"
            disabled={busy}
            onPress={() =>
              set(gitConfirm, { kind: 'discard', workspaceId, path: file.path, untracked: kind === 'untracked' })
            }
          >
            Discard
          </Button>
        ) : null}
      </Row>
      {asking ? (
        <Callout tone="danger" title={`Discard changes to ${file.path}?`} icon="warning">
          <Stack gap="xs">
            <Text size="xs">
              {kind === 'untracked'
                ? 'This deletes the new file. It cannot be undone.'
                : 'This throws away your uncommitted edits to this file. It cannot be undone.'}
            </Text>
            <Row gap="xs">
              <Button size="xs" variant="solid" tone="danger" disabled={busy} onPress={runGitConfirm}>
                Discard
              </Button>
              <Button size="xs" variant="ghost" disabled={busy} onPress={() => set(gitConfirm, null)}>
                Cancel
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

export function gitFailure(workspaceId: string) {
  const failure = read(gitError)
  if (!failure || failure.workspaceId !== workspaceId) return null
  return (
    <Callout tone="danger" title="git refused it">
      <CodeView code={failure.message} label="git output" maxHeight="sm" wrap />
    </Callout>
  )
}

/** The commit message box and the push button, under "Files changed". */
export function commitAndPush(worktree: WorktreeView, git: GitStatus) {
  const { workspaceId } = worktree
  const busy = read(gitBusy)
  const draft = read(commitDrafts)[workspaceId] ?? ''
  const staged = git.staged.length
  const hasUpstream = Boolean(git.upstream)
  // With no upstream, the branch is unpublished: count what is not on the remote's default.
  const unpushed = hasUpstream ? git.ahead : git.commits.length
  const canPush = Boolean(git.branch) && (hasUpstream || Boolean(git.remote)) && (unpushed > 0 || !hasUpstream)
  const pending = read(gitConfirm)
  const askingPush = pending?.kind === 'push' && pending.workspaceId === workspaceId
  const held = read(prs)[workspaceId]
  const approvals = held && held !== 'loading' ? (held.pr?.approvals ?? 0) : 0
  const pushLabel = hasUpstream
    ? `Push ${unpushed} commit${unpushed === 1 ? '' : 's'}`
    : 'Publish branch'
  return (
    <Stack gap="sm">
      <Textarea
        label="Commit message"
        labelHidden
        placeholder="Commit message"
        rows={2}
        value={draft}
        disabled={busy !== null}
        onChange={(value) => update(commitDrafts, (all) => ({ ...all, [workspaceId]: value }))}
      />
      <Row gap="xs" wrap>
        <Button
          size="xs"
          variant="solid"
          icon="check"
          disabled={busy !== null || staged === 0 || !draft.trim()}
          onPress={() => commit(workspaceId)}
        >
          {staged === 0 ? 'Commit (stage files first)' : `Commit ${staged} staged file${staged === 1 ? '' : 's'}`}
        </Button>
        {canPush ? (
          <Button
            size="xs"
            variant="outline"
            icon="upload"
            disabled={busy !== null}
            onPress={() => set(gitConfirm, { kind: 'push', workspaceId })}
          >
            {pushLabel}
          </Button>
        ) : null}
      </Row>
      {askingPush ? (
        <Callout tone="warning" title={`${pushLabel} to ${git.remote ?? 'the remote'}?`} icon="warning">
          <Stack gap="xs">
            <Text size="xs">
              {`${hasUpstream ? `Pushes to ${git.upstream}` : `Creates ${git.remote}/${git.branch} and pushes to it`}. Never force-pushes.${
                approvals > 0
                  ? ` This dismisses the ${approvals} approval${approvals === 1 ? '' : 's'} on the pull request, and reviewers must approve again.`
                  : ''
              }`}
            </Text>
            <Row gap="xs">
              <Button size="xs" variant="solid" tone="warning" disabled={busy !== null} onPress={runGitConfirm}>
                {pushLabel}
              </Button>
              <Button size="xs" variant="ghost" disabled={busy !== null} onPress={() => set(gitConfirm, null)}>
                Cancel
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
    </Stack>
  )
}

export function fileSection(workspaceId: string, kind: ChangeKind, label: string, files: FileChange[]) {
  if (files.length === 0) return null
  const open = read(openFiles)
  return (
    <Stack key={`section:${workspaceId}:${kind}`} gap="xs">
      <Row justify="between">
        <Text size="sm" weight="semibold">{`${label} (${files.length})`}</Text>
        {kind === 'conflicted' ? null : (
          <Button
            size="xs"
            variant="ghost"
            icon={kind === 'staged' ? 'remove' : 'add'}
            disabled={read(gitBusy) !== null}
            onPress={() => (kind === 'staged' ? unstage(workspaceId, files) : stage(workspaceId, files))}
          >
            {kind === 'staged' ? 'Unstage all' : 'Stage all'}
          </Button>
        )}
      </Row>
      {files.map((file) => fileRow(workspaceId, kind, file, open[fileKey(workspaceId, kind, file.path)] ?? false))}
    </Stack>
  )
}

export function filesChanged(worktree: WorktreeView) {
  const { workspaceId, git } = worktree
  if (worktree.gitError) {
    return (
      <Callout tone="warning" title="git status failed">
        <Text size="xs">{worktree.gitError}</Text>
      </Callout>
    )
  }
  if (!git) return <Skeleton lines={2} label="Reading git status" />
  const count = changeCount(git)
  const totals = lineTotals(git)
  return (
    <Stack gap="sm">
      <Row justify="between">
        <Heading level={3}>{`Files changed (${count})`}</Heading>
        {count > 0 ? diffStat(totals.added, totals.deleted) : null}
      </Row>
      {count === 0 ? <Text muted size="xs">No uncommitted changes.</Text> : null}
      {SECTIONS.map((section) => fileSection(workspaceId, section.kind, section.label, section.files(git)))}
      {git.truncated > 0 ? <Text muted size="xs">{`${git.truncated} more files not listed`}</Text> : null}
      {read(gitBusy) ? <Text muted size="xs">{read(gitBusy)}</Text> : null}
      {gitFailure(workspaceId)}
      {commitAndPush(worktree, git)}
    </Stack>
  )
}
