#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { constants, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { failuresIn } from './failures.mjs'
import { BUYER_BUSINESS, RUN_FIRST, SHARED_BUSINESS } from './shared-business.mjs'

/**
 * Runs every live test file against Tempo's Moderato testnet, one after another. A live test is
 * any file named `*.live.test.ts`, found by that name, so a new one runs each night with no list
 * to add it to. Each makes its keys at run time and takes its fees from the testnet faucet, so the
 * run needs no secret.
 *
 * Every file runs even after one fails, so a night's run shows everything a Tempo upgrade broke,
 * and the run fails if any file did. A stop from outside, such as the job being cancelled, ends
 * the run after the file it stopped, and the run exits as a process that signal stopped. They run
 * one at a time, which keeps the faucet's work small and each file's time its own. A file that
 * runs past its time limit is stopped and counted as failed, so one that hangs can't take the
 * job's whole hour and leave no summary.
 *
 * Before the first file, it registers two sandbox businesses for the whole run, as
 * `shared-business.mjs` says: the shared one, which every file that needs a business takes in
 * place of registering its own, and the run's buyer, which the files that buy from Avow's test
 * sellers take. A run registers those two and one for each file that says why it needs its own,
 * inside the sandbox's daily limits for one client.
 *
 * When `AVOW_LIVE_RESULTS` names a file, it writes there what each file did and the first lines of
 * each failing test's error, which the workflow hands to the job that opens an issue when a
 * scheduled run fails.
 */

/** The setting that names the file the run's results are written to. */
export const RESULTS_FILE = 'AVOW_LIVE_RESULTS'

/** The name that makes a test file a live one. */
export const LIVE_PATTERN = '*.live.test.ts'

/**
 * How long one file may run. A full run of every file took under 22 minutes, and the job has an
 * hour, so a file that hangs still leaves time for the rest and the summary.
 */
export const FILE_LIMIT_SECONDS = 20 * 60

/** How long registering the run's business may take, which is a few transactions on Moderato. */
const BUSINESS_LIMIT_SECONDS = 5 * 60

/** How long a stopped file has to end before every process it started is killed. */
const GRACE_SECONDS = 30

/** The workspace package a file belongs to: the nearest folder above it with a `package.json`. */
function packageOf(root, file) {
  for (let dir = dirname(file); dir !== '.' && dir !== '/'; dir = dirname(dir)) {
    if (existsSync(join(root, dir, 'package.json'))) return dir
  }
  throw new Error(`${file} is in no workspace package, so nothing knows how to run it.`)
}

/**
 * Every live test file git tracks under `root`, each with its package, in the order they run: the
 * files in `first` in its order, then the rest by name.
 */
export function liveTests(root, first = Object.keys(RUN_FIRST)) {
  const files = execFileSync('git', ['ls-files', '--', LIVE_PATTERN], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
    .sort()
  const rank = (file) => (first.includes(file) ? first.indexOf(file) : first.length)
  return files
    .map((file, at) => ({ file, at }))
    .sort((a, b) => rank(a.file) - rank(b.file) || a.at - b.at)
    .map(({ file }) => ({ file, package: packageOf(root, file) }))
}

/** Signals every process in a group, and says nothing when the group has already ended. */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal)
  } catch {}
}

/** The exit code of a process a signal stopped, as a shell reports it: 130 for SIGINT. */
export const stoppedExitCode = (signal) => 128 + constants.signals[signal]

/**
 * Runs a command with its own output, and answers with its exit status, whether it ran out of
 * time, and the signal that stopped the run from outside, or null. The command leads a process
 * group of its own, so the time limit stops what it started as well: a test runner's workers would
 * otherwise go on spending the faucet after the runner ends.
 *
 * While the command runs, a SIGINT or SIGTERM sent to this process reaches the group in place of
 * ending this process, so the caller learns of it from `stoppedBy` and has to stop too.
 */
export function runCommand(command, args, { cwd, env, limitSeconds }) {
  return new Promise((done) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit', detached: true })
    let timedOut = false
    let stoppedBy = null
    let kill
    // Ends the group, and kills what's left of it once the grace runs out.
    const stop = () => {
      signalGroup(child.pid, 'SIGTERM')
      clearTimeout(kill)
      kill = setTimeout(() => signalGroup(child.pid, 'SIGKILL'), GRACE_SECONDS * 1000)
    }
    // A stop from outside, such as the job being cancelled, reaches the group too.
    const stopFrom = (signal) => {
      stoppedBy ??= signal
      stop()
    }
    process.on('SIGINT', stopFrom)
    process.on('SIGTERM', stopFrom)
    const limit = setTimeout(() => {
      timedOut = true
      stop()
    }, limitSeconds * 1000)
    const end = (status) => {
      clearTimeout(limit)
      clearTimeout(kill)
      process.off('SIGINT', stopFrom)
      process.off('SIGTERM', stopFrom)
      // What the command left running when it was stopped goes with it.
      if (timedOut || stoppedBy) signalGroup(child.pid, 'SIGKILL')
      done({ status, timedOut, stoppedBy })
    }
    child.on('error', () => end(null))
    child.on('exit', (code) => end(code))
  })
}

/**
 * Runs one live file with vitest in its own package, allowed to spend the faucet's test tokens,
 * with the run's two businesses named, each named as missing when it couldn't be made. Vitest
 * prints as it always does and also writes a JSON report under `dir`, which gives the file's
 * failures.
 */
