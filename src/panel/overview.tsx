// The open pull requests of the project on screen, with filters by what each waits on.
import { Badge, Button, Callout, Collapsible, List, ListItem, read, Row, set, Skeleton, Stack, Text } from 'orca'
import { filterPullRequests, PR_FILTERS, type PrSummary, type PrTag } from '../model'
import { loadOverview, openPullRequest } from './actions'
import { overviews, prFilter } from './state'
import { framed } from './widgets'

function filterButtons(items: PrSummary[], active: PrTag | null) {
  return (
    <Row gap="xs" wrap>
      <Button size="xs" variant={active ? 'ghost' : 'solid'} onPress={() => set(prFilter, null)}>
        {`All ${items.length}`}
      </Button>
      {PR_FILTERS.map((filter) => {
        const count = filterPullRequests(items, filter.tag).length
        // A filter that matches nothing only adds noise, unless it is the one chosen.
        if (count === 0 && active !== filter.tag) return null
        const on = active === filter.tag
        return (
          <Button
            key={`filter:${filter.tag}`}
            size="xs"
            variant={on ? 'solid' : 'outline'}
            tone={filter.tone}
            onPress={() => set(prFilter, on ? null : filter.tag)}
          >
            {`${filter.label} ${count}`}
          </Button>
        )
      })}
    </Row>
  )
}

function prRow(item: PrSummary, focusKey: string, selectedId: string | null) {
  return (
    <ListItem
      key={`pr:${item.workspaceId}`}
      title={`#${item.number} ${item.title}`}
      description={item.worktree === item.headRefName ? item.worktree : `${item.worktree} · ${item.headRefName}`}
      icon="branch"
      current={item.workspaceId === selectedId}
      onPress={() => openPullRequest(focusKey, item.workspaceId)}
    >
      <Row gap="xs" wrap>
        <Badge tone={item.verdict.tone}>{item.verdict.title}</Badge>
        {item.chips
          .filter((chip) => chip.label !== item.verdict.title)
          .map((chip) => (
            <Badge key={chip.label} tone={chip.tone}>
              {chip.label}
            </Badge>
          ))}
      </Row>
    </ListItem>
  )
}

/**
 * A dropdown of the project's open pull requests. It starts open when the chat is not in a
 * worktree, and loads when opened otherwise, because each PR is a GitHub read.
 */
export function prOverview(project: string, focusKey: string, chatInWorktree: boolean, selectedId: string | null) {
  const held = read(overviews)[project]
  const known = held && held !== 'loading' && 'items' in held ? held.items : null
  const valid = PR_FILTERS.some((f) => f.tag === read(prFilter))
  const active = valid ? (read(prFilter) as PrTag) : null
  const shown = known ? filterPullRequests(known, active) : []
  return (
    <Collapsible
      key={`overview:${project}`}
      title={known ? `Pull requests (${known.length})` : 'Pull requests'}
      description={known ? 'Open PRs of these worktrees; press one to open it' : 'Open PRs of these worktrees'}
      defaultOpen={!chatInWorktree}
      onChange={(open) => {
        if (open) void loadOverview(false)
      }}
    >
      <Stack gap="sm">
        {!held || held === 'loading' ? <Skeleton lines={3} label="Loading pull requests" /> : null}
        {held && held !== 'loading' && 'error' in held ? (
          <Callout tone="warning" title="Could not read the pull requests">
            <Text size="xs">{held.error}</Text>
          </Callout>
        ) : null}
        {known && known.length === 0 ? <Text muted size="xs">No open pull requests in these worktrees.</Text> : null}
        {known && known.length > 0 ? filterButtons(known, active) : null}
        {known && known.length > 0 && shown.length === 0 ? (
          <Text muted size="xs">No open pull request matches this filter.</Text>
        ) : null}
        {/* One list per row, so each pull request sits in its own outline. */}
        {shown.map((item) =>
          framed(`pr:${item.workspaceId}`, <List label={`Pull request #${item.number}`}>{prRow(item, focusKey, selectedId)}</List>)
        )}
      </Stack>
    </Collapsible>
  )
}
