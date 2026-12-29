// Small drawing helpers shared by the panel sections.
import { Badge, Box, Callout, CodeView, Markdown, type OrcaNode, RelativeTime, Row, Skeleton, Stack, Text, type Tone } from 'orca'
import { avatarTone, diffBlocks, initialsOf, isBotLogin, keepLineBreaks } from '../model'
import { type DiffState, type Loaded } from './state'


/**
 * Every card: the panel's own surface with the accent outline. A fill of its own would match the
 * panel's muted surface in dark mode or sit darker than it in light mode. The theme's hairline is
 * too faint on that surface, while accent (near white in dark mode, near black in light mode)
 * keeps each box's edge clear in both.
 */
export const CARD = { background: 'none', border: 'accent' } as const

// Secondary lines use the small size in the regular text color, never `muted`: the theme's muted
// gray is too faint to read at that size, most of all in dark mode. Only decorative marks are muted.

/** A status color for a box's outline, or the accent outline when the status is neutral. */
export function outlineOf(tone: Tone): Tone {
  return tone === 'neutral' ? 'accent' : tone
}

/** A comment or description, with each of its lines on a line of its own, as on GitHub. */
export function richText(body: string) {
  return <Markdown content={keepLineBreaks(body)} />
}

/** One row of a list inside a light outline, so it stands apart from its neighbors. */
export function framed(key: string, child: OrcaNode) {
  return (
    <Box key={key} {...CARD} radius="md" padding="xs">
      {child}
    </Box>
  )
}

/** `+12 −3 ■■■■□` in GitHub's colors. */
export function diffStat(added: number, deleted: number) {
  const blocks = diffBlocks(added, deleted)
  return (
    <Row gap="xs">
      <Text tone="success" size="xs" weight="semibold">{`+${added}`}</Text>
      <Text tone="danger" size="xs" weight="semibold">{`−${deleted}`}</Text>
      <Text size="xs">
        <Text tone="success">{'■'.repeat(blocks.added)}</Text>
        <Text tone="danger">{'■'.repeat(blocks.deleted)}</Text>
        <Text muted>{'■'.repeat(blocks.neutral)}</Text>
      </Text>
    </Row>
  )
}

export function loadedView<T>(state: Loaded<T> | undefined, what: string, draw: (value: T) => OrcaNode): OrcaNode {
  if (!state || state === 'loading') return <Skeleton lines={4} label={`Loading ${what}`} />
  if ('error' in state) {
    return (
      <Callout tone="warning" title={`Could not read the ${what}`}>
        <Text size="xs">{state.error}</Text>
      </Callout>
    )
  }
  return draw(state.value)
}

/** A loaded diff: a placeholder while it loads, the error, or the diff in GitHub's colors. */
export function diffView(state: DiffState | undefined, label: string, failedHint: string): OrcaNode {
  if (!state || state.state === 'loading') return <Skeleton lines={3} label={`Loading ${label}`} />
  if (state.state === 'error') {
    return (
      <Callout tone="warning" title={`Could not read ${label}`}>
        <Stack gap="xs">
          <Text size="xs">{state.message}</Text>
          <Text size="xs">{failedHint}</Text>
        </Stack>
      </Callout>
    )
  }
  if (state.diff === '') return <Text size="xs">No text changes (a binary file or a mode change).</Text>
  return (
    <Stack gap="xs">
      <CodeView code={state.diff} language="diff" label={label} maxHeight="lg" />
      {state.truncated ? <Text size="xs">Cut short; it is too large to show whole.</Text> : null}
    </Stack>
  )
}

/** Who is who in a pull request: its bots, and the signed-in user. */
export type People = { bots: readonly string[]; viewer: string | null }

/**
 * A round avatar with the login's initials. Orca panels cannot load GitHub's profile pictures
 * (no network, and images must ship with the plugin), so the initials stand in for them.
 */
export function avatar(login: string, people: People) {
  const mine = people.viewer !== null && login === people.viewer
  // Your own avatar is filled; everyone else's gets a ring and letters in their own color.
  const tone = avatarTone(login)
  return (
    <Box
      radius="full"
      width={24}
      height={24}
      align="center"
      justify="center"
      shrink={false}
      background={mine ? 'accent' : 'muted'}
      border={mine ? 'accent' : outlineOf(tone)}
    >
      <Text size="xs" weight="semibold" tone={mine ? undefined : tone}>
        {initialsOf(login)}
      </Text>
    </Box>
  )
}

/** The avatar, the login, a You or bot tag, and when; the header of every comment. */
export function authorLine(login: string, at: number, people: People) {
  const mine = people.viewer !== null && login === people.viewer
  return (
    <Row gap="xs" align="center">
      {avatar(login, people)}
      <Text size="sm" weight="semibold">{login}</Text>
      {mine ? <Badge tone="accent">You</Badge> : null}
      {isBotLogin(login, people.bots) ? <Badge>bot</Badge> : null}
      <Text size="xs">
        <RelativeTime at={at} />
      </Text>
    </Row>
  )
}
