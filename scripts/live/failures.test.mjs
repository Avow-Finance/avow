import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ERROR_LINES,
  FAILURES_PER_FILE,
  failuresIn,
  firstErrorLines,
  LINE_LENGTH,
} from './failures.mjs'

test('keeps the first lines of an error and leaves out its stack, colours and blank lines', () => {
  const message = [
    '\u001b[31mError: The relay did not co-sign\u001b[39m',
    '',
    'second line',
    '    at file:///runner/vitest/run.js:1:2',
    '    at async run (file:///runner/x.js:3:4)',
  ].join('\n')
  assert.deepEqual(firstErrorLines(message), ['Error: The relay did not co-sign', 'second line'])
})

test('keeps at most a few lines, each cut to a length an issue reads', () => {
  const many = Array.from({ length: 20 }, (_, i) => `line ${i} ${'x'.repeat(LINE_LENGTH)}`).join(
    '\n',
  )
  const lines = firstErrorLines(many)
  assert.equal(lines.length, ERROR_LINES)
  for (const line of lines) assert.ok(line.length <= LINE_LENGTH)
  assert.ok(lines[0].endsWith('...'))
  assert.deepEqual(firstErrorLines(undefined), [])
})

test('reads each failing test from the report vitest writes, and leaves out those that passed', () => {
  const report = {
    testResults: [
      {
        name: '/repo/packages/sdk/src/loop.live.test.ts',
        status: 'failed',
        message: '',
        assertionResults: [
          {
            fullName: 'the loop keeps one booking',
            status: 'failed',
            failureMessages: ['Error: over the cap\n    at x'],
          },
          { fullName: 'the loop passes', status: 'passed', failureMessages: [] },
        ],
      },
    ],
  }
  assert.deepEqual(failuresIn(report, 'packages/sdk/src/loop.live.test.ts'), [
    { name: 'the loop keeps one booking', lines: ['Error: over the cap'] },
  ])
})

test('names the file when it failed before any test ran, such as on an import', () => {
  const report = {
    testResults: [
      { status: 'failed', message: "Cannot find package 'nope'", assertionResults: [] },
    ],
  }
  assert.deepEqual(failuresIn(report, 'a.live.test.ts'), [
    { name: 'a.live.test.ts', lines: ["Cannot find package 'nope'"] },
  ])
})

test('gives no failures for a report that is not one, and keeps a few for a file where all failed', () => {
  assert.deepEqual(failuresIn(null, 'a'), [])
  assert.deepEqual(failuresIn({ testResults: 'no' }, 'a'), [])
  const all = Array.from({ length: 30 }, (_, i) => ({
    fullName: `t${i}`,
    status: 'failed',
    failureMessages: ['e'],
  }))
  assert.equal(
    failuresIn({ testResults: [{ status: 'failed', assertionResults: all }] }, 'a').length,
    FAILURES_PER_FILE,
  )
})
