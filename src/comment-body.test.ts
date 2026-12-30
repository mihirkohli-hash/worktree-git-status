import { assert, test } from 'orca/testing'
import { bodyParts, condenseBody } from './comment-body'

test('keeps a comment without code or sections as one piece of text', () => {
  assert.deepEqual(bodyParts('Looks good.\nShip it.'), [{ kind: 'text', text: 'Looks good.\nShip it.' }])
})

test('splits fenced code out of the prose, with its language', () => {
  assert.deepEqual(bodyParts('Try this:\n```TS\nconst a = 1\n```\nThen run it.'), [
    { kind: 'text', text: 'Try this:' },
    { kind: 'code', code: 'const a = 1', language: 'ts' },
    { kind: 'text', text: 'Then run it.' }
  ])
})

test('closes a fence only with the same character at least as many times', () => {
  assert.deepEqual(bodyParts('~~~~\n```\nstill code\n~~~\n~~~~\nafter'), [
    { kind: 'code', code: '```\nstill code\n~~~', language: '' },
    { kind: 'text', text: 'after' }
  ])
})

test('runs a code block the comment never closes to its end', () => {
  assert.deepEqual(bodyParts('See:\n```sh\nrm -r build\n<details>'), [
    { kind: 'text', text: 'See:' },
    { kind: 'code', code: 'rm -r build\n<details>', language: 'sh' }
  ])
})

test('nests <details> sections with their summaries, code inside them included', () => {
  const body = [
    '<details>',
    '<summary><b>Analysis</b> chain</summary>',
    'Ran a script.',
    '```bash',
    'rg foo',
    '```',
    '<details><summary>Output</summary>3 matches</details>',
    '</details>',
    '',
    'The guard is missing.'
  ].join('\n')
  assert.deepEqual(bodyParts(body), [
    {
      kind: 'details',
      summary: 'Analysis chain',
      parts: [
        { kind: 'text', text: 'Ran a script.' },
        { kind: 'code', code: 'rg foo', language: 'bash' },
        { kind: 'details', summary: 'Output', parts: [{ kind: 'text', text: '3 matches' }] }
      ]
    },
    { kind: 'text', text: 'The guard is missing.' }
  ])
})

test('names a section without a summary, and runs an unclosed one to the end', () => {
  assert.deepEqual(bodyParts('Intro\n<details>\nhidden'), [
    { kind: 'text', text: 'Intro' },
    { kind: 'details', summary: 'Details', parts: [{ kind: 'text', text: 'hidden' }] }
  ])
})

test('treats a stray closing tag as text it drops, not as the end of the comment', () => {
  assert.deepEqual(bodyParts('One</details>\nTwo'), [{ kind: 'text', text: 'One\nTwo' }])
})

test('condensing drops hidden markers and images, which a panel cannot show', () => {
  const body = '<!-- internal\nstate -->Fixed <picture><img src="x.svg"></picture>it.<img src="y.png">'
  assert.equal(condenseBody(body, 600), 'Fixed it.')
})

test('condensing cuts a long log section first, so the finding after it survives', () => {
  const log = 'x'.repeat(2_000)
  const body = `<details>\n<summary>Analysis chain</summary>\n\n${log}\n</details>\n\nThe guard is missing at line 12.`
  const condensed = condenseBody(body, 600, 100)

  assert.ok(condensed.length <= 601, `condensed to ${condensed.length} characters`)
  assert.ok(condensed.endsWith('The guard is missing at line 12.'), condensed)
  const [section, finding] = bodyParts(condensed)
  assert.equal(section.kind, 'details')
  assert.deepEqual(finding, { kind: 'text', text: 'The guard is missing at line 12.' })
})

test('condensing keeps every fence closed, so a cut code block never swallows what follows', () => {
  const body = `<details>\n<summary>Script</summary>\n\n\`\`\`sh\n${'echo hi\n'.repeat(100)}\`\`\`\n</details>\n\nDone.`
  const parts = bodyParts(condenseBody(body, 600, 80))

  assert.equal(parts.length, 2)
  assert.equal(parts[0].kind, 'details')
  assert.deepEqual(parts[1], { kind: 'text', text: 'Done.' })
})

test('condensing cuts a comment still too long at the limit', () => {
  const condensed = condenseBody('word '.repeat(300), 50)
  assert.equal(condensed, `${'word '.repeat(10).trimEnd()}…`)
})
