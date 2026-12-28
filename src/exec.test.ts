import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, test } from 'orca/testing'
import { mergePaths, resolveToolPath, runTool } from './exec'

test('puts the login shell PATH first and drops repeated and empty entries', () => {
  assert.equal(
    mergePaths('/opt/tools/bin:/usr/bin', '/usr/bin:/bin::/opt/tools/bin', ':'),
    '/opt/tools/bin:/usr/bin:/bin'
  )
  assert.equal(mergePaths('', '/usr/bin', ':'), '/usr/bin')
  assert.equal(mergePaths('C:\\git\\bin;C:\\Windows', 'C:\\Windows;C:\\gh', ';'), 'C:\\git\\bin;C:\\Windows;C:\\gh')
})

test('names a missing tool instead of failing with ENOENT', async () => {
  await assert.rejects(runTool('wgs-no-such-tool', '/', ['--version']), /wgs-no-such-tool was not found on PATH/)
})

test('treats listed exit codes as success and reports stderr for others', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wgs-exec-'))
  try {
    await writeFile(join(dir, 'a.txt'), 'one\n')
    await writeFile(join(dir, 'b.txt'), 'two\n')
    // `git diff --no-index` exits 1 when the files differ; that is its normal answer.
    const args = ['diff', '--no-index', '--', 'a.txt', 'b.txt']
    const diff = await runTool('git', dir, args, { okExitCodes: [1] })
    assert.ok(diff.includes('-one\n+two'), diff)
    await assert.rejects(runTool('git', dir, args))
    await assert.rejects(runTool('git', dir, ['no-such-subcommand']), /not a git command/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('keeps the first occurrence order across both lists and answers empty for empty input', () => {
  assert.equal(mergePaths('/c:/a:/c', '/b:/a:/d', ':'), '/c:/a:/b:/d')
  assert.equal(mergePaths('', '', ':'), '')
  assert.equal(mergePaths('::::', ':', ':'), '')
  assert.equal(mergePaths('/usr/bin', '', ':'), '/usr/bin')
  // Entries are compared as written, so case and a trailing slash keep both.
  assert.equal(mergePaths('/A:/a', '/a/', ':'), '/A:/a:/a/')
})

test('asks for the tool PATH once and keeps every entry of the app PATH in it', async () => {
  const first = resolveToolPath()
  assert.equal(resolveToolPath(), first)
  const found = (await first).split(':')
  const own = (process.env.PATH ?? '').split(':').filter(Boolean)
  assert.deepEqual(own.filter((entry) => !found.includes(entry)), [])
})

test('runs tools with English messages and without optional git locks, keeping spaced arguments whole', async () => {
  const script = 'printf "%s|%s|%s|%s" "$LC_ALL" "$GIT_OPTIONAL_LOCKS" "$0" "$#"'
  assert.equal(await runTool('sh', '/', ['-c', script, 'a b; echo no', '$(echo no)']), 'C|0|a b; echo no|1')
})

test('reports the failed command when a tool fails without writing to stderr', async () => {
  await assert.rejects(runTool('sh', '/', ['-c', 'exit 3']), /Command failed: sh -c exit 3/)
  await assert.rejects(runTool('sh', '/', ['-c', 'exit 3'], { okExitCodes: [1, 2] }), /Command failed/)
  assert.equal(await runTool('sh', '/', ['-c', 'printf partial; exit 3'], { okExitCodes: [3] }), 'partial')
})

test('reports the trimmed stderr, not the output, of a failed tool', async () => {
  await assert.rejects(runTool('sh', '/', ['-c', 'echo out; echo "  bad thing  " >&2; exit 2']), /^Error: bad thing$/)
})

test('stops a tool that runs past its timeout', async () => {
  await assert.rejects(runTool('sleep', '/', ['5'], { timeoutMs: 100 }), /Command failed: sleep 5/)
})

test('says the folder is missing, not the tool, when a worktree folder was deleted', async () => {
  const gone = join(tmpdir(), 'wgs-missing-folder-that-does-not-exist')
  await assert.rejects(runTool('git', gone, ['status']), /The folder .*wgs-missing-folder-that-does-not-exist does not exist/)
  await assert.rejects(runTool('wgs-no-such-tool', tmpdir(), []), /wgs-no-such-tool was not found on PATH/)
})
