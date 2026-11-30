#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Runs every live test file against Tempo's Moderato testnet, one after another. A live test is
 * any file named `*.live.test.ts`, found by that name, so a new one runs each night with no list
 * to add it to. Each makes its keys at run time and takes its fees from the testnet faucet, so the
 * run needs no secret.
 *
 * Every file runs even after one fails, so a night's run shows everything a Tempo upgrade broke,
 * and the run fails if any file did. They run one at a time, which keeps the faucet's work small
 * and each file's time its own.
 */

/** The name that makes a test file a live one. */
export const LIVE_PATTERN = '*.live.test.ts'

/** The workspace package a file belongs to: the nearest folder above it with a `package.json`. */
function packageOf(root, file) {
  for (let dir = dirname(file); dir !== '.' && dir !== '/'; dir = dirname(dir)) {
    if (existsSync(join(root, dir, 'package.json'))) return dir
  }
  throw new Error(`${file} is in no workspace package, so nothing knows how to run it.`)
}

/** Every live test file git tracks under `root`, in order, each with its package. */
export function liveTests(root) {
  return execFileSync('git', ['ls-files', '--', LIVE_PATTERN], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .sort()
    .map((file) => ({ file, package: packageOf(root, file) }))
}

function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const tests = liveTests(root)
  // A pattern that finds nothing would pass every night and check nothing.
  if (tests.length === 0) {
    console.error(`No file matches ${LIVE_PATTERN}, so there is nothing to check.`)
    return 1
  }
  const results = []
  for (const test of tests) {
    console.log(`\n== ${test.file}`)
    const started = Date.now()
    const ran = spawnSync('pnpm', ['exec', 'vitest', 'run', relative(test.package, test.file)], {
      cwd: join(root, test.package),
      stdio: 'inherit',
      // The tests skip themselves unless this says they may spend the faucet's test tokens.
      env: { ...process.env, AVOW_LIVE_TEMPO: '1' },
    })
    results.push({
      ...test,
      ok: ran.status === 0,
      seconds: Math.round((Date.now() - started) / 1000),
    })
  }
  console.log('\nLive checks against Moderato')
  for (const r of results) console.log(`  ${r.ok ? 'passed' : 'FAILED'} ${r.file} (${r.seconds}s)`)
  const failed = results.filter((r) => !r.ok)
  const total = results.reduce((sum, r) => sum + r.seconds, 0)
  console.log(`${results.length - failed.length} of ${results.length} files passed in ${total}s.`)
  return failed.length === 0 ? 0 : 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main())
