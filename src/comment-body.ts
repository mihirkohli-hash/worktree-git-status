// How the panel reads a GitHub comment: its prose, its fenced code, and its <details> sections.
// Code and details start collapsed in the panel, so long bot comments read as their prose first.

/** One piece of a comment, in the order it appears. */
export type BodyPart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; code: string; language: string }
  | { kind: 'details'; summary: string; parts: BodyPart[] }

/** Opens a fenced code block: three or more backticks or tildes, then an optional language. */
const FENCE_OPEN = /^\s*(`{3,}|~{3,})\s*([^\s`]*)/
/** The tags that start, name and end a <details> section. */
const DETAILS_TAG = /<details\b[^>]*>|<\/details\s*>|<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/gi

type Frame = { summary: string | null; parts: BodyPart[]; text: string[] }

/**
 * A comment split into prose, code blocks and <details> sections, nested as written.
 * A block or section the comment never closes runs to its end, as GitHub shows a cut comment.
 */
export function bodyParts(body: string): BodyPart[] {
  const root: Frame = { summary: null, parts: [], text: [] }
  const frames: Frame[] = [root]
  const current = (): Frame => frames[frames.length - 1]
  const flushText = (): void => {
    const frame = current()
    const text = frame.text.join('\n').trim()
    if (text) frame.parts.push({ kind: 'text', text })
    frame.text = []
  }
  const closeSection = (): void => {
    flushText()
    const done = frames.pop()
    if (!done) return
    current().parts.push({ kind: 'details', summary: done.summary || 'Details', parts: done.parts })
  }
  let code: { fence: string; language: string; lines: string[] } | null = null

  for (const line of body.replace(/\r\n?/g, '\n').split('\n')) {
    if (code) {
      const marker = FENCE_OPEN.exec(line)?.[1]
      // A fence closes only with the same character, at least as many times, and nothing after.
      if (marker && marker[0] === code.fence[0] && marker.length >= code.fence.length && !line.trim().slice(marker.length)) {
        current().parts.push({ kind: 'code', code: code.lines.join('\n'), language: code.language })
        code = null
      } else {
        code.lines.push(line)
      }
      continue
    }
    const open = FENCE_OPEN.exec(line)
    if (open) {
      flushText()
      code = { fence: open[1], language: open[2].toLowerCase(), lines: [] }
      continue
    }
    // Text of this line between tags; a tag that opens or closes a section ends it.
    let segment = ''
    const endSegment = (): void => {
      if (segment.trim()) current().text.push(segment)
      segment = ''
    }
    let rest = 0
    for (const tag of line.matchAll(DETAILS_TAG)) {
      segment += line.slice(rest, tag.index)
      rest = tag.index + tag[0].length
      const name = tag[0].slice(1, 9).toLowerCase()
      if (name.startsWith('details')) {
        endSegment()
        flushText()
        frames.push({ summary: null, parts: [], text: [] })
      } else if (name.startsWith('/details')) {
        // A closing tag with no section open is dropped, so it cannot end the comment early.
        if (frames.length > 1) {
          endSegment()
          closeSection()
        }
      } else if (frames.length > 1 && current().summary === null) {
        current().summary = plainSummary(tag[1] ?? '')
      }
    }
    segment += line.slice(rest)
    // A blank line stays: it separates paragraphs.
    if (segment.trim() || !line.trim()) current().text.push(segment)
  }
  if (code) current().parts.push({ kind: 'code', code: code.lines.join('\n'), language: code.language })
  while (frames.length > 1) closeSection()
  flushText()
  return root.parts
}

/** A summary's words without tags or Markdown marks. */
function plainSummary(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/[*_`#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** How long one code block or one <details> section may stay when a comment is condensed. */
export const SECTION_CHARS = 200

/**
 * A comment made small enough to send to the panel, keeping its prose whole for as long as it
 * can. Why: bot reviews open with long logs inside <details>, so cutting the comment at a fixed
 * length kept the log and dropped the finding. Each code block and <details> section is cut to
 * `sectionChars` first, then the whole comment to `maxChars`. Images go too: panels show only
 * images that ship with the plugin.
 */
export function condenseBody(body: string, maxChars: number, sectionChars = SECTION_CHARS): string {
  const text = body
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<picture\b[\s\S]*?<\/picture\s*>/gi, '')
    .replace(/<img\b[^>]*>/gi, '')
    .trim()
  const condensed = serialize(bodyParts(text), sectionChars)
  return condensed.length > maxChars ? `${condensed.slice(0, maxChars).trimEnd()}…` : condensed
}

/**
 * The parts as Markdown again, within `budget` characters.
 * Why part by part: cutting the text of a section could split a code fence inside it, and the
 * section's closing tag would then read as code.
 */
function serialize(parts: readonly BodyPart[], sectionChars: number, budget = Number.POSITIVE_INFINITY): string {
  const out: string[] = []
  let left = budget
  for (const part of parts) {
    if (left <= 0) {
      out.push('…')
      break
    }
    const room = Math.min(sectionChars, left)
    const piece =
      part.kind === 'text'
        ? cut(part.text, left)
        : part.kind === 'code'
          ? `\`\`\`${part.language}\n${cut(part.code, room)}\n\`\`\``
          : `<details>\n<summary>${part.summary}</summary>\n\n${serialize(part.parts, sectionChars, room)}\n</details>`
    out.push(piece)
    left -= piece.length
  }
  return out.join('\n\n')
}

function cut(text: string, chars: number): string {
  return text.length > chars ? `${text.slice(0, chars).trimEnd()}\n…` : text
}
