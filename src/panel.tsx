// The current chat's worktree, shown the way GitHub shows a pull request: the merge box, the
// chats (agents) working in it, "Files changed" with diffs, and the commits. A switcher moves
// between the other worktrees of the same repository.
import { Box, Button, Callout, Checkbox, EmptyState, Heading, IconButton, on, type PanelContext, plugin, RadioGroup, read, Row, Select, set, Skeleton, Stack, Text, update } from 'orca'
import { ALL_CHATS, ALL_PROJECTS, changeCount, type ChatChoice, type ChatWorktrees, orderWorktrees, projectKeyOf, type WorktreeView } from './model'
import {
  activeTab,
  chatLinks,
  chatMuted,
  chatPickerOpen,
  chatPinned,
  focus,
  loadError,
  NO_FOCUS,
  openGraphs,
  picked,
  prs,
  type ChatLinksState,
  scope,
  SCOPES,
  type Scope,
  worktrees
} from './panel/state'
import {
  folderName,
  summary
} from './panel/format'
import {
  afterChatLinks,
  chatKeyOf,
  currentSelection,
  load,
  loadGraph,
  loadChatLinksIfShown,
  loadSelectedPullRequest,
  pick,
  pickChat,
  followActiveTab,
  followTabInFront,
  followWorkingChat,
  setChatMuted,
  unpinChat,
  pickProject,
  refreshAll,
  reloadOpenDiffs,
  setScope
} from './panel/actions'
import { prHeader, worktreeTabs } from './panel/page'
import { prOverview } from './panel/overview'

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(
    plugin.on('worktree.updated', ({ worktree }) => {
      update(worktrees, (list) => {
        if (!list) return list
        const at = list.findIndex((w) => w.workspaceId === worktree.workspaceId)
        if (at < 0) return [...list, worktree]
        const next = [...list]
        next[at] = worktree
        return next
      })
      reloadOpenDiffs(worktree)
      // A commit, pull or branch switch redraws the history.
      if (read(openGraphs)[worktree.workspaceId]) void loadGraph(worktree.workspaceId)
    }),
    plugin.on('worktrees.changed', () => void load().then(loadSelectedPullRequest)),
    plugin.on('pr.updated', ({ workspaceId, pr, error, fetchedAt }) =>
      update(prs, (all) => ({ ...all, [workspaceId]: { pr, error, fetchedAt } }))
    ),
    // Fires once with the current focus as it subscribes, then each time another chat is focused.
    on('workspace.changed', ({ context }) => {
      set(focus, context)
      afterChatLinks()
      // Another chat may work in other worktrees; list those once the worker finds them. The
      // tab in front names the chat, when it is already known to be in this workspace.
      if (!followTabInFront()) void loadChatLinksIfShown()
    }),
    // Another chat tab came to the front: list that chat's worktrees.
    plugin.on('chat.activeTab', followActiveTab),
    // A chat starts working when it gets a message; follow it when the tab in front is unknown.
    on('agent.status.changed', followWorkingChat)
  )
  // An older worker without this request, or one that fails, leaves turn following on.
  const tabInFront = plugin.request('chat.activeTab', undefined).then(followActiveTab, () => undefined)
  void load().then(() => {
    // Diffs opened before a reload come back open; fetch them again.
    for (const worktree of read(worktrees) ?? []) {
      reloadOpenDiffs(worktree)
      if (read(openGraphs)[worktree.workspaceId]) void loadGraph(worktree.workspaceId)
    }
    afterChatLinks()
    // Waits for the tab in front, so the first list is already that chat's.
    void tabInFront.then(() => {
      if (!followTabInFront()) void loadChatLinksIfShown()
    })
  })
}

function worktreeDetail(worktree: WorktreeView, isChatWorktree: boolean) {
  return (
    <Stack gap="md">
      <Text size="xs">{summary(worktree)}</Text>
      {prHeader(worktree)}
      {worktreeTabs(worktree, isChatWorktree)}
    </Stack>
  )
}

