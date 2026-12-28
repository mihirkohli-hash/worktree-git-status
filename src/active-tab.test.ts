// Reading the chat tab in front from Orca's saved tab state: the parts, the profile index, a real
// SQLite file shaped like Orca's, and the poller's change, failure and recovery reports.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assert, test } from 'orca/testing'
import {
  activeTabOf,
  type ActiveTabSource,
  ActiveTabWatcher,
  openReadOnly,
  orcaActiveTabSource,
  POLL_MS,
  profileStatePath,
  readSessionParts,
  RECHECK_MS,
  RETRY_MS,
  type SessionPart
} from './active-tab'
import type { ActiveTab } from './model'

const APP = 'repo-1::/repo/app'
const OTHER = 'repo-1::/repo/other'
const key = (...items: string[]) => JSON.stringify(items)
const json = (value: unknown) => JSON.stringify(value)

/** A terminal tab running an agent: Orca keeps its session in the tab's vault title. */
const terminalChat = (id: string, sessionId: string, worktreeId = APP) => ({
  id,
  worktreeId,
  contentType: 'terminal',
  label: 'stale label',
  customLabel: null,
  aiVaultTitle: { agent: 'claude', sessionId, title: `Chat ${sessionId}`, kind: 'named' }
})

/** A structured chat tab: its session is the tab's entity, and it has no vault title. */
const structuredChat = (sessionId: string, worktreeId = APP) => ({
  id: `structured-agent-session-${sessionId}`,
  entityId: sessionId,
  worktreeId,
  contentType: 'agent-session',
  agentSessionAgent: 'claude',
  label: 'Claude Chat',
  customLabel: null
})

/** The parts Orca saves for one focused worktree whose single tab group shows `front`. */
function layout(front: string, tabs: unknown[], worktree = APP): SessionPart[] {
  return [
    { key: key('activeWorktreeId'), payload: json(worktree) },
    { key: key('activeGroupIdByWorktree', worktree), payload: json('g-1') },
    { key: key('tabGroups', worktree), payload: json([{ id: 'g-1', worktreeId: worktree, activeTabId: front }]) },
    { key: key('unifiedTabs', worktree), payload: json(tabs) }
  ]
}

test("names the chat of the active worktree's front tab, with its name and agent", () => {
  assert.deepEqual(activeTabOf(layout('t-2', [terminalChat('t-1', 's-1'), terminalChat('t-2', 's-2')])), {
    tabId: 't-2',
    worktreeId: APP,
    sessionId: 's-2',
    title: 'Chat s-2',
    agent: 'claude'
  })
})

test('reads a structured chat tab, whose session is the tab entity', () => {
  const chat = structuredChat('s-9')
  assert.deepEqual(activeTabOf(layout(chat.id, [terminalChat('t-1', 's-1'), chat])), {
    tabId: chat.id,
    worktreeId: APP,
    sessionId: 's-9',
    title: 'Claude Chat',
    agent: 'claude'
  })
})

test("the worktree's tab group wins over the last terminal tab focused elsewhere", () => {
  const parts = [
    ...layout('t-2', [terminalChat('t-1', 's-1'), terminalChat('t-2', 's-2')]),
    { key: key('activeTabId'), payload: json('t-other') },
    { key: key('unifiedTabs', OTHER), payload: json([terminalChat('t-other', 's-other', OTHER)]) }
  ]
  assert.equal(activeTabOf(parts)?.sessionId, 's-2')
})

test('picks the active group among several, and the only group when none is named', () => {
  const tabs = [terminalChat('t-1', 's-1'), terminalChat('t-2', 's-2')]
  const groups = { key: key('tabGroups', APP), payload: json([{ id: 'g-1', activeTabId: 't-1' }, { id: 'g-2', activeTabId: 't-2' }]) }
  const base = [{ key: key('activeWorktreeId'), payload: json(APP) }, groups, { key: key('unifiedTabs', APP), payload: json(tabs) }]
  assert.equal(activeTabOf([...base, { key: key('activeGroupIdByWorktree', APP), payload: json('g-2') }])?.sessionId, 's-2')
  // Several groups and none named: the last terminal tab stands in.
  assert.equal(activeTabOf([...base, { key: key('activeTabId'), payload: json('t-1') }])?.sessionId, 's-1')
  assert.equal(activeTabOf(base), null)
  // One group and none named: it is the one.
  const single = { key: key('tabGroups', APP), payload: json([{ id: 'g-9', activeTabId: 't-2' }]) }
  assert.equal(activeTabOf([base[0], single, base[2]])?.sessionId, 's-2')
})

