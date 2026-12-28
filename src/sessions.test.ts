import { assert, test } from 'orca/testing'
import { ChatLinks, mentionsPath, parseSessionPage, pathForms, type SessionPage } from './sessions'

test('tells a worktree path from a longer path that starts the same way', () => {
  assert.equal(mentionsPath('the worktree `[[/repo/app]]` matches it', '/repo/app'), true)
  assert.equal(mentionsPath('edited /repo/app/src/a.ts', '/repo/app'), true)
  assert.equal(mentionsPath('ran the tests in /repo/app.', '/repo/app'), true)
  assert.equal(mentionsPath('opened /repo/app-fix for review', '/repo/app'), false)
  assert.equal(mentionsPath('opened /repo/app.old for review', '/repo/app'), false)
  assert.equal(mentionsPath('cd /home/repo/app', '/repo/app'), false)
  // A trailing slash on the worktree path does not matter.
  assert.equal(mentionsPath('cd /repo/app', '/repo/app/'), true)
  assert.equal(mentionsPath('anything', '/'), false)
})

// Shaped like `orca search <path> --json`.
const answer = (hits: { sessionId: string; snippet: string }[], cursor: string | null) =>
  JSON.stringify({
    ok: true,
    result: {
      kind: 'results',
      hits: hits.map((h) => ({ agent: 'claude', sessionId: h.sessionId, evidence: { snippet: h.snippet, role: 'user' } })),
      page: { cursor, hasMore: cursor !== null }
    }
  })

test('keeps only the sessions whose evidence names the exact path, and the next page cursor', () => {
  const page = parseSessionPage(
    answer(
      [
        { sessionId: 's1', snippet: '…the worktree `[[/repo/app]]` matches…' },
        { sessionId: 's2', snippet: '…review of /repo/app-fix…' },
        { sessionId: 's1', snippet: '…again /repo/app…' }
      ],
      'next'
    ),
    '/repo/app'
  )
  assert.deepEqual(page, { sessionIds: ['s1'], cursor: 'next', lastSeen: { s1: 0 } })
  assert.deepEqual(parseSessionPage(answer([], null), '/repo/app'), { sessionIds: [], cursor: null, lastSeen: {} })
  assert.deepEqual(parseSessionPage('{"ok":true,"result":{"kind":"empty"}}', '/repo/app'), { sessionIds: [], cursor: null, lastSeen: {} })
})

test('finds the worktrees a chat mentions across pages, and answers repeats from cache', async () => {
  const pages: Record<string, SessionPage[]> = {
    '/repo/a': [
      { sessionIds: ['other'], cursor: 'p2' },
      { sessionIds: ['chat'], cursor: null }
    ],
    '/repo/b': [{ sessionIds: ['other'], cursor: null }],
    '/repo/c': [{ sessionIds: ['chat', 'other'], cursor: null }]
  }
  const asked: string[] = []
  let clock = 0
  const links = new ChatLinks(
    async (path, cursor) => {
      asked.push(`${path}@${cursor ?? 'first'}`)
      return pages[path][cursor ? 1 : 0]
    },
    () => clock
  )
  const worktrees = [
    { workspaceId: 'wa', path: '/repo/a' },
    { workspaceId: 'wb', path: '/repo/b' },
    { workspaceId: 'wc', path: '/repo/c' }
  ]
  assert.deepEqual(await links.worktreesMentionedBy(['chat'], worktrees), ['wa', 'wc'])
  assert.deepEqual(asked.sort(), ['/repo/a@first', '/repo/a@p2', '/repo/b@first', '/repo/c@first'])

  // Within a minute the same question asks Orca nothing; after it, Orca is asked again.
  asked.length = 0
  assert.deepEqual(await links.worktreesMentionedBy(['other'], worktrees), ['wa', 'wb', 'wc'])
  assert.deepEqual(asked, [])
  clock = 61_000
  await links.worktreesMentionedBy(['chat'], worktrees.slice(1, 2))
  assert.deepEqual(asked, ['/repo/b@first'])

  // A chat Orca knows no session of mentions nothing, without a search.
  asked.length = 0
  assert.deepEqual(await links.worktreesMentionedBy([], worktrees), [])
  assert.deepEqual(asked, [])
})

test('asks again after a failed search instead of caching the failure', async () => {
  let fail = true
  const links = new ChatLinks(async () => {
    if (fail) throw new Error('orca was not found on PATH')
    return { sessionIds: ['chat'], cursor: null }
  })
  const worktrees = [{ workspaceId: 'wa', path: '/repo/a' }]
  await assert.rejects(links.worktreesMentionedBy(['chat'], worktrees), /not found on PATH/)
  fail = false
  assert.deepEqual(await links.worktreesMentionedBy(['chat'], worktrees), ['wa'])
})