const SCOPE_LABELS: Record<Scope, string> = { chat: 'This chat', all: 'All pull requests' }

/** Switches the list between the focused chat's worktrees and every worktree. */
function scopeSwitch(chosen: Scope, chat: ChatWorktrees | null) {
  const count = chat ? chat.chat.length + chat.stacked.length : 0
  return (
    <Row gap="xs">
      {SCOPES.map((option) => (
        <Button
          key={`scope:${option}`}
          size="xs"
          // A filled light button with a check reads as chosen; outline against fill did not.
          variant={option === chosen ? 'solid' : 'ghost'}
          tone={option === chosen ? 'accent' : undefined}
          icon={option === chosen ? 'check' : undefined}
          onPress={() => setScope(option)}
        >
          {option === 'chat' && chosen === 'chat' && count ? `${SCOPE_LABELS[option]} ${count}` : SCOPE_LABELS[option]}
        </Button>
      ))}
    </Row>
  )
}

/** A chat's name in the picker; the agent kind tells apart chats that share a title. */
function chatLabel(chat: ChatChoice, all: readonly ChatChoice[]): string {
  const twins = all.filter((c) => c.title === chat.title)
  if (twins.length === 1) return chat.title
  const kind = chat.agent && chat.agent !== chat.title ? ` · ${chat.agent}` : ''
  return `${chat.title}${kind} (${twins.indexOf(chat) + 1})`
}

/**
 * Names the chat the list follows when the workspace holds several, and opens the choices on
 * press. Unpinned, it follows the chat tab in front; when Orca's tab state cannot be read, it
 * follows the chat that starts a turn, and chats can be marked not to follow.
 */
function chatFollowing(links: ChatLinksState | undefined, open: boolean, pinned: boolean) {
  if (!links || links === 'loading' || 'error' in links || links.chats.length < 2 || !links.sessionId) return null
  const byTab = read(activeTab).available
  const muted = byTab ? {} : read(chatMuted)
  const options = [
    ...links.chats.map((c) => ({
      value: c.sessionId,
      label: `${chatLabel(c, links.chats)}${muted[c.sessionId] ? ' · not followed' : ''}`
    })),
    { value: ALL_CHATS, label: `All ${links.chats.length} chats here` }
  ]
  const named = new Map(links.chats.map((c) => [c.sessionId, chatLabel(c, links.chats)]))
  const current = named.get(links.sessionId) ?? options.find((o) => o.value === links.sessionId)?.label ?? options[0].label
  return (
    <Stack gap="xs">
      <Row gap="xs" align="center">
        <Text size="xs">Following</Text>
        <Button
          size="xs"
          variant="ghost"
          icon="agent"
          tooltip={byTab ? 'Choose a chat to keep this list on' : 'Choose the chat this list follows'}
          onPress={() => set(chatPickerOpen, !open)}
        >
          {current}
        </Button>
        {pinned ? (
          <Button
            size="xs"
            variant="ghost"
            tooltip={byTab ? 'Follow the chat tab in front again' : 'Follow whichever chat you message next'}
            onPress={unpinChat}
          >
            Unpin
          </Button>
        ) : (
          <Text size="xs">{byTab ? 'follows the chat tab in front' : 'follows the chat you message'}</Text>
        )}
      </Row>
      {open ? (
        <RadioGroup
          label="Chat to follow"
          labelHidden
          value={links.sessionId}
          options={options}
          onChange={(value) => {
            set(chatPickerOpen, false)
            pickChat(value)
          }}
        />
      ) : null}
      {open && !byTab ? (
        <Stack gap="none">
          <Text size="xs">Skip when following the chat you message:</Text>
          {links.chats.map((c) => (
            <Checkbox
              key={`mute:${c.sessionId}`}
              label={`Don't follow ${chatLabel(c, links.chats)}`}
              checked={Boolean(muted[c.sessionId])}
              onChange={(checked) => setChatMuted(c.sessionId, checked)}
            />
          ))}
        </Stack>
      ) : null}
    </Stack>
  )
}

