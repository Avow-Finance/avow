import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { liveTests, runAll, runCommand, stoppedExitCode } from './run.mjs'
import { RUN_FIRST } from './shared-business.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

test('finds every live test file in this repository, each in a workspace package', () => {
  const found = liveTests(ROOT)
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.endsWith('.live.test.ts'))
    .sort()
  assert.ok(tracked.length > 0)
  assert.deepEqual(found.map((t) => t.file).sort(), tracked)
  for (const { file, package: dir } of found) {
    assert.ok(file.startsWith(`${dir}/`), file)
    assert.ok(existsSync(join(ROOT, dir, 'package.json')), dir)
  }
})

test('runs the files that have to come first ahead of the rest, limits before bypass', () => {
  const order = liveTests(ROOT).map((t) => t.file)
  const first = Object.keys(RUN_FIRST)
  assert.deepEqual(order.slice(0, first.length), first)
  assert.ok(
    order.indexOf('examples/starter/src/limits.live.test.ts') <
      order.indexOf('examples/starter/src/bypass.live.test.ts'),
  )
  for (const why of Object.values(RUN_FIRST)) assert.ok(why.trim().length > 0)
  // Every other file keeps its order by name.
  const rest = order.slice(first.length)
  assert.deepEqual(rest, [...rest].sort())
})

test('puts the files named first ahead, in the order named, and the rest by name', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'avow-live-order-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q')
  const files = ['a', 'b', 'c', 'd'].map((n) => `packages/one/src/${n}.live.test.ts`)
  for (const file of ['packages/one/package.json', ...files]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true })
    writeFileSync(join(cwd, file), '{}\n')
  }
  git('add', '-A')
  const order = (first) => liveTests(cwd, first).map((t) => t.file.slice(17, 18))
  assert.deepEqual(order([]), ['a', 'b', 'c', 'd'])
  assert.deepEqual(order([files[3], files[1]]), ['d', 'b', 'a', 'c'])
})

test('picks up a new live test file by its name alone', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'avow-live-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-q')
  for (const file of [
    'packages/one/package.json',
    'packages/one/src/first.live.test.ts',
    'packages/one/src/unit.test.ts',
    'examples/two/package.json',
  ]) {
    mkdirSync(join(cwd, dirname(file)), { recursive: true })
    writeFileSync(join(cwd, file), '{}\n')
  }
  git('add', '-A')
  assert.deepEqual(liveTests(cwd), [
    { file: 'packages/one/src/first.live.test.ts', package: 'packages/one' },
  ])
  // A new live file, in a package that had none, is found with nothing else changed.
  mkdirSync(join(cwd, 'examples/two/src/deep'), { recursive: true })
  writeFileSync(join(cwd, 'examples/two/src/deep/second.live.test.ts'), '{}\n')
  git('add', '-A')
  assert.deepEqual(liveTests(cwd), [
    { file: 'examples/two/src/deep/second.live.test.ts', package: 'examples/two' },
    { file: 'packages/one/src/first.live.test.ts', package: 'packages/one' },
  ])
})