test('matches paths with characters that mean something in a pattern, and at either end of the text', () => {
  assert.equal(mentionsPath('see /repo/a+b (copy)/x', '/repo/a+b (copy)'), true)
  assert.equal(mentionsPath('/repo/a.b', '/repo/a.b'), true)
  assert.equal(mentionsPath('/repo/aXb', '/repo/a.b'), false)
  assert.equal(mentionsPath('/repo/app', '/repo/app'), true)
  assert.equal(mentionsPath('(/repo/app)', '/repo/app'), true)
  assert.equal(mentionsPath('/repo/app:12', '/repo/app'), true)
  assert.equal(mentionsPath('"/repo/app",', '/repo/app'), true)
  assert.equal(mentionsPath('/repo/app_v2', '/repo/app'), false)
  assert.equal(mentionsPath('', '/repo/app'), false)
})

test('matches a Windows path and a file inside it', () => {
  assert.equal(mentionsPath('cd C:\\repo\\app\\src', 'C:\\repo\\app'), true)
  assert.equal(mentionsPath('cd C:\\repo\\app-fix', 'C:\\repo\\app'), false)
  assert.equal(mentionsPath('cd C:\\repo\\app', 'C:\\repo\\app\\'), true)
})

test('matches a path written from the home folder with ~', () => {
  assert.equal(mentionsPath('worktree at ~/Desktop/app-APP-418 is ready', '/Users/me/Desktop/app-APP-418', '/Users/me'), true)
  assert.equal(mentionsPath('worktree at ~/Desktop/app-APP-4189', '/Users/me/Desktop/app-APP-418', '/Users/me'), false)
  // Without the home folder, or for a path outside it, ~ means nothing.
  assert.equal(mentionsPath('~/Desktop/app', '/Users/me/Desktop/app'), false)
  assert.equal(mentionsPath('~/srv/app', '/srv/app', '/Users/me'), false)
})

test('lists the forms a chat may write a path in: as is, and from the home folder', () => {
  assert.deepEqual(pathForms('/Users/me/Desktop/app', '/Users/me'), ['/Users/me/Desktop/app', '~/Desktop/app'])
  assert.deepEqual(pathForms('/Users/me/Desktop/app/', '/Users/me/'), ['/Users/me/Desktop/app', '~/Desktop/app'])
  assert.deepEqual(pathForms('/srv/app', '/Users/me'), ['/srv/app'])
  // The home folder itself, or a sibling that starts the same, has no ~ form.
  assert.deepEqual(pathForms('/Users/me', '/Users/me'), ['/Users/me'])
  assert.deepEqual(pathForms('/Users/meg/app', '/Users/me'), ['/Users/meg/app'])
  assert.deepEqual(pathForms('/Users/me/app', ''), ['/Users/me/app'])
})

test('reads a page without hits, cursor or evidence, and refuses an answer that is not a search result', () => {
  const page = (result: unknown) => JSON.stringify({ ok: true, result })
  assert.deepEqual(parseSessionPage(page({ hits: [{ sessionId: 's1' }, { evidence: { snippet: '/repo/app' } }] }), '/repo/app'), {
    sessionIds: [],
    cursor: null,
    lastSeen: {}
  })
  // More pages promised without a cursor ends the search.
  assert.deepEqual(parseSessionPage(page({ hits: [], page: { hasMore: true } }), '/repo/app'), { sessionIds: [], cursor: null, lastSeen: {} })
  assert.deepEqual(parseSessionPage(page({ hits: [], page: { hasMore: false, cursor: 'stale' } }), '/repo/app'), {
    sessionIds: [],
    cursor: null,
    lastSeen: {}
  })
  // A snippet in the ~ form counts when the home folder is known.
  assert.deepEqual(
    parseSessionPage(page({ hits: [{ sessionId: 's1', evidence: { snippet: 'in ~/app' } }] }), '/Users/me/app', '/Users/me'),
    { sessionIds: ['s1'], cursor: null, lastSeen: { s1: 0 } }
  )
  assert.throws(() => parseSessionPage('orca: command failed', '/repo/app'), /session search did not answer in JSON/)
  assert.throws(
    () => parseSessionPage(JSON.stringify({ ok: false, error: { message: 'The session index is turned off.' } }), '/repo/app'),
    /The session index is turned off\./
  )
})

test('searches every form of a path and merges the sessions they find', async () => {
  const asked: string[] = []
  const links = new ChatLinks(
    async (query) => {
      asked.push(query)
      return { sessionIds: query.startsWith('~') ? ['tilde-chat'] : ['full-chat'], cursor: null }
    },
    Date.now,
    '/Users/me'
  )
  const found = await links.sessionsMentioning('/Users/me/app')
  assert.deepEqual([...found.keys()].sort(), ['full-chat', 'tilde-chat'])
  assert.deepEqual(asked, ['/Users/me/app', '~/app'])
})

