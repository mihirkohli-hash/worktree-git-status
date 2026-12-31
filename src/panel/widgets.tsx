// Small drawing helpers shared by the panel sections.
import { Badge, Box, Callout, CodeView, Collapsible, Markdown, type OrcaNode, RelativeTime, Row, Skeleton, Stack, Text, type Tone } from 'orca'
import { type BodyPart, bodyParts } from '../comment-body'
import { avatarTone, diffBlocks, initialsOf, isBotLogin, keepLineBreaks, previewOf } from '../model'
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

/**
 * A comment or description: its prose with each line on a line of its own, as on GitHub, and its
 * code blocks and <details> sections collapsed, so the prose reads first. `key` names this text
 * on the page, so each section keeps its own open state.
 */
export function richText(body: string, key: string): OrcaNode {
  const parts = bodyParts(body)
  if (parts.length === 1 && parts[0].kind === 'text') return <Markdown content={keepLineBreaks(parts[0].text)} />
  return <Stack gap="xs">{parts.map((part, i) => bodyPart(part, `${key}:${i}`))}</Stack>
}

function bodyPart(part: BodyPart, key: string): OrcaNode {
  if (part.kind === 'text') return <Markdown key={key} content={keepLineBreaks(part.text)} />
  if (part.kind === 'code') {
    return codeSection(key, part.code, part.language, part.language ? `Code · ${part.language}` : 'Code')
  }
  return (
    <Collapsible key={key} title={part.summary} description={sectionSize(part.parts)}>
      <Stack gap="xs">{part.parts.map((inner, i) => bodyPart(inner, `${key}:${i}`))}</Stack>
    </Collapsible>
  )
}

/**
 * Code behind a collapsed header that says how long it is; open, its long lines wrap to the
 * panel's width instead of scrolling sideways.
 */
export function codeSection(key: string, code: string, language: string, title: string, label = title): OrcaNode {
  const lines = code.split('\n').length
  return (
    <Collapsible key={key} title={title} description={`${lines} line${lines === 1 ? '' : 's'}`}>
      <CodeView code={code} language={language || undefined} label={label} wrap maxHeight="md" />
    </Collapsible>
  )
}

/** What a collapsed <details> section holds: its first words, or how many code blocks. */
function sectionSize(parts: readonly BodyPart[]): string {
  const text = parts.find((part) => part.kind === 'text')
  if (text) return previewOf(text.text)
  const code = parts.filter((part) => part.kind === 'code').length
  return code ? `${code} code block${code === 1 ? '' : 's'}` : ''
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

/** Who is who in a pull request: its bots, the signed-in user, and who opened it. */
export type People = { bots: readonly string[]; viewer: string | null; author?: string }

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

/**
 * The header of every comment, as GitHub writes it: the avatar, the login, what they did
 * ("commented"), and when, then an Author, You or bot tag.
 */
export function authorLine(login: string, at: number, people: People, action = '') {
  const mine = people.viewer !== null && login === people.viewer
  return (
    <Row gap="xs" align="center" wrap>
      {avatar(login, people)}
      <Text size="sm" weight="semibold">{login}</Text>
      {action ? <Text size="sm">{action}</Text> : null}
      <Text size="xs">
        <RelativeTime at={at} />
      </Text>
      {people.author === login ? <Badge>Author</Badge> : null}
      {mine ? <Badge tone="accent">You</Badge> : null}
      {isBotLogin(login, people.bots) ? <Badge>bot</Badge> : null}
    </Row>
  )
}