test('falls back to the last terminal tab when no worktree is active, looking in every list', () => {
  const parts = [
    { key: key('activeTabId'), payload: json('t-2') },
    { key: key('unifiedTabs', APP), payload: json([terminalChat('t-1', 's-1')]) },
    { key: key('unifiedTabs', OTHER), payload: json([terminalChat('t-2', 's-2', OTHER)]) }
  ]
  assert.deepEqual(activeTabOf(parts)?.worktreeId, OTHER)
})

test('names a tab by its custom name first, then its chat title, then its label', () => {
  const custom = { ...terminalChat('t-1', 's-1'), customLabel: 'Release notes' }
  assert.equal(activeTabOf(layout('t-1', [custom]))?.title, 'Release notes')
  const plain = { id: 't-1', worktreeId: APP, contentType: 'terminal', label: 'zsh' }
  assert.deepEqual(activeTabOf(layout('t-1', [plain])), { tabId: 't-1', worktreeId: APP, sessionId: null, title: 'zsh', agent: null })
})

test('reports no session for a tab that shows no chat, and no tab when it cannot find one', () => {
  // An editor or browser tab can carry an empty session or worktree.
  const empty = { id: 't-1', worktreeId: '', aiVaultTitle: { sessionId: '' } }
  assert.deepEqual(activeTabOf(layout('t-1', [empty])), { tabId: 't-1', worktreeId: null, sessionId: null, title: null, agent: null })
  // A structured chat without its entity shows no session either.
  assert.equal(activeTabOf(layout('s', [{ id: 's', contentType: 'agent-session', worktreeId: APP }]))?.sessionId, null)
  // Nothing saved, no front tab, a front tab id that is not text, or a tab closing.
  assert.equal(activeTabOf([]), null)
  assert.equal(activeTabOf(layout('', [terminalChat('t-1', 's-1')])), null)
  assert.equal(activeTabOf([{ key: key('activeTabId'), payload: '42' }]), null)
  assert.equal(activeTabOf(layout('t-gone', [terminalChat('t-1', 's-1')])), null)
})

test('skips parts it cannot parse and keeps looking in the others', () => {
  const parts = [
    { key: key('activeTabId'), payload: json('t-1') },
    { key: 'not json', payload: json([terminalChat('t-1', 's-wrong')]) },
    { key: '{"a":1}', payload: json([terminalChat('t-1', 's-wrong')]) },
    { key: key('unifiedTabs', 'a'), payload: '{not json' },
    { key: key('unifiedTabs', 'b'), payload: '{"id":"t-1"}' },
    { key: key('unifiedTabs', 'c'), payload: json([null, 'x', terminalChat('t-1', 's-1')]) },
    // A part with another name is never read as a tab list.
    { key: key('tabsByWorktree', 'a'), payload: json([terminalChat('t-1', 's-wrong')]) }
  ]
  assert.equal(activeTabOf(parts)?.sessionId, 's-1')
  assert.equal(activeTabOf([{ key: key('activeTabId'), payload: 'oops' }]), null)
  // A tab group list that is not a list leaves the last terminal tab to decide.
  const broken = [...layout('t-1', [terminalChat('t-1', 's-1')]).slice(0, 2), { key: key('tabGroups', APP), payload: '{}' }]
  assert.equal(activeTabOf(broken), null)
})