/** How chat scope found its worktrees, or why it shows none or all of them. */
function chatScopeNote(links: ChatLinksState | undefined, chat: ChatWorktrees | null, shown: number) {
  if (links === undefined || links === 'loading') {
    return <Skeleton lines={1} label="Finding this chat's worktrees" />
  }
  if ('error' in links) {
    return (
      <Callout tone="warning" title="Could not find this chat's worktrees">
        <Text size="xs">{`${links.error} Showing every worktree instead.`}</Text>
      </Callout>
    )
  }
  if (!chat || shown === 0) {
    return (
      <Callout tone="neutral" title="No worktrees for this chat yet">
        <Text size="xs">
          This chat does not run in a worktree, and has not named a worktree's folder. Open All pull requests to see every one.
        </Text>
        <Button size="xs" variant="outline" onPress={() => setScope('all')}>
          Show all pull requests
        </Button>
      </Callout>
    )
  }
  const stacked = chat.stacked.length
  const who = chat.sessionId === ALL_CHATS ? 'these chats work' : 'this chat works'
  const found = `${chat.chat.length} worktree${chat.chat.length === 1 ? '' : 's'} ${who} in`
  if (chat.stackChecked === false) {
    return <Text size="xs">{`${found} · checking for stacked PRs`}</Text>
  }
  return (
    <Text size="xs">
      {stacked ? `${found} · ${stacked} stacked on or under them` : found}
    </Text>
  )
}

/**
 * What the shown worktree is to the chat followed, and a way back to the chat's first worktree
 * once another was picked.
 */
function chatContextLine(
  chat: ChatWorktrees,
  related: readonly WorktreeView[],
  selected: WorktreeView | null,
  focusedId: string | null,
  choice: string | null,
  back: () => void
) {
  if (!selected) return null
  const what = chat.stacked.includes(selected.workspaceId)
    ? 'Stacked on or under a worktree of this chat'
    : selected.workspaceId === focusedId
      ? 'The checkout this chat runs in'
      : selected.workspaceId === related[0]?.workspaceId
        ? 'The worktree this chat named last'
        : 'A worktree this chat works in'
  const moved = choice !== null && selected.workspaceId !== related[0]?.workspaceId
  return (
    <Row justify="between">
      <Text size="xs">{what}</Text>
      {moved ? (
        <Button size="xs" variant="ghost" onPress={back}>
          Back to the latest
        </Button>
      ) : null}
    </Row>
  )
}

// Why: the whole panel sits on the theme's muted surface. It is lighter than Orca's panel
// background in dark mode and a soft gray in light mode, so the panel reads light in both themes.
export default function Panel() {
  return (
    <Box background="muted" minHeight="100%" padding="sm" radius="md">
      {panelBody()}
    </Box>
  )
}