test('the nightly workflow runs them all by pattern, reads only, and takes no secret', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/live-tempo.yml'), 'utf8')
  assert.match(workflow, /run: node scripts\/live\/run\.mjs/)
  // No test file is named in the workflow, so none can be left out of it.
  assert.doesNotMatch(workflow, /\.live\.test\.ts(?!`)/)
  assert.match(workflow, /\npermissions:\n {2}contents: read\n/)
  assert.doesNotMatch(workflow, /secrets\./)
})

/** A run of `runAll` with each file's outcome given, which keeps what it ran and printed. */
async function loop(outcomes) {
  const ran = []
  const said = []
  const tests = Object.keys(outcomes).map((file) => ({ file, package: 'packages/one' }))
  const code = await runAll(
    tests,
    async (test) => {
      ran.push(test.file)
      return outcomes[test.file]
    },
    (line) => said.push(line),
    () => 0,
  )
  return { code, ran, summary: said.slice(said.indexOf('\nLive checks against Moderato')) }
}

test('runs every file after one fails, lists each, and ends red', async () => {
  const { code, ran, summary } = await loop({
    'a.live.test.ts': { status: 0, timedOut: false, stoppedBy: null },
    'b.live.test.ts': { status: 1, timedOut: false, stoppedBy: null },
    'c.live.test.ts': { status: null, timedOut: true, stoppedBy: null },
    'd.live.test.ts': { status: 0, timedOut: false, stoppedBy: null },
  })
  assert.deepEqual(ran, ['a.live.test.ts', 'b.live.test.ts', 'c.live.test.ts', 'd.live.test.ts'])
  assert.equal(code, 1)
  assert.deepEqual(summary, [
    '\nLive checks against Moderato',
    '  passed a.live.test.ts (0s)',
    '  FAILED b.live.test.ts (0s)',
    '  TIMED OUT c.live.test.ts (0s)',
    '  passed d.live.test.ts (0s)',
    '2 of 4 files passed in 0s.',
  ])
})

test('ends green only when every file passed, and red on a file that never started', async () => {
  const passed = await loop({
    'a.live.test.ts': { status: 0, timedOut: false, stoppedBy: null },
    'b.live.test.ts': { status: 0, timedOut: false, stoppedBy: null },
  })
  assert.equal(passed.code, 0)
  assert.equal(passed.summary.at(-1), '2 of 2 files passed in 0s.')
  const unstarted = await loop({
    'a.live.test.ts': { status: null, timedOut: false, stoppedBy: null },
  })
  assert.equal(unstarted.code, 1)
})

test('stops a file at its time limit, with every process it started', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avow-live-hang-'))
  const pidFile = join(dir, 'pid')
  // A command that starts a worker of its own, as a test runner does, and then never ends.
  const hang = [
    "const { spawn } = require('node:child_process')",
    "const worker = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })",
    `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(worker.pid))`,
    'setInterval(() => {}, 1000)',
  ].join('\n')
  const started = Date.now()
  const ran = await runCommand(process.execPath, ['-e', hang], {
    cwd: dir,
    env: process.env,
    limitSeconds: 1,
  })
  assert.deepEqual(ran, { status: null, timedOut: true, stoppedBy: null })
  assert.ok(Date.now() - started < 10_000)
  const worker = Number(readFileSync(pidFile, 'utf8'))
  // The worker goes with the command, so it can't go on spending the faucet.
  const alive = () => {
    try {
      process.kill(worker, 0)
      return true
    } catch {
      return false
    }
  }
  for (let i = 0; i < 50 && alive(); i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(alive(), false)
})

test('answers with the exit status of a file that ends in time', async () => {
  const run = (code) =>
    runCommand(process.execPath, ['-e', `process.exit(${code})`], {
      cwd: tmpdir(),
      env: process.env,
      limitSeconds: 30,
    })
  assert.deepEqual(await run(0), { status: 0, timedOut: false, stoppedBy: null })
  assert.deepEqual(await run(3), { status: 3, timedOut: false, stoppedBy: null })
})

test('stops the run at a file a stop from outside ended, and exits as that signal does', async () => {
  const { code, ran, summary } = await loop({
    'a.live.test.ts': { status: 1, timedOut: false, stoppedBy: null },
    'b.live.test.ts': { status: null, timedOut: false, stoppedBy: 'SIGTERM' },
    'c.live.test.ts': { status: 0, timedOut: false, stoppedBy: null },
  })
  // The file after the stopped one never starts.
  assert.deepEqual(ran, ['a.live.test.ts', 'b.live.test.ts'])
  assert.equal(code, 143)
  assert.equal(stoppedExitCode('SIGINT'), 130)
  assert.deepEqual(summary, [
    '\nLive checks against Moderato',
    '  FAILED a.live.test.ts (0s)',
    '  STOPPED b.live.test.ts (0s)',
    '0 of 2 files passed in 0s.',
    "SIGTERM stopped the run, so 1 file didn't run.",
  ])
})

test('passes a stop from outside to the file and says it came, without ending this process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'avow-live-stop-'))
  const ready = join(dir, 'ready')
  // A command that says when it's running and then never ends, as a hung test runner does.
  const hang = [
    `require('node:fs').writeFileSync(${JSON.stringify(ready)}, '')`,
    'setInterval(() => {}, 1000)',
  ].join('\n')
  const running = runCommand(process.execPath, ['-e', hang], {
    cwd: dir,
    env: process.env,
    limitSeconds: 30,
  })
  for (let i = 0; i < 100 && !existsSync(ready); i++) await new Promise((r) => setTimeout(r, 50))
  assert.ok(existsSync(ready))
  // The stop a cancelled job sends. While the command runs, it reaches the command in place of
  // ending this process.
  process.kill(process.pid, 'SIGTERM')
  const started = Date.now()
  assert.deepEqual(await running, { status: null, timedOut: false, stoppedBy: 'SIGTERM' })
  assert.ok(Date.now() - started < 10_000)
  // Once it has answered, a stop from outside ends this process as Node does by default again.
  assert.equal(process.listenerCount('SIGTERM'), 0)
  assert.equal(process.listenerCount('SIGINT'), 0)
})

test('hands every file its failures to the record, with none for a file that passed', async () => {
  const recorded = []
  const tests = ['a.live.test.ts', 'b.live.test.ts'].map((file) => ({ file, package: 'p' }))
  const failure = { name: 'books $10', lines: ['Error: over the cap'] }
  await runAll(
    tests,
    async (test) =>
      test.file === 'a.live.test.ts'
        ? { status: 0, timedOut: false, stoppedBy: null }
        : { status: 1, timedOut: false, stoppedBy: null, failures: [failure] },
    () => {},
    () => 0,
    (files, stoppedBy) => recorded.push({ files, stoppedBy }),
  )
  assert.equal(recorded.length, 1)
  assert.equal(recorded[0].stoppedBy, null)
  assert.deepEqual(
    recorded[0].files.map((f) => [f.file, f.outcome, f.failures]),
    [
      ['a.live.test.ts', 'passed', []],
      ['b.live.test.ts', 'FAILED', [failure]],
    ],
  )
})