test("finds the active profile's state file, and refuses an index that names none or leaves the folder", async () => {
  const root = await mkdtemp(join(tmpdir(), 'wgs-profile-'))
  try {
    const index = (body: string) => writeFile(join(root, 'orca-profile-index.json'), body)
    assert.equal(await profileStatePath(root), null)
    await index('{"activeProfileId":"work"}')
    assert.equal(await profileStatePath(root), join(root, 'profiles', 'work', 'profile-state.db'))
    for (const bad of ['{', '[]', '{}', '{"activeProfileId":""}', '{"activeProfileId":7}', '{"activeProfileId":"../x"}', '{"activeProfileId":".."}', '{"activeProfileId":"a/b"}']) {
      await index(bad)
      assert.equal(await profileStatePath(root), null, bad)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** A user data folder with a profile index and a state database shaped like Orca's. */
async function makeOrcaData(profile = 'personal') {
  const root = await mkdtemp(join(tmpdir(), 'wgs-orca-'))
  const addProfile = async (id: string) => {
    await mkdir(join(root, 'profiles', id), { recursive: true })
    const file = join(root, 'profiles', id, 'profile-state.db')
    const db = new DatabaseSync(file)
    db.exec(`create table profile_state_document_parts (
      domain text not null, part_key text not null, ordinal integer not null, payload text not null,
      content_hash text not null, primary key (domain, part_key))`)
    const put = (domain: string, partKey: string, payload: string) =>
      db.prepare(`insert or replace into profile_state_document_parts values (?, ?, 0, ?, '')`).run(domain, partKey, payload)
    const show = (parts: SessionPart[]) => parts.forEach((p) => put('workspaceSession', p.key, p.payload))
    return { file, db, put, show }
  }
  const useProfile = (id: string) => writeFile(join(root, 'orca-profile-index.json'), json({ activeProfileId: id }))
  await useProfile(profile)
  return { root, useProfile, addProfile, ...(await addProfile(profile)) }
}

test("reads the tab in front from a real state file, and only Orca's session parts", async () => {
  const orca = await makeOrcaData()
  try {
    orca.show(layout('t-1', [terminalChat('t-1', 's-1')]))
    orca.put('workspaceSession', key('tabsByWorktree', APP), '[]')
    orca.put('workspaceSession', key('activeTabIdByWorktree', APP), json('t-x'))
    // Another domain holding the same keys is not the tab state.
    orca.put('otherDomain', key('activeWorktreeId'), json(OTHER))

    const parts = await readSessionParts(orca.file)
    assert.deepEqual(
      parts.map((p) => p.key).sort(),
      [key('activeGroupIdByWorktree', APP), key('activeWorktreeId'), key('tabGroups', APP), key('unifiedTabs', APP)]
    )

    const source = orcaActiveTabSource(orca.root)!
    assert.equal((await source.read())?.sessionId, 's-1')
    const before = await source.stamp()
    orca.show(layout('t-2', [terminalChat('t-1', 's-1'), terminalChat('t-2', 's-2')]))
    assert.notEqual(await source.stamp(), before)
    assert.equal((await source.read())?.sessionId, 's-2')
  } finally {
    orca.db.close()
    await rm(orca.root, { recursive: true, force: true })
  }
})

test('follows a switch to another Orca profile without a restart', async () => {
  const orca = await makeOrcaData('personal')
  const work = await orca.addProfile('work')
  try {
    orca.show(layout('t-1', [terminalChat('t-1', 's-personal')]))
    work.show(layout('t-1', [terminalChat('t-1', 's-work')]))
    const source = orcaActiveTabSource(orca.root)!
    assert.equal((await source.read())?.sessionId, 's-personal')
    const before = await source.stamp()
    await orca.useProfile('work')
    assert.notEqual(await source.stamp(), before)
    assert.equal((await source.read())?.sessionId, 's-work')
  } finally {
    orca.db.close()
    work.db.close()
    await rm(orca.root, { recursive: true, force: true })
  }
})

test("never changes Orca's state file: writes are refused and reading leaves its bytes as they were", async () => {
  const orca = await makeOrcaData()
  try {
    orca.show(layout('t-1', [terminalChat('t-1', 's-1')]))
    orca.db.close()
    const before = await readFile(orca.file, 'utf8')

    const db = await openReadOnly(orca.file)
    try {
      assert.throws(() => db.prepare(`delete from profile_state_document_parts`).run())
      assert.throws(() => db.exec(`update profile_state_document_parts set payload = '"t-x"'`))
      assert.throws(() => db.exec('create table plugin_table (x)'))
      // The guard cannot be turned off from this connection's own open either.
      assert.throws(() => {
        db.exec('PRAGMA query_only = OFF')
        db.exec(`delete from profile_state_document_parts`)
      })
    } finally {
      db.close()
    }
    const source = orcaActiveTabSource(orca.root)!
    for (let i = 0; i < 5; i++) await source.read()
    assert.equal(await readFile(orca.file, 'utf8'), before)
    assert.equal((await readSessionParts(orca.file)).length, 4)
  } finally {
    await rm(orca.root, { recursive: true, force: true })
  }
})

test('has no source without a user data folder, and fails a read while no profile is named', async () => {
  assert.equal(orcaActiveTabSource(undefined), null)
  assert.equal(orcaActiveTabSource(''), null)
  const root = await mkdtemp(join(tmpdir(), 'wgs-empty-'))
  try {
    const source = orcaActiveTabSource(root)!
    assert.equal(await source.stamp(), 'none')
    await assert.rejects(source.read(), /names no profile/)
    // The index appears later (a first launch): the next read finds it, without a restart.
    await writeFile(join(root, 'orca-profile-index.json'), json({ activeProfileId: 'p' }))
    await mkdir(join(root, 'profiles', 'p'), { recursive: true })
    const db = new DatabaseSync(join(root, 'profiles', 'p', 'profile-state.db'))
    db.exec(`create table profile_state_document_parts (domain text, part_key text, ordinal integer, payload text, content_hash text)`)
    for (const p of layout('t-1', [terminalChat('t-1', 's-1')])) {
      db.prepare(`insert into profile_state_document_parts values ('workspaceSession', ?, 0, ?, '')`).run(p.key, p.payload)
    }
    db.close()
    assert.equal((await source.read())?.sessionId, 's-1')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fails a read of a file that is not a state database, so the panel falls back', async () => {
  const orca = await makeOrcaData()
  try {
    orca.db.close()
    await writeFile(orca.file, 'not a database')
    await assert.rejects(orcaActiveTabSource(orca.root)!.read())
  } finally {
    await rm(orca.root, { recursive: true, force: true })
  }
})

/** A source whose stamp, tab and failure the test sets, counting reads. */
function fakeSource(tab: ActiveTab | null) {
  const state = { stamp: 'a', tab, fail: null as string | null, reads: 0 }
  const source: ActiveTabSource = {
    stamp: async () => state.stamp,
    read: async () => {
      state.reads++
      if (state.fail) throw new Error(state.fail)
      return state.tab
    }
  }
  return { state, source }
}

const tab = (id: string, sessionId: string | null): ActiveTab => ({ tabId: id, worktreeId: APP, sessionId, title: null, agent: null })

test('reports the first tab, then only real changes, reading when the stamp moves or the recheck is due', async () => {
  const { state, source } = fakeSource(tab('t-1', 's-1'))
  let now = 0
  const seen: (ActiveTab | null)[] = []
  const logs: string[] = []
  const watcher = new ActiveTabWatcher(source, () => seen.push(watcher.tab), (m) => logs.push(m), () => now)
  assert.equal(watcher.working, false)

  assert.equal(await watcher.check(), POLL_MS)
  assert.deepEqual(seen, [tab('t-1', 's-1')])
  assert.equal(watcher.working, true)

  // Same stamp, recheck not due: no read.
  now = 100
  await watcher.check()
  assert.equal(state.reads, 1)
  // The stamp moved but the tab did not (another part of the session was saved): read, no report.
  state.stamp = 'b'
  await watcher.check()
  assert.equal(state.reads, 2)
  assert.equal(seen.length, 1)
  // Another tab: one report.
  state.stamp = 'c'
  state.tab = tab('t-2', 's-2')
  await watcher.check()
  assert.deepEqual(seen.at(-1), tab('t-2', 's-2'))
  // Same stamp, but the recheck is due: read anyway and catch a write the stamp missed.
  state.tab = tab('t-3', null)
  now += RECHECK_MS
  await watcher.check()
  assert.deepEqual(seen.at(-1), tab('t-3', null))
  // No tab in front is a change too.
  state.stamp = 'd'
  state.tab = null
  await watcher.check()
  assert.equal(seen.at(-1), null)
  assert.equal(seen.length, 4)
  assert.deepEqual(logs, [])
})

test('keeps the last tab through failed reads, logs once, and reports when reading stops and works again', async () => {
  const { state, source } = fakeSource(tab('t-1', 's-1'))
  let reports = 0
  const logs: string[] = []
  const watcher = new ActiveTabWatcher(source, () => reports++, (m) => logs.push(m), () => 0)
  await watcher.check()
  assert.equal(reports, 1)

  state.stamp = 'b'
  state.fail = 'database is locked'
  assert.equal(await watcher.check(), RETRY_MS)
  assert.equal(await watcher.check(), RETRY_MS)
  assert.equal(watcher.working, false)
  assert.deepEqual(watcher.tab, tab('t-1', 's-1'))
  // One log and one report for the whole run of failures.
  assert.equal(logs.length, 1)
  assert.match(logs[0], /database is locked/)
  assert.equal(reports, 2)

  state.fail = null
  assert.equal(await watcher.check(), POLL_MS)
  assert.equal(watcher.working, true)
  assert.equal(reports, 3)
  assert.match(logs.at(-1)!, /works again/)
})

test('never reports a source that has not worked yet, and stops polling when disposed', async () => {
  const { state, source } = fakeSource(null)
  state.fail = 'no such table'
  let reports = 0
  const watcher = new ActiveTabWatcher(source, () => reports++, () => undefined)
  await watcher.start()
  // start() is idempotent and resolves after the first read.
  await watcher.start()
  assert.equal(state.reads, 1)
  assert.equal(reports, 0)
  assert.equal(watcher.working, false)
  watcher.dispose()
  await new Promise((resolve) => setTimeout(resolve, RETRY_MS + 200))
  assert.equal(state.reads, 1)
})