function panelBody() {
  const list = read(worktrees)
  const error = read(loadError)
  const refresh = (
    <IconButton icon="refresh" label="Refresh" tooltip="Re-read git status and the pull request" onPress={refreshAll} />
  )
  const errorBox = error ? (
    <Callout tone="danger" title="Something went wrong">
      <Text size="xs">{error}</Text>
    </Callout>
  ) : null

  if (list === null || list.length === 0) {
    return (
      <Stack gap="sm">
        <Row justify="between">
          <Heading level={2}>Worktree</Heading>
          {refresh}
        </Row>
        {errorBox}
        {list === null && !error ? <Skeleton lines={4} label="Loading worktrees" /> : null}
        {list !== null ? (
          <EmptyState
            icon="branch"
            title="No local worktrees"
            description="Create a worktree in Orca and its pull request and changes show here."
          />
        ) : null}
      </Stack>
    )
  }

  const { focusedId, chatProject, projects, project, related, selected, chat, listKey } = currentSelection(list)
  const links = read(chatLinks)[chatKeyOf(read(focus))]
  const chosenScope = read(scope)
  const focusKey = focusedId ?? NO_FOCUS
  const projectName = (key: string): string => projects.find((p) => p.key === key)?.name ?? 'this project'
  const sameProject = selected !== null && chatProject !== null && projectKeyOf(selected) === chatProject
  const backToChat = () => {
    pick(focusKey, null)
    pickProject(focusKey, null)
  }
  // Several worktrees can share a name (two checkouts of `develop`); add the folder to tell them apart.
  const nameCounts = new Map<string, number>()
  for (const w of related) nameCounts.set(w.name, (nameCounts.get(w.name) ?? 0) + 1)
  const titleOf = (w: WorktreeView): string =>
    (nameCounts.get(w.name) ?? 0) > 1 ? `${w.name} · ${folderName(w.path)}` : w.name
  const optionLabel = (w: WorktreeView): string => {
    const count = changeCount(w.git)
    const mine = w.workspaceId === focusedId ? ' (this chat)' : chat?.stacked.includes(w.workspaceId) ? ' (stacked)' : ''
    return `${titleOf(w)}${mine}${count ? ` · ${count} changed` : ''}`
  }
  const isChatWorktree = selected !== null && selected.workspaceId === focusedId

  const showProjects = !chat && projects.length > 1
  return (
    <Stack gap="md">
      <Row justify="between">
        {scopeSwitch(chosenScope, chat)}
        {refresh}
      </Row>
      {chosenScope === 'chat' ? chatFollowing(links, read(chatPickerOpen), Boolean(read(chatPinned)[chatKeyOf(read(focus))])) : null}
      {chosenScope === 'chat' ? chatScopeNote(links, chat, related.length) : null}
      {showProjects ? (
        <Row>
          <Select
            label="Project"
            labelHidden
            value={project}
            options={[
              { value: ALL_PROJECTS, label: `All projects (${list.length})` },
              ...projects.map((p) => ({
                value: p.key,
                label: `${p.name} (${p.count})${p.key === chatProject ? ' · this chat' : ''}`
              }))
            ]}
            onChange={(value) => pickProject(focusKey, value === chatProject ? null : value)}
          />
        </Row>
      ) : null}
      {chat && related.length === 0 ? null : (
        <Row>
          {related.length > 1 && selected ? (
            <Select
              label="Worktree"
              labelHidden
              value={selected.workspaceId}
              options={(chat ? related : orderWorktrees(related, focusedId)).map((w) => ({
                value: w.workspaceId,
                label: optionLabel(w)
              }))}
              // Choosing the default clears the pick: the chat's first worktree, or the chat's own.
              onChange={(value) => pick(focusKey, value === (chat ? related[0]?.workspaceId : focusedId) ? null : value)}
            />
          ) : (
            <Heading level={2}>{selected ? titleOf(selected) : 'Worktree'}</Heading>
          )}
        </Row>
      )}
      {chat ? chatContextLine(chat, related, selected, focusedId, read(picked)[focusKey] ?? null, () => pick(focusKey, null)) : null}
      {!chat && !focusedId ? (
        <Callout tone="neutral" title="This chat is not in a worktree">
          <Text size="xs">Pick a worktree above to see its pull request and changes.</Text>
        </Callout>
      ) : null}
      {!chat && focusedId && isChatWorktree ? (
        <Text size="xs">
          {related.length > 1
            ? `This chat's worktree · ${related.length - 1} more in ${
                project === ALL_PROJECTS ? 'all projects' : projectName(project)
              }`
            : "This chat's worktree"}
        </Text>
      ) : null}
      {!chat && focusedId && !isChatWorktree ? (
        <Row justify="between">
          <Text size="xs">
            {sameProject || !selected ? 'Another worktree of this project' : `A worktree of ${projectName(projectKeyOf(selected))}`}
          </Text>
          <Button size="xs" variant="ghost" onPress={backToChat}>
            Back to this chat's
          </Button>
        </Row>
      ) : null}
      {chat && related.length === 0 ? null : prOverview(listKey, focusKey, Boolean(focusedId) && !chat, selected?.workspaceId ?? null)}
      {errorBox}
      {selected ? worktreeDetail(selected, isChatWorktree) : null}
    </Stack>
  )
}
