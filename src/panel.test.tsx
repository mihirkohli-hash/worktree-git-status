// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import { avatarTone, type FileChange, type GitStatus, type PrSummary, type PullRequestInfo, type PullRequestState, type WorktreeView } from './model'
import * as panel from './panel'

function git(overrides: Partial<GitStatus>): GitStatus {
  return {
    branch: 'main',
    head: 'abc1234',
    upstream: null,
    ahead: 0,
    behind: 0,
    conflicted: [],
    staged: [],
    unstaged: [],
    untracked: [],
    truncated: 0,
    remote: 'origin',
    commitsBase: null,
    commits: [],
    ...overrides
  }
}

function change(path: string, code: string, added: number | null, deleted: number | null): FileChange {
  return { path, origPath: null, code, added, deleted }
}

function worktree(overrides: Partial<WorktreeView>): WorktreeView {
  return {
    workspaceId: 'wt',
    name: 'wt',
    project: 'web',
    projectId: 'p-web',
    path: '/repo/wt',
    git: git({}),
    gitError: null,
    agents: [],
    updatedAt: 1000,
    ...overrides
  }
}

const clean = worktree({ workspaceId: 'wt-clean', name: 'clean-one' })
const busy = worktree({
  workspaceId: 'wt-busy',
  name: 'login-fix',
  path: '/repo/login-fix',
  git: git({
    branch: 'login-fix',
    upstream: 'origin/login-fix',
    ahead: 1,
    staged: [change('src/auth.ts', 'M', 3, 1)],
    unstaged: [change('src/auth.ts', 'M', 2, 1)],
    untracked: [change('notes.md', '?', 8, 0)],
    commitsBase: 'origin/login-fix',
    commits: [{ sha: 'def5678', subject: 'Fix the login redirect', at: 900 }]
  }),
  agents: [{ terminalId: 't1', title: 'Claude', agent: 'claude', state: 'blocked', since: 500 }]
})
// A worktree of another repository: never offered beside a chat in `web`.
const billing = worktree({ workspaceId: 'wt-billing', name: 'billing', projectId: 'p-api', path: '/api/billing' })

const reviewWanted: PullRequestInfo = {
  number: 12,
  title: 'Fix the login redirect',
  url: 'https://github.com/acme/web/pull/12',
  state: 'OPEN',
  isDraft: false,
  baseRefName: 'main',
  headRefName: 'login-fix',
  headOid: null,
  author: 'ada',
  createdAt: 0,
  body: '',
  additions: 0,
  deletions: 0,
  changedFiles: 0,
  labels: [],
  assignees: [],
  reviewers: [],
  prCommits: [],
  files: [],
  commitCount: 1,
  reviewDecision: 'REVIEW_REQUIRED',
  approvals: 0,
  changesRequested: 0,
  pendingReviewers: 2,
  checks: { successful: 4, failed: 0, pending: 1, skipped: 0, failedNames: [] },
  mergeState: 'BLOCKED',
  mergeable: 'MERGEABLE',
  autoMerge: false,
  autoMergeMethod: 'merge',
  behindBy: null,
  checkList: [],
  reviews: [],
  comments: [],
  threads: [],
  bots: [],
  viewer: null
}

const prOf: Record<string, PullRequestInfo | null> = { 'wt-busy': reviewWanted, 'wt-clean': null }

function focusOn(view: TestPanel, path: string) {
  return view.emit('workspace.changed', {
    context: { workspaceId: `repo-1::${path}`, branch: 'main', displayName: 'x', terminals: [] }
  })
}

function byKey(view: TestPanel, key: string) {
  // The test kit puts an element's `key` at the end of its `path`: "#2.file:..." or "#3/graph:...".
  const found = view
    .findAll({ type: 'Collapsible' })
    .find((c) => c.path.endsWith(`.${key}`) || c.path.endsWith(`/${key}`))
  if (!found) throw new Error(`no element keyed ${key}`)
  return found
}

/** A merge-box row, a colored box holding its title and detail. */
function mergeRow(view: TestPanel, title: string) {
  return view.findAll({ type: 'Box' }).find((box) => box.text.includes(title) && !/tile:|header:|comment:/.test(box.path))
}

function optionLabels(view: TestPanel): string[] {
  const options = view.find({ type: 'Select', label: 'Worktree' })?.props.options as { label: string }[] | undefined
  return (options ?? []).map((o) => o.label)
}

