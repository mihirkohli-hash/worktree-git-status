// GitHub's Files changed tab: the files the pull request changes against its base, each a dropdown
// that opens to its diff.
import { Button, Collapsible, plugin, read, Row, Stack, Text, update } from 'orca'
import type { PrFile, PullRequestInfo } from '../model'
import { prFileKey, splitPath } from './format'
import { act, loadPrFileDiff } from './actions'
import { diffStat, diffView, framed } from './widgets'
import { openPrFiles, prFileDiffs } from './state'

const CHANGE_WORDS: Record<string, string> = {
  ADDED: 'Added',
  DELETED: 'Deleted',
  MODIFIED: 'Modified',
  RENAMED: 'Renamed',
  COPIED: 'Copied',
  CHANGED: 'Changed'
}

function prFileRow(workspaceId: string, file: PrFile) {
  const key = prFileKey(workspaceId, file.path)
  const { name, dir } = splitPath(file.path)
  const change = CHANGE_WORDS[file.change] ?? file.change
  return framed(
    `prfile:${key}`,
    <Collapsible
      key={`prfile:${key}`}
      title={name}
      description={[`+${file.added} −${file.deleted}`, change, dir].filter(Boolean).join(' · ')}
      open={read(openPrFiles)[key] ?? false}
      onChange={(next) => {
        update(openPrFiles, (all) => ({ ...all, [key]: next }))
        if (next) void loadPrFileDiff(workspaceId, file.path)
      }}
    >
      <Stack gap="xs">
        {diffStat(file.added, file.deleted)}
        {diffView(read(prFileDiffs)[key], `the diff of ${file.path}`, 'GitHub may still be preparing it; refresh in a moment.')}
        {file.change !== 'DELETED' ? (
          <Row gap="xs">
            <Button
              size="xs"
              variant="ghost"
              icon="file"
              onPress={act(() => plugin.request('file.open', { workspaceId, path: file.path }))}
            >
              Open file
            </Button>
          </Row>
        ) : null}
      </Stack>
    </Collapsible>
  )
}

export function prFilesTab(workspaceId: string, pr: PullRequestInfo) {
  return (
    <Stack gap="xs">
      <Row justify="between">
        <Text size="sm" weight="semibold">{`${pr.changedFiles} file${pr.changedFiles === 1 ? '' : 's'} changed`}</Text>
        {diffStat(pr.additions, pr.deletions)}
      </Row>
      {pr.files.map((file) => prFileRow(workspaceId, file))}
      {pr.files.length < pr.changedFiles ? (
        <Text muted size="xs">{`GitHub listed ${pr.files.length} of ${pr.changedFiles} files; open the PR on GitHub for the rest.`}</Text>
      ) : null}
    </Stack>
  )
}
