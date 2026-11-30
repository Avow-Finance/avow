import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { liveTests } from './run.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

test('finds every live test file in this repository, each in a workspace package', () => {
  const found = liveTests(ROOT)
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.endsWith('.live.test.ts'))
    .sort()
  assert.ok(tracked.length > 0)
  assert.deepEqual(
    found.map((t) => t.file),
    tracked,
  )
  for (const { file, package: dir } of found) {
    assert.ok(file.startsWith(`${dir}/`), file)
    assert.ok(existsSync(join(ROOT, dir, 'package.json')), dir)
  }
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