test('stops after the page limit when the search keeps promising more', async () => {
  let pages = 0
  const links = new ChatLinks(async () => {
    pages++
    return { sessionIds: [`s${pages}`], cursor: `c${pages}` }
  })
  const found = await links.sessionsMentioning('/repo/app')
  assert.equal(pages, 5)
  assert.equal(found.size, 5)
})

test('asks once for a path that several requests want at the same time', async () => {
  let searches = 0
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  const links = new ChatLinks(async () => {
    searches++
    await gate
    return { sessionIds: ['chat'], cursor: null }
  })
  const worktrees = [{ workspaceId: 'wa', path: '/repo/a' }]
  const both = Promise.all([links.worktreesMentionedBy(['chat'], worktrees), links.worktreesMentionedBy(['chat'], worktrees)])
  release()
  assert.deepEqual(await both, [['wa'], ['wa']])
  assert.equal(searches, 1)
})

test('skips a worktree whose search failed, and fails only when every search did', async () => {
  const links = new ChatLinks(async (path) => {
    if (path === '/repo/b') throw new Error('index busy')
    return { sessionIds: ['chat'], cursor: null }
  })
  const worktrees = [
    { workspaceId: 'wa', path: '/repo/a' },
    { workspaceId: 'wb', path: '/repo/b' }
  ]
  assert.deepEqual(await links.worktreesMentionedBy(['chat'], worktrees), ['wa'])

  const broken = new ChatLinks(async () => {
    throw new Error('orca was not found on PATH')
  })
  await assert.rejects(broken.worktreesMentionedBy(['chat'], worktrees), /not found on PATH/)
  assert.deepEqual(await broken.worktreesMentionedBy(['chat'], []), [])
})

test('notes when each session last named the path, from the evidence time', () => {
  const page = parseSessionPage(
    JSON.stringify({
      ok: true,
      result: {
        hits: [
          { sessionId: 's1', evidence: { snippet: 'in /repo/app', timestamp: '2026-12-24T16:00:00.000Z' } },
          { sessionId: 's1', evidence: { snippet: 'again /repo/app', timestamp: '2026-12-24T18:00:00.000Z' } },
          { sessionId: 's2', evidence: { snippet: 'in /repo/app' } },
          { sessionId: 's3', evidence: { snippet: 'in /repo/app', timestamp: 'not a time' } }
        ]
      }
    }),
    '/repo/app'
  )
  assert.deepEqual(page.sessionIds, ['s1', 's2', 's3'])
  assert.deepEqual(page.lastSeen, { s1: Date.UTC(2026, 11, 24, 18), s2: 0, s3: 0 })
})

test("orders a chat's worktrees by when it last named them, newest first", async () => {
  const seen: Record<string, Record<string, number>> = {
    '/repo/old': { chat: 100 },
    '/repo/new': { chat: 300, other: 900 },
    '/repo/mid': { chat: 200 },
    '/repo/unknown': { chat: 0 },
    '/repo/elsewhere': { other: 999 }
  }
  const links = new ChatLinks(async (path) => ({ sessionIds: Object.keys(seen[path]), lastSeen: seen[path], cursor: null }))
  const worktrees = Object.keys(seen).map((path) => ({ workspaceId: path.slice(6), path }))
  // Only this chat's times count; a worktree with no time keeps its place after the dated ones.
  assert.deepEqual(await links.worktreesMentionedBy(['chat'], worktrees), ['new', 'mid', 'old', 'unknown'])
  assert.deepEqual(await links.worktreesMentionedBy(['other'], worktrees), ['elsewhere', 'new'])
})

test('keeps the latest time across pages and path forms, and a chat named only without a time', async () => {
  const pages: Record<string, SessionPage[]> = {
    '/Users/me/a': [
      { sessionIds: ['chat'], lastSeen: { chat: 100 }, cursor: 'p2' },
      { sessionIds: ['chat'], lastSeen: { chat: 50 }, cursor: null }
    ],
    '~/a': [{ sessionIds: ['chat'], lastSeen: { chat: 400 }, cursor: null }],
    '/Users/me/b': [{ sessionIds: ['chat'], cursor: null }],
    '~/b': [{ sessionIds: [], cursor: null }]
  }
  const links = new ChatLinks(async (form, cursor) => pages[form][cursor ? 1 : 0], Date.now, '/Users/me')
  assert.deepEqual([...(await links.sessionsMentioning('/Users/me/a'))], [['chat', 400]])
  assert.deepEqual([...(await links.sessionsMentioning('/Users/me/b'))], [['chat', 0]])
  const worktrees = [
    { workspaceId: 'b', path: '/Users/me/b' },
    { workspaceId: 'a', path: '/Users/me/a' }
  ]
  assert.deepEqual(await links.worktreesMentionedBy(['chat'], worktrees), ['a', 'b'])
})