test("shows only the current chat's worktree, with its pull request like GitHub's merge box", async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': ({ workspaceId }): PullRequestState => {
        asked.push(workspaceId)
        return { pr: prOf[workspaceId] ?? null, error: null, fetchedAt: 2000 }
      }
    },
    results: { 'shell.openExternal': { opened: true } }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // Only worktrees of the chat's repository are offered; the chat's own comes first.
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'clean-one'])
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-busy')
  assert.ok(view.find({ type: 'Text', text: "This chat's worktree · 1 more in web" }))

  assert.ok(view.find({ type: 'Heading', text: 'Fix the login redirect #12' }))
  assert.ok(mergeRow(view, 'Review required')?.text.includes('2 pending reviews'))
  assert.equal(mergeRow(view, 'Review required')?.props.border, 'danger')
  assert.ok(mergeRow(view, "Some checks haven't completed yet"))
  assert.ok(mergeRow(view, 'Merging is blocked'))
  await view.press({ type: 'Button', text: 'Open on GitHub' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [{ url: 'https://github.com/acme/web/pull/12' }])

  // Switch to the other worktree of the repository, then back.
  await view.select({ type: 'Select', label: 'Worktree' }, 'wt-clean')
  assert.deepEqual(asked, ['wt-busy', 'wt-clean'])
  assert.ok(view.find({ type: 'Badge', text: 'No pull request' }))
  assert.ok(view.find({ type: 'Text', text: 'Another worktree of this project' }))
  await view.press({ type: 'Button', text: "Back to this chat's" })
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-busy')

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('updates the branch and turns on auto-merge on GitHub only after a confirm', async () => {
  const behind: PullRequestInfo = { ...reviewWanted, behindBy: 3, approvals: 1 }
  const updates: unknown[] = []
  const autoMerges: unknown[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: behind, error: null, fetchedAt: 2000 }),
      'pr.updateBranch': (input) => {
        updates.push(input)
        return { pr: { ...behind, behindBy: 0, approvals: 0 }, error: null, fetchedAt: 3000 }
      },
      'pr.autoMerge': (input) => {
        autoMerges.push(input)
        return { pr: { ...behind, behindBy: 0, autoMerge: true }, error: null, fetchedAt: 4000 }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // Pressing it only asks; the warning names the approval it would dismiss.
  await view.press({ type: 'Button', text: 'Update branch' })
  const ask = view.find({ type: 'Callout', label: 'Update this branch from main?' })
  assert.ok(ask?.text.includes('This dismisses the 1 approval on this pull request'), ask?.text)
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(view.find({ type: 'Callout', label: 'Update this branch from main?' }), null)
  assert.deepEqual(updates, [])

  await view.press({ type: 'Button', text: 'Update branch' })
  const confirmButtons = view.findAll({ type: 'Button', text: 'Update branch' })
  await view.press(confirmButtons[confirmButtons.length - 1])
  assert.deepEqual(updates, [{ workspaceId: 'wt-busy', number: 12 }])
  // GitHub now reports it current, so the button is gone.
  assert.equal(view.find({ type: 'Button', text: 'Update branch' }), null)

  await view.press({ type: 'Button', text: 'Enable auto-merge' })
  assert.ok(view.find({ type: 'Callout', label: 'Turn on auto-merge?' }))
  const enable = view.findAll({ type: 'Button', text: 'Enable auto-merge' })
  await view.press(enable[enable.length - 1])
  assert.deepEqual(autoMerges, [{ workspaceId: 'wt-busy', number: 12, enable: true }])
  assert.ok(view.find({ type: 'Button', text: 'Disable auto-merge' }))
  assert.ok(mergeRow(view, 'Auto-merge is on'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows why GitHub refused an action', async () => {
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: reviewWanted, error: null, fetchedAt: 2000 }),
      'pr.autoMerge': () => {
        throw new Error('Auto merge is not allowed for this repository')
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  await view.press({ type: 'Button', text: 'Enable auto-merge' })
  const enable = view.findAll({ type: 'Button', text: 'Enable auto-merge' })
  await view.press(enable[enable.length - 1])
  assert.ok(view.find({ type: 'Callout', label: 'GitHub refused it' })?.text.includes('not allowed'))
  await view.unmount()
})

test('stages, unstages, discards after a confirm, commits, and pushes after a confirm', async () => {
  const calls: { name: string; input: unknown }[] = []
  const record = <T,>(name: string, answer: T) => (input: unknown): T => {
    calls.push({ name, input })
    return answer
  }
  let prReads = 0
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => {
        prReads++
        return { pr: { ...reviewWanted, approvals: 1 }, error: null, fetchedAt: 2000 }
      },
      'file.diff': () => ({ diff: '@@ -0,0 +1 @@\n+draft\n', truncated: false }),
      'git.stage': record('git.stage', { ok: true as const }),
      'git.unstage': record('git.unstage', { ok: true as const }),
      'git.discard': record('git.discard', { ok: true as const }),
      'git.commit': record('git.commit', { summary: '[login-fix abc] fix redirect' }),
      'git.push': record('git.push', { ok: true as const })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  await view.select({ type: 'Tabs' }, 'local')

  await view.toggle(byKey(view, 'file:wt-busy|untracked|notes.md'))
  await view.press({ type: 'Button', text: /^Stage$/ })
  await view.press({ type: 'Button', text: /^Discard$/ })
  assert.ok(view.find({ type: 'Callout', label: 'Discard changes to notes.md?' })?.text.includes('cannot be undone'))
  const discard = view.findAll({ type: 'Button', text: /^Discard$/ })
  await view.press(discard[discard.length - 1])

  await view.toggle(byKey(view, 'file:wt-busy|staged|src/auth.ts'))
  await view.press({ type: 'Button', text: /^Unstage$/ })
  await view.press({ type: 'Button', text: 'Unstage all' })

  await view.type({ type: 'Textarea', label: 'Commit message' }, 'fix redirect')
  await view.press({ type: 'Button', text: 'Commit 1 staged file' })
  assert.equal(view.find({ type: 'Textarea', label: 'Commit message' })?.props.value, '')

  // Pushing asks first and names the approval the push dismisses.
  await view.press({ type: 'Button', text: 'Push 1 commit' })
  assert.ok(view.find({ type: 'Callout', label: 'Push 1 commit to origin?' })?.text.includes('dismisses the 1 approval'))
  const push = view.findAll({ type: 'Button', text: 'Push 1 commit' })
  const readsBefore = prReads
  await view.press(push[push.length - 1])

  assert.deepEqual(calls, [
    { name: 'git.stage', input: { workspaceId: 'wt-busy', paths: ['notes.md'] } },
    { name: 'git.discard', input: { workspaceId: 'wt-busy', path: 'notes.md', untracked: true } },
    { name: 'git.unstage', input: { workspaceId: 'wt-busy', paths: ['src/auth.ts'] } },
    { name: 'git.unstage', input: { workspaceId: 'wt-busy', paths: ['src/auth.ts'] } },
    { name: 'git.commit', input: { workspaceId: 'wt-busy', message: 'fix redirect' } },
    { name: 'git.push', input: { workspaceId: 'wt-busy' } }
  ])
  // The push re-reads the pull request.
  assert.equal(prReads, readsBefore + 1)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test("shows git's output when it refuses a change", async () => {
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'git.commit': () => {
        throw new Error('ruff format failed: 1 file would be reformatted')
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  await view.type({ type: 'Textarea', label: 'Commit message' }, 'wip')
  await view.press({ type: 'Button', text: 'Commit 1 staged file' })
  assert.ok(view.find({ type: 'Callout', label: 'git refused it' }))
  assert.equal(view.find({ type: 'CodeView', label: 'git output' })?.props.code, 'ruff format failed: 1 file would be reformatted')
  // The draft stays so it can be committed again after the fix.
  assert.equal(view.find({ type: 'Textarea', label: 'Commit message' })?.props.value, 'wip')
  await view.unmount()
})

test('draws the commit graph and opens a commit to its diff', async () => {
  const shown: string[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'git.graph': () => ({
        text: '* def5678 Fix the login redirect · Ada (HEAD -> login-fix)\n* 1111111 Start · Ada (origin/main)',
        commits: [
          { sha: 'def5678', subject: 'Fix the login redirect', author: 'Ada', at: 900, refs: 'HEAD -> login-fix' },
          { sha: '1111111', subject: 'Start', author: 'Ada', at: 800, refs: 'origin/main' }
        ],
        base: 'origin/main'
      }),
      'git.show': ({ sha }) => {
        shown.push(sha)
        return { diff: `commit ${sha}\n+changed\n`, truncated: false }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  await view.select({ type: 'Tabs' }, 'commits')
  await view.toggle(byKey(view, 'graph:wt-busy'))
  assert.ok(view.find({ type: 'CodeView', label: 'Commit graph' })?.props.code?.toString().startsWith('* def5678'))
  await view.select({ type: 'Select', label: 'Show a commit' }, '1111111')
  assert.equal(view.find({ type: 'CodeView', label: 'Commit 1111111' })?.props.code, 'commit 1111111\n+changed\n')

  // A commit in "Commits not on ..." opens in place to its diff.
  await view.toggle(byKey(view, 'commit:wt-busy|def5678'))
  assert.deepEqual(shown, ['1111111', 'def5678'])
  assert.equal(
    view.findAll({ type: 'CodeView', label: 'Commit def5678' }).at(-1)?.props.code,
    'commit def5678\n+changed\n'
  )
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('groups checks by result with links to their logs, and lists reviews and comments in order', async () => {
  const detailed: PullRequestInfo = {
    ...reviewWanted,
    checkList: [
      { name: 'CI / lint', outcome: 'failed', url: 'https://github.com/acme/web/runs/2' },
      { name: 'ci/preview', outcome: 'pending', url: null }
    ],
    reviews: [{ id: null, author: 'ada', state: 'CHANGES_REQUESTED', at: 1000, body: 'Please add a **test**.' }],
    comments: [{ author: 'grace', at: 900, body: 'Deployed to preview.' }]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: detailed, error: null, fetchedAt: 2000 })
    },
    results: { 'shell.openExternal': { opened: true } }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  await view.select({ type: 'Tabs' }, 'checks')
  // Failing and running groups start open; passed and skipped start closed.
  assert.equal(view.find({ type: 'Collapsible', label: 'Failing (1)' })?.props.defaultOpen, true)
  assert.ok(view.find({ type: 'ListItem', label: 'CI / lint' })?.text.includes('Failing · open log'))
  assert.equal(view.find({ type: 'ListItem', label: 'ci/preview' })?.disabled, true)
  await view.press({ type: 'ListItem', label: 'CI / lint' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [{ url: 'https://github.com/acme/web/runs/2' }])

  // As on GitHub: the description, then reviews and comments oldest first, each shown open, and
  // last the merge status and the comment box.
  await view.select({ type: 'Tabs' }, 'conversation')
  const drawn = JSON.stringify(view.tree())
  const order = [
    '_No description provided._',
    'Deployed to preview.',
    'Please add a **test**.',
    'Merge status',
    'Leave a comment on the pull request'
  ].map((text) => drawn.indexOf(JSON.stringify(text)))
  assert.ok(order.every((place, i) => place >= 0 && (i === 0 || place > order[i - 1])), JSON.stringify(order))
  // A review reads as a line saying what the reviewer did; a comment, as "commented".
  const said = view.findAll({ type: 'Text' })
  assert.ok(said.some((t) => t.text === 'requested changes' && /timeline:wt-busy:review:ada/.test(t.path)))
  assert.ok(said.some((t) => t.text === 'commented' && /timeline:wt-busy:comment:grace/.test(t.path)))
  const bodies = view.findAll({ type: 'Markdown' }).map((m) => m.props.content)
  assert.ok(bodies.includes('Please add a **test**.') && bodies.includes('Deployed to preview.'), JSON.stringify(bodies))
  // The PR's author is tagged, as GitHub tags the description and their comments.
  assert.ok(view.findAll({ type: 'Badge', text: 'Author' }).some((b) => /description:wt-busy/.test(b.path)))
  assert.ok(view.findAll({ type: 'Markdown' }).some((m) => m.props.content === '_No description provided._'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test("filters worktrees by project, starting with the chat's own", async () => {
  const api2 = worktree({ workspaceId: 'wt-api2', name: 'invoices', project: 'api', projectId: 'p-api', path: '/api/invoices' })
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, { ...billing, project: 'api' }, api2] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  const projectSelect = () => view.find({ type: 'Select', label: 'Project' })
  const labels = (target: { type: string; label: string }) =>
    ((view.find(target)?.props.options as { label: string }[] | undefined) ?? []).map((o) => o.label)
  assert.equal(projectSelect()?.props.value, 'p-web')
  assert.deepEqual(labels({ type: 'Select', label: 'Project' }), ['All projects (4)', 'api (2)', 'web (2) · this chat'])
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'clean-one'])

  // Another project: its worktrees only, and the busiest one is shown.
  await view.select({ type: 'Select', label: 'Project' }, 'p-api')
  assert.deepEqual(optionLabels(view).sort(), ['billing', 'invoices'])
  assert.ok(view.find({ type: 'Text', text: 'A worktree of api' }))

  await view.select({ type: 'Select', label: 'Project' }, '*')
  assert.equal(optionLabels(view).length, 4)
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-busy')

  await view.select({ type: 'Select', label: 'Project' }, 'p-api')
  await view.press({ type: 'Button', text: "Back to this chat's" })
  assert.equal(projectSelect()?.props.value, 'p-web')
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-busy')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test("lists only the chat's worktrees and stacked PRs, with a switch to every pull request", async () => {
  const overviewAsks: string[][] = []
  const chats = [
    { sessionId: 's-fix', title: 'Fix login', agent: 'claude', since: 900 },
    { sessionId: 's-bot', title: 'PR Reviewer', agent: 'claude', since: 500 }
  ]
  let links = { chat: ['wt-busy', 'wt-billing'], stacked: ['wt-clean'], sessions: 1, chats, sessionId: 's-fix' as string | null }
  const sessionAsks: (string | null | undefined)[] = []
  const chatAsks: (string | null)[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing, worktree({ workspaceId: 'wt-other', name: 'other', path: '/repo/other' })] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': ({ workspaceId, sessionId }) => {
        chatAsks.push(workspaceId)
        sessionAsks.push(sessionId)
        return links
      },
      'pr.overview': ({ workspaceIds }) => {
        overviewAsks.push(workspaceIds)
        return { items: [] }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // This chat by default: its own worktree, the one it named, then the stacked one; nothing else.
  assert.equal(chatAsks.at(-1), 'repo-1::/repo/login-fix')
  // The chosen option is filled in the light accent with a check, the other is plain.
  const chosen = view.find({ type: 'Button', text: 'This chat 3' })
  assert.deepEqual([chosen?.props.variant, chosen?.props.tone, chosen?.props.icon], ['solid', 'accent', 'check'])
  assert.deepEqual(
    [view.find({ type: 'Button', text: 'All pull requests' })?.props.variant, view.find({ type: 'Button', text: 'All pull requests' })?.props.icon],
    ['ghost', undefined]
  )
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing', 'clean-one (stacked)'])
  assert.ok(view.find({ type: 'Text', text: '2 worktrees this chat works in · 1 stacked on or under them' }))
  // Chat scope lists the chat's worktrees across projects, so the project filter is hidden.
  assert.equal(view.find({ type: 'Select', label: 'Project' }), null)
  assert.deepEqual(overviewAsks.at(-1), ['wt-busy', 'wt-billing', 'wt-clean'])

  await view.select({ type: 'Select', label: 'Worktree' }, 'wt-clean')
  assert.ok(view.find({ type: 'Text', text: 'Stacked on or under a worktree of this chat' }))

  // Several chats share the workspace: one line names the chat followed, and opens the choices.
  assert.equal(view.find({ type: 'RadioGroup', label: 'Chat to follow' }), null)
  await view.press({ type: 'Button', text: 'Fix login' })
  const chatPick = view.find({ type: 'RadioGroup', label: 'Chat to follow' })
  assert.equal(chatPick?.props.value, 's-fix')
  assert.deepEqual(
    (chatPick?.props.options as { label: string }[]).map((o) => o.label),
    ['Fix login', 'PR Reviewer', 'All 2 chats here']
  )
  links = { ...links, sessionId: '*' }
  await view.select({ type: 'RadioGroup', label: 'Chat to follow' }, '*')
  assert.equal(sessionAsks.at(-1), '*')
  // Picking closes the choices, and the line names the new choice.
  assert.equal(view.find({ type: 'RadioGroup', label: 'Chat to follow' }), null)
  assert.ok(view.find({ type: 'Button', text: 'All 2 chats here' }))
  assert.ok(view.find({ type: 'Text', text: '2 worktrees these chats work in · 1 stacked on or under them' }))

  // All pull requests: every worktree again, with the project filter.
  await view.press({ type: 'Button', text: 'All pull requests' })
  assert.equal(view.find({ type: 'Button', text: 'All pull requests' })?.props.tone, 'accent')
  assert.ok(view.find({ type: 'Select', label: 'Project' }))
  assert.equal(view.find({ type: 'Text', text: /this chat works in/ }), null)
  assert.equal(view.find({ type: 'Text', text: 'Following' }), null)

  // Back to this chat, for a chat that has named no worktree yet.
  links = { chat: [], stacked: [], sessions: 1, chats: chats.slice(0, 1), sessionId: 's-fix' }
  await view.emit('workspace.changed', { context: { workspaceId: 'folder-1', branch: '', displayName: 'notes', terminals: [] } })
  await view.press({ type: 'Button', text: 'This chat' })
  assert.equal(chatAsks.at(-1), 'folder-1')
  assert.ok(view.find({ type: 'Callout', label: 'No worktrees for this chat yet' }))
  assert.equal(view.find({ type: 'Select', label: 'Worktree' }), null)
  assert.equal(view.find({ type: 'Heading', text: 'Worktree' }), null)
  await view.press({ type: 'Button', text: 'Show all pull requests' })
  assert.equal(optionLabels(view).length, 4)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test("shows every worktree with a warning when the chat's worktrees cannot be found", async () => {
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': () => {
        throw new Error('orca was not found on PATH.')
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  const warning = view.find({ type: 'Callout', label: "Could not find this chat's worktrees" })
  assert.equal(warning?.props.tone, 'warning')
  assert.ok(warning?.text.includes('orca was not found on PATH. Showing every worktree instead.'), warning?.text)
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'clean-one'])
  await view.unmount()
})

test('starts on every pull request when that was the last choice, and asks for chat worktrees only when shown', async () => {
  let chatAsks = 0
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': () => {
        chatAsks++
        return { chat: ['wt-busy'], stacked: [], sessions: 1, chats: [], sessionId: 's1' }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host, persisted: { plugin: { scope: 'all' } } })
  await focusOn(view, '/repo/login-fix')
  assert.equal(view.find({ type: 'Button', text: 'All pull requests' })?.props.variant, 'solid')
  assert.ok(view.find({ type: 'Select', label: 'Project' }))
  // Every pull request is on screen, so the session search is not run.
  assert.equal(chatAsks, 0)
  await view.press({ type: 'IconButton', label: 'Refresh' })
  assert.equal(chatAsks, 0)
  await view.press({ type: 'Button', text: 'This chat' })
  // A quick answer, then the full one with stacked PRs.
  assert.equal(chatAsks, 2)
  assert.equal(view.find({ type: 'Heading', text: 'login-fix' })?.type, 'Heading')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test("keeps each chat's worktrees apart when focus moves between chats, and drops worktrees that are gone", async () => {
  const other = worktree({ workspaceId: 'wt-other', name: 'other', path: '/repo/other' })
  const none = { chat: [] as string[], stacked: [] as string[] }
  const answers: Record<string, { chat: string[]; stacked: string[] }> = {
    'repo-1::/repo/login-fix': { chat: ['wt-busy', 'wt-removed'], stacked: ['wt-billing'] },
    'repo-1::/repo/other': { chat: ['wt-other', 'wt-clean'], stacked: [] }
  }
  let hold: Promise<void> | null = null
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing, other] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': async ({ workspaceId }) => {
        if (hold) await hold
        return { ...(answers[workspaceId ?? ''] ?? none), sessions: 1, chats: [], sessionId: 's1' }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  // A worktree removed since the chat named it is left out.
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing (stacked)'])
  // A worktree picked here that is not the other chat's falls back to that chat's own.
  await view.select({ type: 'Select', label: 'Worktree' }, 'wt-billing')

  await focusOn(view, '/repo/other')
  assert.deepEqual(optionLabels(view), ['other (this chat)', 'clean-one'])
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-other')

  // Back to the first chat: its list shows at once, while a fresh answer is on its way.
  let release: () => void = () => {}
  hold = new Promise((resolve) => (release = resolve))
  const back = focusOn(view, '/repo/login-fix')
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing (stacked)'])
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-billing')
  release()
  await back
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('follows the chat that starts working in this workspace, lands on its latest worktree, and stays put once pinned', async () => {
  const chats = [
    { sessionId: 's-bea', title: 'Docs update', agent: 'claude', since: 900 },
    { sessionId: 's-bot', title: 'PR Reviewer', agent: 'claude', since: 800 }
  ]
  // Bea named billing last; the reviewer works in clean-one. Both run in login-fix.
  const byChat: Record<string, string[]> = { 's-bea': ['wt-billing', 'wt-busy'], 's-bot': ['wt-clean', 'wt-busy'] }
  const sessionAsks: (string | null | undefined)[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': ({ workspaceId, sessionId }) => {
        sessionAsks.push(sessionId)
        const used = sessionId && byChat[sessionId] ? sessionId : 's-bea'
        return { chat: workspaceId ? byChat[used] : [], stacked: [], sessions: 1, chats, sessionId: used }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  const selected = () => view.find({ type: 'Select', label: 'Worktree' })?.props.value
  // The worktree the chat named last shows first, ahead of the checkout it runs in.
  assert.equal(selected(), 'wt-billing')
  assert.ok(view.find({ type: 'Button', text: 'Docs update' }))
  assert.ok(view.find({ type: 'Text', text: 'follows the chat you message' }))
  assert.ok(view.find({ type: 'Text', text: 'The worktree this chat named last' }))
  assert.equal(view.find({ type: 'Button', text: 'Back to the latest' }), null)
  // The checkout the chat runs in is one pick away, with a way back to the latest.
  await view.select({ type: 'Select', label: 'Worktree' }, 'wt-busy')
  assert.ok(view.find({ type: 'Text', text: 'The checkout this chat runs in' }))
  await view.press({ type: 'Button', text: 'Back to the latest' })
  assert.equal(selected(), 'wt-billing')

  const working = (sessionId: string | undefined, workspaceId = 'repo-1::/repo/login-fix', state: 'working' | 'done' = 'working') =>
    view.emit('agent.status.changed', { workspaceId, paneKey: 'p', state, receivedAt: 1, ...(sessionId ? { sessionId } : {}) })

  // Another workspace's chat, a chat that finished, or no session: nothing moves.
  const asked = sessionAsks.length
  await working('s-bot', 'repo-1::/repo/elsewhere')
  await working('s-bot', 'repo-1::/repo/login-fix', 'done')
  await working(undefined)
  await working('s-bea')
  assert.equal(sessionAsks.length, asked)

  // The reviewer starts working here: the panel follows it, onto its own latest worktree.
  await view.select({ type: 'Select', label: 'Worktree' }, 'wt-busy')
  await working('s-bot')
  assert.equal(sessionAsks.at(-1), 's-bot')
  assert.ok(view.find({ type: 'Button', text: 'PR Reviewer' }))
  assert.equal(selected(), 'wt-clean')

  // Picking a chat by hand pins it; a busy loop no longer takes the panel away.
  await view.press({ type: 'Button', text: 'PR Reviewer' })
  await view.select({ type: 'RadioGroup', label: 'Chat to follow' }, 's-bea')
  assert.equal(selected(), 'wt-billing')
  assert.ok(view.find({ type: 'Button', text: 'Unpin' }))
  const pinnedAsks = sessionAsks.length
  await working('s-bot')
  assert.equal(sessionAsks.length, pinnedAsks)
  assert.ok(view.find({ type: 'Button', text: 'Docs update' }))

  // Unpinned, the next chat to start a turn is followed again.
  await view.press({ type: 'Button', text: 'Unpin' })
  await working('s-bot', 'repo-1::/repo/login-fix', 'done')
  await working('s-bot')
  assert.ok(view.find({ type: 'Button', text: 'PR Reviewer' }))

  // With every pull request listed, chat activity changes nothing.
  await view.press({ type: 'Button', text: 'All pull requests' })
  const allAsks = sessionAsks.length
  await working('s-bea')
  assert.equal(sessionAsks.length, allAsks)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('follows chat activity by either workspace id, keeps pins per workspace, and ignores repeats while loading', async () => {
  const chats = [
    { sessionId: 's-a', title: 'Chat A', agent: 'claude', since: 900 },
    { sessionId: 's-b', title: 'Chat B', agent: 'claude', since: 800 }
  ]
  const sessionAsks: (string | null | undefined)[] = []
  let hold: Promise<void> | null = null
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': async ({ workspaceId, sessionId }) => {
        sessionAsks.push(sessionId)
        if (hold) await hold
        const used = sessionId === 's-b' ? 's-b' : 's-a'
        return { chat: workspaceId ? ['wt-busy'] : [], stacked: [], sessions: 1, chats, sessionId: used }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  const event = (sessionId: string, ids: { workspaceId: string | null; workspaceListId?: string }) =>
    view.emit('agent.status.changed', { ...ids, paneKey: 'p', state: 'working', receivedAt: 1, sessionId })

  // Orca's list id for the focused worktree counts as the same workspace.
  await event('s-b', { workspaceId: null, workspaceListId: 'wt-busy' })
  assert.equal(sessionAsks.at(-1), 's-b')
  assert.ok(view.find({ type: 'Button', text: 'Chat B' }))

  // While the answer for a chat is on its way, the same chat working again asks nothing more.
  let release: () => void = () => {}
  hold = new Promise((resolve) => (release = resolve))
  const pending = event('s-a', { workspaceId: 'repo-1::/repo/login-fix' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  const during = sessionAsks.length
  // Not awaited: the panel only settles once the held answer arrives.
  const repeat = event('s-a', { workspaceId: 'repo-1::/repo/login-fix' })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(sessionAsks.length, during)
  hold = null
  release()
  await Promise.all([pending, repeat])
  assert.ok(view.find({ type: 'Button', text: 'Chat A' }))

  // A pin here does not hold another workspace: a folder chat still follows its own activity.
  await view.press({ type: 'Button', text: 'Chat A' })
  await view.select({ type: 'RadioGroup', label: 'Chat to follow' }, '*')
  assert.ok(view.find({ type: 'Button', text: 'Unpin' }))
  await view.emit('workspace.changed', { context: { workspaceId: 'folder-1', branch: '', displayName: 'notes', terminals: [] } })
  assert.equal(view.find({ type: 'Button', text: 'Unpin' }), null)
  // Chat B is still working from before; it finishes, then starts a new turn here.
  await view.emit('agent.status.changed', { workspaceId: 'folder-1', paneKey: 'p', state: 'done', receivedAt: 1, sessionId: 's-b' })
  await event('s-b', { workspaceId: 'folder-1' })
  assert.equal(sessionAsks.at(-1), 's-b')
  // Back in the first workspace the pin still holds.
  await focusOn(view, '/repo/login-fix')
  assert.ok(view.find({ type: 'Button', text: 'Unpin' }))
  const pinned = sessionAsks.length
  await event('s-b', { workspaceId: 'repo-1::/repo/login-fix' })
  assert.equal(sessionAsks.length, pinned)

  // With nothing focused, activity anywhere changes nothing.
  await view.emit('workspace.changed', { context: null })
  const unfocused = sessionAsks.length
  await event('s-b', { workspaceId: 'repo-1::/repo/login-fix' })
  assert.equal(sessionAsks.length, unfocused)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('keeps the pin and the followed chat after the panel reloads', async () => {
  const chats = [
    { sessionId: 's-a', title: 'Chat A', agent: 'claude', since: 900 },
    { sessionId: 's-b', title: 'Chat B', agent: 'claude', since: 800 }
  ]
  const sessionAsks: (string | null | undefined)[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': ({ sessionId }) => {
        sessionAsks.push(sessionId)
        return { chat: ['wt-busy'], stacked: [], sessions: 1, chats, sessionId: sessionId === 's-b' ? 's-b' : 's-a' }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const key = 'repo-1::/repo/login-fix'
  const view = await mount(panel, {
    host,
    persisted: { plugin: { pickedChat: { [key]: 's-b' }, chatPinned: { [key]: true } } }
  })
  await focusOn(view, '/repo/login-fix')
  assert.equal(sessionAsks.at(-1), 's-b')
  assert.ok(view.find({ type: 'Button', text: 'Chat B' }))
  assert.ok(view.find({ type: 'Button', text: 'Unpin' }))
  await view.unmount()
})

test("shows the chat's worktrees at once, then adds the stacked PRs when GitHub answers", async () => {
  let release: () => void = () => {}
  const full = new Promise<void>((resolve) => (release = resolve))
  const asks: (boolean | undefined)[] = []
  const chats = [{ sessionId: 's1', title: 'Fix login', agent: 'claude', since: 1 }]
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': async ({ workspaceId, stacked }) => {
        asks.push(stacked)
        const chat = workspaceId ? ['wt-busy', 'wt-billing'] : []
        if (stacked === false) return { chat, stacked: [], sessions: 1, chats, sessionId: 's1', stackChecked: false }
        // Only the focused chat's full answer is held; the first load, before focus, is not.
        if (workspaceId) await full
        return { chat, stacked: ['wt-clean'], sessions: 1, chats, sessionId: 's1', stackChecked: true }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  // Not awaited: the panel settles only once the held full answer arrives.
  const focused = focusOn(view, '/repo/login-fix')
  try {
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(asks.includes(false), true)
    assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing'])
    assert.ok(view.find({ type: 'Text', text: '2 worktrees this chat works in · checking for stacked PRs' }))
  } finally {
    // Always let the held answer go, so a failed check cannot leave the run waiting forever.
    release()
    await focused
  }
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing', 'clean-one (stacked)'])
  assert.ok(view.find({ type: 'Text', text: '2 worktrees this chat works in · 1 stacked on or under them' }))

  // A refresh asks quickly again, but keeps the stacked PRs on screen until the full answer.
  await view.press({ type: 'IconButton', label: 'Refresh' })
  assert.deepEqual(optionLabels(view), ['login-fix (this chat) · 2 changed', 'billing', 'clean-one (stacked)'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('follows a chat only when it starts a new turn, and never a chat marked not to follow', async () => {
  // The loop is already working when the panel opens; Bea is waiting on the person.
  const chats = [
    { sessionId: 's-bea', title: 'Docs update', agent: 'claude', since: 900, state: 'waiting' as const },
    { sessionId: 's-loop', title: 'PR Reviewer', agent: 'claude', since: 800, state: 'working' as const },
    { sessionId: 's-new', title: 'New chat', agent: 'claude', since: 700, state: 'done' as const }
  ]
  const byChat: Record<string, string[]> = { 's-bea': ['wt-billing'], 's-loop': ['wt-busy'], 's-new': ['wt-clean'] }
  const sessionAsks: (string | null | undefined)[] = []
  const skips: (string[] | undefined)[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.worktrees': ({ workspaceId, sessionId, skip }) => {
        sessionAsks.push(sessionId)
        skips.push(skip)
        const used = sessionId && byChat[sessionId] ? sessionId : 's-bea'
        return { chat: workspaceId ? byChat[used] : [], stacked: [], sessions: 1, chats, sessionId: used }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  const status = (sessionId: string, state: 'working' | 'done' | 'waiting' | 'blocked') =>
    view.emit('agent.status.changed', { workspaceId: 'repo-1::/repo/login-fix', paneKey: 'p', state, receivedAt: 1, sessionId })
  const following = () => ['Docs update', 'PR Reviewer', 'New chat'].find((t) => view.find({ type: 'Button', text: t }))

  // The loop reports progress while it works: that is not a new turn, so nothing moves.
  const before = sessionAsks.length
  await status('s-loop', 'working')
  await status('s-loop', 'working')
  assert.equal(sessionAsks.length, before)
  assert.equal(following(), 'Docs update')

  // The loop finishes, then wakes again: a new turn, so the panel follows it.
  await status('s-loop', 'done')
  await status('s-loop', 'working')
  assert.equal(following(), 'PR Reviewer')

  // Marked not to follow, its next turn is skipped; a chat the person messages is followed.
  await view.press({ type: 'Button', text: 'PR Reviewer' })
  await view.toggle({ type: 'Checkbox', label: "Don't follow PR Reviewer" })
  // It was the chat followed, so the panel moves to the most recently active other chat.
  assert.equal(sessionAsks.at(-1), null)
  assert.equal(following(), 'Docs update')
  await view.press({ type: 'Button', text: 'Docs update' })
  await status('s-new', 'working')
  assert.equal(following(), 'New chat')
  await status('s-loop', 'done')
  await status('s-loop', 'working')
  assert.equal(following(), 'New chat')
  // Bea gets a message: from waiting to working is a new turn.
  await status('s-bea', 'working')
  assert.equal(following(), 'Docs update')

  // Asking for the chat's worktrees passes the chats not to follow, for when none is picked.
  assert.deepEqual(skips.at(-1), ['s-loop'])
  // The choice not to follow is kept between runs, and the picker says so.
  assert.deepEqual(view.persisted.plugin.chatMuted, { 's-loop': true })
  await view.press({ type: 'Button', text: 'Docs update' })
  const options = (view.find({ type: 'RadioGroup', label: 'Chat to follow' })?.props.options as { label: string }[]).map((o) => o.label)
  assert.deepEqual(options, ['Docs update', 'PR Reviewer · not followed', 'New chat', 'All 3 chats here'])
  // Picking it by hand still works: the person's pick always wins.
  await view.select({ type: 'RadioGroup', label: 'Chat to follow' }, 's-loop')
  assert.equal(following(), 'PR Reviewer')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('opens each review conversation to its replies, unresolved ones first', async () => {
  const withThreads: PullRequestInfo = {
    ...reviewWanted,
    threads: [
      {
        id: 'thread-1',
        path: 'src/auth.ts',
        line: 12,
        resolved: false,
        outdated: false, diffHunk: '',
        comments: [
          { author: 'ada', at: 900, body: 'Should this **redirect**?', url: 'https://github.com/acme/web/pull/12#discussion_r1', reviewId: null },
          { author: 'grace', at: 950, body: 'Yes, to the login page.', url: null, reviewId: null }
        ],
        moreComments: 0
      },
      { id: 'thread-2', path: 'README.md', line: null, resolved: true, outdated: true, diffHunk: '', comments: [], moreComments: 0 }
    ]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: withThreads, error: null, fetchedAt: 2000 })
    },
    results: { 'shell.openExternal': { opened: true } }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // No review in the timeline nests these, so they get a list of their own: none is left out.
  assert.ok(view.find({ type: 'Text', text: 'Conversations on the code (2)' }))
  const open = byKey(view, 'thread:wt-busy:0')
  assert.equal(open.label, 'src/auth.ts:12')
  assert.equal(open.props.description, 'Unresolved · 2 comments · started by ada')
  assert.equal(open.props.defaultOpen, true)
  // A resolved conversation starts closed and comes after the open ones, as GitHub hides it.
  const resolved = byKey(view, 'thread:wt-busy:1')
  assert.equal(resolved.props.description, 'Resolved · outdated · 0 comments')
  assert.equal(resolved.props.defaultOpen, false)
  const drawn = JSON.stringify(view.tree())
  assert.ok(drawn.indexOf('"thread:wt-busy:0') < drawn.indexOf('"thread:wt-busy:1'))

  assert.ok(view.findAll({ type: 'Markdown' }).some((m) => m.props.content === 'Should this **redirect**?'))
  await view.press({ type: 'Button', text: 'View on GitHub' })
  assert.deepEqual(host.callsOf('shell.openExternal'), [{ url: 'https://github.com/acme/web/pull/12#discussion_r1' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows the PR header and GitHub tabs with counts, and opens a PR file to its diff', async () => {
  const page: PullRequestInfo = {
    ...reviewWanted,
    author: 'mihir',
    additions: 983,
    deletions: 77,
    changedFiles: 2,
    reviewers: [
      { name: 'linus', isTeam: false, state: 'REQUESTED' },
      { name: 'margaret', isTeam: false, state: 'APPROVED' }
    ],
    labels: ['backend'],
    prCommits: [{ sha: 'da1bca6', subject: 'feat: read client names', author: 'mihir', at: 900 }],
    files: [
      { path: 'docs/a.md', added: 1, deleted: 1, change: 'MODIFIED' },
      { path: 'src/new.py', added: 40, deleted: 0, change: 'ADDED' }
    ],
    comments: [{ author: 'grace', at: 900, body: 'Looks close.' }],
    threads: [
      {
        id: 'thread-3',
        path: 'src/new.py',
        line: 3,
        resolved: false,
        outdated: false, diffHunk: '',
        comments: [{ author: 'ada', at: 950, body: 'Why?', url: null, reviewId: null }],
        moreComments: 1
      }
    ]
  }
  const fileDiffs: unknown[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: page, error: null, fetchedAt: 2000 }),
      'pr.fileDiff': (input) => {
        fileDiffs.push(input)
        return { diff: 'diff --git a/src/new.py b/src/new.py\n+print(1)\n', truncated: false }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  assert.ok(view.find({ type: 'Heading', text: 'Fix the login redirect #12' }))
  // The colored banner and the tiles sit at the top of the header.
  const banner = view.find({ type: 'Callout', label: 'Checks running' })
  assert.equal(banner?.props.tone, 'warning')
  assert.ok(banner?.text.includes('1 check still running or queued. 1 conversation still open.'), banner?.text)
  const tiles = view.findAll({ type: 'Box' }).filter((b) => /tile:/.test(b.path)).map((b) => b.text)
  assert.deepEqual(tiles, ['Checks 4/5', 'Reviews 1 waiting', 'Threads 1 open', 'Files 2'])
  // The panel sits on the lighter muted surface. A status tile is outlined in its color; a plain one,
  // and the header card, get the accent outline, since the theme hairline is too faint there.
  const root = view.tree()
  assert.ok(root !== null && typeof root !== 'string')
  assert.deepEqual([root.type, root.props?.background], ['Box', 'muted'])
  const tileBoxes = view.findAll({ type: 'Box' }).filter((b) => /tile:/.test(b.path))
  assert.deepEqual(tileBoxes.map((b) => b.props.border), ['warning', 'warning', 'warning', 'accent'])
  assert.deepEqual(tileBoxes.map((b) => b.props.background), ['none', 'none', 'none', 'none'])
  const header = view.find({ type: 'Box', testId: 'header:wt-busy' })
  assert.equal(header?.props.border, 'accent')
  assert.equal(header?.props.background, 'none')
  assert.ok(view.find({ type: 'Text', text: 'mihir wants to merge 1 commit into main from login-fix' }))
  assert.ok(view.find({ type: 'Text', text: '2 files' }))
  const badges = view.findAll({ type: 'Badge' }).map((b) => b.text)
  for (const expected of ['Open', 'linus', '✓ margaret']) {
    assert.ok(badges.includes(expected), `missing badge ${expected}: ${badges.join(', ')}`)
  }
  // A label is an outlined pill, clear in both themes, not a solid badge.
  const label = view.findAll({ type: 'Box' }).find((b) => /label:backend/.test(b.path))
  assert.equal(label?.text, 'backend')
  assert.deepEqual([label?.props.border, label?.props.radius], ['accent', 'full'])
  // Review, checks and threads show in the banner and tiles, so the header chips leave them out.
  for (const repeated of ['Review required', 'Checks 4/5', '1 unresolved']) {
    assert.equal(badges.includes(repeated), false, `repeated badge ${repeated}`)
  }

  // GitHub's tabs with their counts; the Conversation count includes inline replies.
  const tabs = view.find({ type: 'Tabs' })
  assert.equal(tabs?.props.value, 'conversation')
  assert.deepEqual(
    view.findAll({ type: 'Tab' }).map((t) => t.label),
    ['Conversation 3', 'Commits 1', 'Checks 0', 'Files 2', 'Local 2']
  )

  await view.select({ type: 'Tabs' }, 'files')
  assert.equal(byKey(view, 'prfile:wt-busy|src/new.py').props.description, '+40 −0 · Added · src')
  await view.toggle(byKey(view, 'prfile:wt-busy|src/new.py'))
  assert.deepEqual(fileDiffs, [{ workspaceId: 'wt-busy', path: 'src/new.py' }])
  assert.equal(
    view.find({ type: 'CodeView', label: 'the diff of src/new.py' })?.props.code,
    'diff --git a/src/new.py b/src/new.py\n+print(1)\n'
  )

  await view.select({ type: 'Tabs' }, 'commits')
  assert.ok(view.find({ type: 'Collapsible', label: 'feat: read client names' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('lists open PRs with status filters and opens the first one when the chat is not in a worktree', async () => {
  const summary = (workspaceId: string, number: number, tags: PrSummary['tags'], chips: PrSummary['chips']): PrSummary => ({
    workspaceId,
    worktree: workspaceId,
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/web/pull/${number}`,
    state: 'OPEN',
    isDraft: false,
    headRefName: workspaceId,
    baseRefName: 'main',
    verdict: { tone: tags.includes('ready') ? 'success' : 'warning', title: tags.includes('ready') ? 'Ready to merge' : 'Waiting for review', detail: '' },
    chips,
    tags
  })
  const overviewAsked: unknown[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy] }),
      'pr.get': ({ workspaceId }) => ({ pr: workspaceId === 'wt-busy' ? reviewWanted : null, error: null, fetchedAt: 2000 }),
      'pr.overview': (input) => {
        overviewAsked.push(input)
        return {
          items: [
            summary('wt-busy', 12, ['review', 'behind'], [{ tone: 'warning', label: 'Review required', kind: 'review' }]),
            summary('wt-clean', 13, ['ready', 'approved'], [{ tone: 'success', label: 'Ready to merge', kind: 'merge' }])
          ]
        }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/Users/me/notes')

  // With no chat worktree, the first open PR opens on its Conversation tab.
  assert.equal(overviewAsked.length > 0, true)
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-busy')
  assert.equal(view.find({ type: 'Tabs' })?.props.value, 'conversation')

  assert.ok(view.find({ type: 'Collapsible', label: 'Pull requests (2)' }))
  const buttons = () => view.findAll({ type: 'Button' }).map((b) => b.text)
  for (const label of ['All 2', 'Ready to merge 1', 'Approved 1', 'Review required 1', 'Behind base 1']) {
    assert.ok(buttons().includes(label), `missing ${label}: ${buttons().join(', ')}`)
  }
  // Filters that match nothing are left out.
  assert.equal(buttons().some((b) => b.startsWith('Conflicts')), false)

  await view.press({ type: 'Button', text: 'Approved 1' })
  assert.deepEqual(view.findAll({ type: 'ListItem' }).filter((i) => /^#\d+/.test(i.label ?? '')).map((i) => i.label), ['#13 PR 13'])
  await view.press({ type: 'ListItem', label: '#13 PR 13' })
  assert.equal(view.find({ type: 'Select', label: 'Worktree' })?.props.value, 'wt-clean')
  await view.press({ type: 'Button', text: 'Approved 1' })
  assert.equal(view.findAll({ type: 'ListItem' }).filter((i) => /^#\d+/.test(i.label ?? '')).length, 2)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('replies to and resolves a review thread, comments, re-runs failed checks and merges after a confirm', async () => {
  let pr: PullRequestInfo = {
    ...reviewWanted,
    reviewDecision: 'CHANGES_REQUESTED',
    mergeState: 'CLEAN',
    checkList: [{ name: 'CI / lint', outcome: 'failed', url: 'https://github.com/acme/web/actions/runs/77/job/1' }],
    checks: { successful: 4, failed: 1, pending: 0, skipped: 0, failedNames: ['CI / lint'] },
    threads: [
      {
        id: 'thread-1',
        path: 'src/auth.ts',
        line: 12,
        resolved: false,
        outdated: false, diffHunk: '',
        comments: [{ author: 'ada', at: 900, body: 'Why?', url: null, reviewId: null }],
        moreComments: 0
      }
    ]
  }
  const calls: { name: string; input: unknown }[] = []
  const answer = (name: string) => (input: unknown): PullRequestState => {
    calls.push({ name, input })
    return { pr, error: null, fetchedAt: 3000 }
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr, error: null, fetchedAt: 2000 }),
      'pr.reply': answer('pr.reply'),
      'pr.resolve': (input): PullRequestState => {
        calls.push({ name: 'pr.resolve', input })
        pr = { ...pr, threads: pr.threads.map((t) => ({ ...t, resolved: true })) }
        return { pr, error: null, fetchedAt: 3000 }
      },
      'pr.comment': answer('pr.comment'),
      'pr.rerunFailed': answer('pr.rerunFailed'),
      'pr.merge': (input): PullRequestState => {
        calls.push({ name: 'pr.merge', input })
        pr = { ...pr, state: 'MERGED' }
        return { pr, error: null, fetchedAt: 4000 }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  await view.type({ type: 'Textarea', label: 'Reply to src/auth.ts:12' }, 'Fixed in abc123.')
  await view.press({ type: 'Button', text: /^Reply$/ })
  assert.equal(view.find({ type: 'Textarea', label: 'Reply to src/auth.ts:12' })?.props.value, '')
  await view.press({ type: 'Button', text: 'Resolve conversation' })
  // The conversation now reads as resolved and offers to unresolve it.
  assert.ok(byKey(view, 'thread:wt-busy:0').props.description?.toString().startsWith('Resolved'))
  assert.equal(byKey(view, 'thread:wt-busy:0').props.defaultOpen, false)

  await view.type({ type: 'Textarea', label: 'Add a comment' }, 'Ready for another look.')
  await view.press({ type: 'Button', text: 'Comment' })

  // Merging asks first, and says what review still expects.
  await view.press({ type: 'Button', text: 'Merge pull request' })
  const ask = view.find({ type: 'Callout', label: 'Merge #12 into main?' })
  assert.ok(ask?.text.includes('with a merge commit'), ask?.text)
  assert.ok(ask?.text.includes('A reviewer requested changes that are not addressed.'), ask?.text)
  await view.press({ type: 'Button', text: 'Cancel' })
  assert.equal(calls.some((c) => c.name === 'pr.merge'), false)

  await view.select({ type: 'Tabs' }, 'checks')
  await view.press({ type: 'Button', text: 'Re-run failed checks' })

  await view.select({ type: 'Tabs' }, 'conversation')
  await view.press({ type: 'Button', text: 'Merge pull request' })
  const confirm = view.findAll({ type: 'Button', text: 'Merge pull request' })
  await view.press(confirm[confirm.length - 1])

  assert.deepEqual(calls, [
    { name: 'pr.reply', input: { workspaceId: 'wt-busy', threadId: 'thread-1', body: 'Fixed in abc123.' } },
    { name: 'pr.resolve', input: { workspaceId: 'wt-busy', threadId: 'thread-1', resolved: true } },
    { name: 'pr.comment', input: { workspaceId: 'wt-busy', body: 'Ready for another look.' } },
    { name: 'pr.rerunFailed', input: { workspaceId: 'wt-busy' } },
    { name: 'pr.merge', input: { workspaceId: 'wt-busy', number: 12 } }
  ])
  assert.ok(view.findAll({ type: 'Badge' }).some((b) => b.text === 'Merged'))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('offers Ready for review on a draft and shows why GitHub refused a reply', async () => {
  const draft: PullRequestInfo = {
    ...reviewWanted,
    isDraft: true,
    threads: [{ id: 't', path: 'a.ts', line: 1, resolved: false, outdated: false, diffHunk: '', comments: [], moreComments: 0 }]
  }
  const readied: unknown[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: draft, error: null, fetchedAt: 2000 }),
      'pr.ready': (input) => {
        readied.push(input)
        return { pr: { ...draft, isDraft: false }, error: null, fetchedAt: 3000 }
      },
      'pr.reply': () => {
        throw new Error('Resource not accessible by integration')
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  assert.equal(view.find({ type: 'Button', text: 'Merge pull request' }), null)
  await view.press({ type: 'Button', text: 'Ready for review' })
  assert.deepEqual(readied, [{ workspaceId: 'wt-busy' }])

  await view.type({ type: 'Textarea', label: 'Reply to a.ts:1' }, 'ok')
  await view.press({ type: 'Button', text: /^Reply$/ })
  assert.ok(view.find({ type: 'Callout', label: 'GitHub refused it' })?.text.includes('not accessible'))
  // The draft stays so it can be sent again.
  assert.equal(view.find({ type: 'Textarea', label: 'Reply to a.ts:1' })?.props.value, 'ok')
  await view.unmount()
})

test('nests a conversation under its code: the snippet, the first comment, then indented replies', async () => {
  const nested: PullRequestInfo = {
    ...reviewWanted,
    threads: [
      {
        id: 'T1',
        path: 'src/gate.py',
        line: 12,
        resolved: false,
        outdated: false,
        diffHunk: '-if names:\n+if names and folded:',
        comments: [
          { author: 'ada', at: 900, body: 'Does this cover an empty list?', url: null, reviewId: null },
          { author: 'mihir', at: 950, body: 'Yes, see the new test.', url: null, reviewId: null },
          { author: 'ada', at: 990, body: 'Thanks.', url: null, reviewId: null }
        ],
        moreComments: 0
      }
    ]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: nested, error: null, fetchedAt: 2000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // The code it was left on starts collapsed, so the conversation reads first.
  const code = view.find({ type: 'Collapsible', label: 'Code' })
  assert.equal(code?.props.description, '2 lines')
  assert.equal(view.find({ type: 'CodeView', label: 'Code at src/gate.py:12' }), null)
  await view.toggle(code!)
  const snippet = view.find({ type: 'CodeView', label: 'Code at src/gate.py:12' })
  assert.equal(snippet?.props.code, '-if names:\n+if names and folded:')
  assert.equal(snippet?.props.wrap, true)
  // The first comment stands alone; each reply sits in an indented row (keyed r:N) after a ↳.
  const bodies = view.findAll({ type: 'Markdown' })
  const inReply = (content: string) => /[./]r:\d+(\/|$)/.test(bodies.find((m) => m.props.content === content)?.path ?? '')
  assert.equal(inReply('Does this cover an empty list?'), false)
  assert.equal(inReply('Yes, see the new test.'), true)
  assert.equal(inReply('Thanks.'), true)
  assert.equal(view.findAll({ type: 'Text', text: '↳' }).length, 2)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('opens a review to the code conversations it started, nested under it', async () => {
  const reviewed: PullRequestInfo = {
    ...reviewWanted,
    reviews: [{ id: null, author: 'ada', state: 'COMMENTED', at: 1_000_000, body: '' }],
    threads: [
      {
        id: 'T1',
        path: 'src/gate.py',
        line: 4,
        resolved: false,
        outdated: false,
        diffHunk: '+gate()',
        comments: [{ author: 'ada', at: 1_000_500, body: 'Is this awaited?', url: null, reviewId: null }],
        moreComments: 0
      }
    ]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: reviewed, error: null, fetchedAt: 2000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  assert.ok(view.findAll({ type: 'Text', text: 'reviewed' }).some((t) => /timeline:wt-busy:review:ada/.test(t.path)))
  // The conversation sits under the review that started it, and only there.
  const conversations = view.findAll({ type: 'Collapsible', label: 'src/gate.py:4' })
  assert.equal(conversations.length, 1)
  assert.ok(/timeline:wt-busy:review:ada:.*started:0/.test(conversations[0].path), conversations[0].path)
  assert.equal(view.find({ type: 'Text', text: /^Conversations on the code/ }), null)
  // A thin rail runs from the review down along what it wrote, as GitHub's timeline line.
  const rail = view.findAll({ type: 'Box' }).find((b) => b.props.width === 0 && /timeline:wt-busy:review:ada/.test(b.path))
  assert.equal(rail?.props.border, 'accent')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('nests a review of replies alone under it, each reply under the conversation it answers', async () => {
  const replied: PullRequestInfo = {
    ...reviewWanted,
    reviews: [
      { id: 'R1', author: 'cursor', state: 'COMMENTED', at: 1_000_000, body: '' },
      { id: 'R2', author: 'ada', state: 'COMMENTED', at: 2_000_000, body: '' }
    ],
    threads: [
      {
        id: 'T1',
        path: 'src/gate.py',
        line: 4,
        resolved: true,
        outdated: false,
        diffHunk: '',
        comments: [
          { author: 'cursor', at: 1_000_000, body: 'Is this awaited?', url: null, reviewId: 'R1' },
          { author: 'ada', at: 2_000_000, body: 'Yes, fixed in the next commit.', url: null, reviewId: 'R2' }
        ],
        moreComments: 0
      }
    ]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: replied, error: null, fetchedAt: 3_000_000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // Not an empty "reviewed": it says it replied.
  const said = view.findAll({ type: 'Text', text: 'replied' })
  assert.equal(said.length, 1)
  assert.ok(/timeline:wt-busy:review:ada/.test(said[0].path), said[0].path)
  const context = view.find({ type: 'Text', text: 'In reply to cursor on src/gate.py:4' })
  assert.ok(context && /timeline:.*reply:0:1/.test(context.path), context?.path)
  const reply = view.findAll({ type: 'Markdown' }).find((m) => m.props.content === 'Yes, fixed in the next commit.')
  assert.ok(reply && /timeline:.*reply:0:1/.test(reply.path), reply?.path)
  // Inside a conversation a header names only who and when, as on GitHub.
  assert.equal(view.findAll({ type: 'Text', text: 'commented' }).some((t) => /reply:0:1/.test(t.path)), false)
  // The review that started the conversation still nests it.
  const started = view.find({ type: 'Collapsible', label: 'src/gate.py:4' })
  assert.ok(started && /timeline:wt-busy:review:cursor:.*started:0/.test(started.path), started?.path)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('collapses the code and <details> sections of a comment, so its prose reads first', async () => {
  const body = [
    'The guard is missing.',
    '```ts',
    'if (!user) return',
    'redirect(user)',
    '```',
    '<details><summary>Analysis chain</summary>',
    'Ran a search.',
    '</details>'
  ].join('\n')
  const commented: PullRequestInfo = {
    ...reviewWanted,
    reviews: [{ id: 'R1', author: 'cursor', state: 'COMMENTED', at: 1_000_000, body }],
    threads: []
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: commented, error: null, fetchedAt: 2_000_000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  assert.ok(view.findAll({ type: 'Markdown' }).some((m) => m.props.content === 'The guard is missing.'))
  const code = view.find({ type: 'Collapsible', label: 'Code · ts' })
  assert.equal(code?.props.description, '2 lines')
  assert.equal(view.find({ type: 'CodeView' }), null)
  const details = view.find({ type: 'Collapsible', label: 'Analysis chain' })
  assert.equal(details?.props.description, 'Ran a search.')
  assert.equal(view.findAll({ type: 'Markdown' }).some((m) => m.props.content === 'Ran a search.'), false)

  await view.toggle(code!)
  const shown = view.find({ type: 'CodeView' })
  assert.equal(shown?.props.code, 'if (!user) return\nredirect(user)')
  assert.equal(shown?.props.language, 'ts')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('shows initials avatars with You and bot tags on comments and reviewers', async () => {
  const people: PullRequestInfo = {
    ...reviewWanted,
    viewer: 'mihir-kohli',
    bots: ['cursor'],
    reviewers: [
      { name: 'cursor', isTeam: false, state: 'COMMENTED' },
      { name: 'mihir-kohli', isTeam: false, state: 'COMMENTED' }
    ],
    threads: [
      {
        id: 'T1',
        path: 'a.ts',
        line: 1,
        resolved: false,
        outdated: false,
        diffHunk: '',
        comments: [
          { author: 'cursor', at: 900, body: 'Possible bug.\nSee line 2.', url: null, reviewId: null },
          { author: 'mihir-kohli', at: 950, body: 'Fixed.', url: null, reviewId: null }
        ],
        moreComments: 0
      }
    ]
  }
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [busy] }),
      'pr.get': () => ({ pr: people, error: null, fetchedAt: 2000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  // Each comment starts with a round box of initials.
  const avatars = view.findAll({ type: 'Box' }).filter((b) => b.props.radius === 'full' && /thread:/.test(b.path))
  assert.deepEqual(
    avatars.map((b) => [b.text, b.props.background]),
    [
      ['CU', 'muted'],
      ['MK', 'accent']
    ]
  )
  // Others get a ring in their own color; your avatar is filled instead.
  // cursor hashes to neutral, so its ring takes the accent outline.
  assert.equal(avatarTone('cursor'), 'neutral')
  assert.equal(avatars[0].props.border, 'accent')
  assert.equal(avatars[1].props.border, 'accent')
  // Each line of a comment stays on its own line, as on GitHub.
  const bodies = view.findAll({ type: 'Markdown' }).map((m) => m.props.content)
  assert.ok(bodies.includes('Possible bug.  \nSee line 2.'), JSON.stringify(bodies))
  const badges = view.findAll({ type: 'Badge' }).map((b) => b.text)
  assert.ok(badges.includes('You') && badges.includes('bot'), badges.join(', '))
  assert.ok(badges.includes('· cursor (bot)') && badges.includes('· mihir-kohli (you)'), badges.join(', '))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('lists changed files with line counts and opens their diffs, files and chats', async () => {
  const opened: unknown[] = []
  const focused: unknown[] = []
  const diffTabs: unknown[] = []
  const diffRequests: unknown[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'file.diff': (input) => {
        diffRequests.push(input)
        return { diff: '@@ -0,0 +1 @@\n+draft\n', truncated: false }
      },
      'file.diffTab': (input) => {
        diffTabs.push(input)
        return { ok: true as const }
      },
      'file.open': (input) => {
        opened.push(input)
        return { ok: true as const }
      },
      'agent.focus': (input) => {
        focused.push(input)
        return { focused: true }
      }
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')

  assert.ok(view.find({ type: 'Text', text: 'login-fix · 2 changed · +13 −2 · 1 needs you' }))
  assert.ok(view.find({ type: 'Heading', text: 'Files changed (2)' }))
  assert.equal(byKey(view, 'file:wt-busy|staged|src/auth.ts').props.description, '+3 −1 · Modified · src')
  assert.ok(view.find({ type: 'ListItem', label: 'Claude' })?.text.includes('Needs you'))

  await view.toggle(byKey(view, 'file:wt-busy|untracked|notes.md'))
  assert.deepEqual(diffRequests, [{ workspaceId: 'wt-busy', path: 'notes.md', origPath: null, kind: 'untracked' }])
  assert.equal(view.find({ type: 'CodeView' })?.props.code, '@@ -0,0 +1 @@\n+draft\n')
  await view.press({ type: 'Button', text: 'Open file' })
  assert.deepEqual(opened, [{ workspaceId: 'wt-busy', path: 'notes.md' }])

  await view.toggle(byKey(view, 'file:wt-busy|staged|src/auth.ts'))
  await view.press({ type: 'Button', text: 'Side by side' })
  assert.deepEqual(diffTabs, [{ workspaceId: 'wt-busy', path: 'src/auth.ts', staged: true }])

  await view.press({ type: 'ListItem', label: 'Claude' })
  assert.deepEqual(focused, [{ terminalId: 't1' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('keeps open diffs and the pull request live as the worker reports changes', async () => {
  let diffCalls = 0
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'file.diff': () => ({ diff: `@@ -1 +1 @@\n-old\n+edit ${++diffCalls}\n`, truncated: false })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/wt')

  // An agent edits a file in the chat's worktree.
  const edited = { ...clean, git: git({ unstaged: [change('README.md', 'M', 1, 1)] }), updatedAt: 3000 }
  await view.post('worktree.updated', { worktree: edited })
  assert.ok(view.find({ type: 'Text', text: 'main · 1 changed · +1 −1' }))

  await view.toggle(byKey(view, 'file:wt-clean|unstaged|README.md'))
  assert.equal(view.find({ type: 'CodeView' })?.props.code, '@@ -1 +1 @@\n-old\n+edit 1\n')
  // It edits it again: the open diff reloads without a click.
  await view.post('worktree.updated', { worktree: { ...edited, updatedAt: 4000 } })
  assert.equal(view.find({ type: 'CodeView' })?.props.code, '@@ -1 +1 @@\n-old\n+edit 2\n')

  // The agent opens a pull request: the worker's poll reports it.
  await view.post('pr.updated', {
    workspaceId: 'wt-clean',
    pr: { ...reviewWanted, title: 'Update the readme', number: 13 },
    error: null,
    fetchedAt: 5000
  })
  assert.ok(view.find({ type: 'Heading', text: 'Update the readme #13' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('offers every worktree when the chat is not in one, and names shared names by folder', async () => {
  const host = mockHost({
    requests: {
      'status.list': () => ({
        worktrees: [
          billing,
          worktree({ workspaceId: 'a', name: 'develop', path: '/code/web-app' }),
          worktree({ workspaceId: 'b', name: 'develop', path: '/code/api-server' })
        ]
      }),
      'pr.get': () => ({ pr: null, error: 'gh: not logged in', fetchedAt: 2000 })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/Users/me/notes')

  assert.ok(view.find({ type: 'Callout', label: 'This chat is not in a worktree' }))
  assert.deepEqual(optionLabels(view), ['billing', 'develop · web-app', 'develop · api-server'])
  assert.ok(view.find({ type: 'Callout', label: 'Could not read the pull request' })?.text.includes('gh: not logged in'))
  await view.unmount()
})

test('shows an empty state when Orca has no local worktrees', async () => {
  const host = mockHost({ requests: { 'status.list': () => ({ worktrees: [] }) } })
  const view = await mount(panel, { host })
  assert.equal(view.find({ type: 'EmptyState' })?.label, 'No local worktrees')
  await view.unmount()
})

test('follows the chat tab in front, keeps a pinned chat, and ignores turns in other tabs', async () => {
  const chats = [
    { sessionId: 's-bea', title: 'Docs update', agent: 'claude', since: 900, state: 'waiting' as const },
    { sessionId: 's-loop', title: 'PR Reviewer', agent: 'claude', since: 800, state: 'done' as const },
    { sessionId: 's-new', title: 'New chat', agent: 'claude', since: 700, state: 'done' as const }
  ]
  const byChat: Record<string, string[]> = { 's-bea': ['wt-billing'], 's-loop': ['wt-busy'], 's-new': ['wt-clean'] }
  const sessionAsks: (string | null | undefined)[] = []
  const here = 'repo-1::/repo/login-fix'
  const tabOf = (sessionId: string | null, worktreeId = here) => ({ tabId: `t-${sessionId}`, worktreeId, sessionId, title: null, agent: null })
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.activeTab': () => ({ tab: tabOf('s-new'), available: true }),
      'chat.worktrees': ({ workspaceId, sessionId }) => {
        sessionAsks.push(sessionId)
        const used = sessionId && byChat[sessionId] ? sessionId : 's-bea'
        return { chat: workspaceId ? byChat[used] : [], stacked: [], sessions: 1, chats, sessionId: used }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  // PR Reviewer was marked not to follow before tab following came in.
  const view = await mount(panel, { host, persisted: { plugin: { chatMuted: { 's-loop': true } } } })
  await focusOn(view, '/repo/login-fix')
  const following = () => ['Docs update', 'PR Reviewer', 'New chat'].find((t) => view.find({ type: 'Button', text: t }))
  const tabInFront = (sessionId: string | null, worktreeId = here) => view.post('chat.activeTab', { tab: tabOf(sessionId, worktreeId), available: true })
  const status = (sessionId: string, state: 'working' | 'done') =>
    view.emit('agent.status.changed', { workspaceId: here, paneKey: 'p', state, receivedAt: 1, sessionId })

  // The first list is already the chat of the tab in front.
  assert.equal(following(), 'New chat')
  assert.equal(sessionAsks.at(-1), 's-new')
  assert.ok(view.find({ type: 'Text', text: 'follows the chat tab in front' }))

  await tabInFront('s-bea')
  assert.equal(following(), 'Docs update')
  assert.equal(sessionAsks.at(-1), 's-bea')

  // A plain terminal, editor or browser tab shows no chat: the list stays.
  const asked = sessionAsks.length
  await tabInFront(null)
  // A tab of another workspace is not this one's chat.
  await tabInFront('s-api', 'repo-1::/api/billing')
  // A chat in another tab starting a turn does not take the panel while the tab in front is known.
  await status('s-new', 'working')
  assert.equal(sessionAsks.length, asked)
  assert.equal(following(), 'Docs update')

  // Opening a chat's tab is a clear choice, so even a chat marked not to follow is shown.
  await tabInFront('s-loop')
  assert.equal(following(), 'PR Reviewer')

  // The picker has no "Don't follow" choices: they only matter when following turns.
  await view.press({ type: 'Button', text: 'PR Reviewer' })
  assert.equal(view.findAll({ type: 'Checkbox' }).filter((c) => /Don't follow/.test(c.label ?? '')).length, 0)
  // A chat picked by hand stays while other tabs come to the front.
  await view.select({ type: 'RadioGroup', label: 'Chat to follow' }, 's-bea')
  await tabInFront('s-new')
  assert.equal(following(), 'Docs update')
  // Unpinned, the list moves to the tab in front at once.
  await view.press({ type: 'Button', text: 'Unpin' })
  assert.equal(following(), 'New chat')
  assert.deepEqual(view.persisted.plugin.chatPinned, {})

  // When the tab state can no longer be read, the panel follows chats that start a turn again.
  await view.post('chat.activeTab', { tab: tabOf('s-new'), available: false })
  assert.ok(view.find({ type: 'Text', text: 'follows the chat you message' }))
  await status('s-bea', 'working')
  assert.equal(following(), 'Docs update')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('follows the tab in front across a workspace switch, whichever news comes first', async () => {
  const chatsOf: Record<string, { sessionId: string; title: string; agent: string; since: number }[]> = {
    'repo-1::/repo/login-fix': [
      { sessionId: 's-bea', title: 'Docs update', agent: 'claude', since: 900 },
      { sessionId: 's-loop', title: 'PR Reviewer', agent: 'claude', since: 800 }
    ],
    'repo-1::/api/billing': [
      { sessionId: 's-api1', title: 'API one', agent: 'claude', since: 900 },
      { sessionId: 's-api2', title: 'API two', agent: 'claude', since: 800 }
    ]
  }
  const sessionAsks: (string | null | undefined)[] = []
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.activeTab': () => ({ tab: { tabId: 't-loop', worktreeId: 'repo-1::/repo/login-fix', sessionId: 's-loop', title: null, agent: null }, available: true }),
      'chat.worktrees': ({ workspaceId, sessionId }) => {
        sessionAsks.push(sessionId)
        const chats = chatsOf[workspaceId ?? ''] ?? []
        const used = chats.find((c) => c.sessionId === sessionId) ?? chats[0]
        return { chat: [], stacked: [], sessions: 1, chats, sessionId: used?.sessionId ?? null }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  const following = () => ['Docs update', 'PR Reviewer', 'API one', 'API two'].find((t) => view.find({ type: 'Button', text: t }))
  const tabInFront = (sessionId: string, worktreeId: string) =>
    view.post('chat.activeTab', { tab: { tabId: `t-${sessionId}`, worktreeId, sessionId, title: null, agent: null }, available: true })

  await focusOn(view, '/repo/login-fix')
  assert.equal(following(), 'PR Reviewer')

  // The tab's news comes before the workspace switch: it waits, then names the chat on arrival.
  await tabInFront('s-api2', 'repo-1::/api/billing')
  assert.equal(following(), 'PR Reviewer')
  await focusOn(view, '/api/billing')
  assert.equal(following(), 'API two')
  assert.equal(sessionAsks.at(-1), 's-api2')

  // The switch comes first: the last chat of that workspace shows until the tab's news arrives.
  await focusOn(view, '/repo/login-fix')
  assert.equal(following(), 'PR Reviewer')
  await tabInFront('s-bea', 'repo-1::/repo/login-fix')
  assert.equal(following(), 'Docs update')

  // Listing every worktree, tabs change nothing; back on this chat, the tab in front is followed.
  await view.press({ type: 'Button', text: 'All pull requests' })
  await tabInFront('s-loop', 'repo-1::/repo/login-fix')
  const asked = sessionAsks.length
  await view.press({ type: 'Button', text: 'This chat' })
  assert.equal(following(), 'PR Reviewer')
  assert.equal(sessionAsks[asked], 's-loop')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test("drops a slow answer for the last chat once another tab is in front", async () => {
  const chats = [
    { sessionId: 's-bea', title: 'Docs update', agent: 'claude', since: 900 },
    { sessionId: 's-new', title: 'New chat', agent: 'claude', since: 800 }
  ]
  const byChat: Record<string, string[]> = { 's-bea': ['wt-billing'], 's-new': ['wt-clean'] }
  const here = 'repo-1::/repo/login-fix'
  // Bea's full answer (stacked PRs, a GitHub read per worktree) is held until the test lets it go.
  let releaseBea: () => void = () => undefined
  let holdBea = false
  const host = mockHost({
    requests: {
      'status.list': () => ({ worktrees: [clean, busy, billing] }),
      'pr.get': () => ({ pr: null, error: null, fetchedAt: 2000 }),
      'chat.activeTab': () => ({ tab: { tabId: 't-new', worktreeId: here, sessionId: 's-new', title: null, agent: null }, available: true }),
      'chat.worktrees': async ({ sessionId, stacked }) => {
        const used = sessionId && byChat[sessionId] ? sessionId : 's-bea'
        if (used === 's-bea' && stacked && holdBea) await new Promise<void>((resolve) => (releaseBea = resolve))
        return { chat: byChat[used], stacked: [], sessions: 1, chats, sessionId: used, stackChecked: stacked !== false }
      },
      'pr.overview': () => ({ items: [] })
    }
  })
  const view = await mount(panel, { host })
  await focusOn(view, '/repo/login-fix')
  const following = () => ['Docs update', 'New chat'].find((t) => view.find({ type: 'Button', text: t }))
  const tabInFront = (sessionId: string) =>
    view.post('chat.activeTab', { tab: { tabId: `t-${sessionId}`, worktreeId: here, sessionId, title: null, agent: null }, available: true })
  const tick = () => new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(following(), 'New chat')

  // Bea comes to the front, then New chat again, while Bea's full answer is still on its way.
  // The panel does not settle while a request is held, so these posts are not awaited.
  holdBea = true
  void tabInFront('s-bea')
  await tick()
  void tabInFront('s-new')
  await tick()
  releaseBea()
  await view.settled()
  assert.equal(following(), 'New chat')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