async function runFile(root, test, businesses, dir, at) {
  const report = join(dir, `report-${at}.json`)
  const ran = await runCommand(
    'pnpm',
    [
      'exec',
      'vitest',
      'run',
      relative(test.package, test.file),
      '--reporter=default',
      '--reporter=json',
      `--outputFile=${report}`,
    ],
    {
      cwd: join(root, test.package),
      // The tests skip themselves unless this says they may spend the faucet's test tokens.
      env: {
        ...process.env,
        AVOW_LIVE_TEMPO: '1',
        [SHARED_BUSINESS]: businesses.shared ?? '',
        [BUYER_BUSINESS]: businesses.buyer ?? '',
      },
      limitSeconds: FILE_LIMIT_SECONDS,
    },
  )
  let failures = []
  try {
    failures = failuresIn(JSON.parse(readFileSync(report, 'utf8')), test.file)
  } catch {
    // A file stopped at its time limit may leave no report, and its outcome still says so.
  }
  return { ...ran, failures }
}

/**
 * Registers one of the run's businesses in a folder of its own under `dir`, and answers with the
 * folder, or null, and the signal that stopped the run while it was registering, or null. `what`
 * is what the log calls it, and `name` the business's own name.
 */
async function makeBusiness(dir, folder, what, name) {
  const business = join(dir, folder, '.avow')
  mkdirSync(join(dir, folder))
  console.log(`\n== ${what}`)
  const made = await runCommand(
    process.execPath,
    [fileURLToPath(new URL('./shared-business.mjs', import.meta.url)), business, name],
    { cwd: dir, env: process.env, limitSeconds: BUSINESS_LIMIT_SECONDS },
  )
  if (made.stoppedBy) return { business: null, stoppedBy: made.stoppedBy }
  if (made.status === 0) return { business, stoppedBy: null }
  console.error(
    made.timedOut
      ? `Registering it ran out of time, so every file that needs it fails. (${what})`
      : `It couldn't be registered, so every file that needs it fails. (${what})`,
  )
  return { business: null, stoppedBy: null }
}

/**
 * Runs each file with `run`, every one even after a failure, then prints a line for each and
 * answers with the exit code: 0 when every file passed, and 1 when any failed or ran out of time.
 * A file a stop from outside ended is the last to run, and the code is then the one a process that
 * signal stopped exits with. `record` is handed every file's result, failures among them.
 */
export async function runAll(tests, run, log = console.log, now = Date.now, record = () => {}) {
  const results = []
  let stoppedBy = null
  for (const test of tests) {
    log(`\n== ${test.file}`)
    const started = now()
    const ran = await run(test)
    results.push({
      ...test,
      outcome: ran.stoppedBy
        ? 'STOPPED'
        : ran.timedOut
          ? 'TIMED OUT'
          : ran.status === 0
            ? 'passed'
            : 'FAILED',
      seconds: Math.round((now() - started) / 1000),
      failures: ran.failures ?? [],
    })
    if (ran.stoppedBy) {
      stoppedBy = ran.stoppedBy
      break
    }
  }
  log('\nLive checks against Moderato')
  for (const r of results) log(`  ${r.outcome} ${r.file} (${r.seconds}s)`)
  const passed = results.filter((r) => r.outcome === 'passed').length
  const total = results.reduce((sum, r) => sum + r.seconds, 0)
  log(`${passed} of ${results.length} files passed in ${total}s.`)
  record(results, stoppedBy)
  if (stoppedBy) {
    const left = tests.length - results.length
    log(`${stoppedBy} stopped the run, so ${left} ${left === 1 ? 'file' : 'files'} didn't run.`)
    return stoppedExitCode(stoppedBy)
  }
  return passed === results.length ? 0 : 1
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const tests = liveTests(root)
  // A pattern that finds nothing would pass every night and check nothing.
  if (tests.length === 0) {
    console.error(`No file matches ${LIVE_PATTERN}, so there is nothing to check.`)
    return 1
  }
  // Each business's folder holds its sealed key, made for this run, and goes when the run ends.
  const dir = mkdtempSync(join(tmpdir(), 'avow-live-'))
  try {
    const resultsFile = process.env[RESULTS_FILE]
    const write = (files, stoppedBy, business) => {
      if (resultsFile) writeFileSync(resultsFile, JSON.stringify({ business, stoppedBy, files }))
    }
    const shared = await makeBusiness(
      dir,
      'shared',
      'One sandbox business for the run',
      'Live Checks',
    )
    // A run stopped while it registered runs no file.
    const buyer = shared.stoppedBy
      ? shared
      : await makeBusiness(
          dir,
          'buyer',
          "A second, the run's buyer, for the files that buy from test sellers",
          'Live Checks Buyer',
        )
    const stoppedBy = shared.stoppedBy ?? buyer.stoppedBy
    if (stoppedBy) {
      write([], stoppedBy, false)
      return stoppedExitCode(stoppedBy)
    }
    const businesses = { shared: shared.business, buyer: buyer.business }
    const made = businesses.shared !== null && businesses.buyer !== null
    let at = 0
    const code = await runAll(
      tests,
      (test) => runFile(root, test, businesses, dir, at++),
      console.log,
      Date.now,
      (files, stopped) => write(files, stopped, made),
    )
    return code !== 0 ? code : made ? 0 : 1
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main()
