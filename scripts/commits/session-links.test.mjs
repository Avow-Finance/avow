import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { commitsWithSessionLinks } from './session-links.mjs'

const SCRIPT = fileURLToPath(new URL('./session-links.mjs', import.meta.url))

// The trailer and the link a fixture carries, put together here so no line of this file holds
// one whole.
const TRAILER = `${['Claude', 'Session'].join('-')}: https://${['claude.ai', 'code'].join('/')}/session_fixture`

/** A repository in a temporary folder, with the commits a test gives it. */
function repository() {
  const cwd = mkdtempSync(join(tmpdir(), 'avow-commits-'))
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'A Contributor',
    GIT_AUTHOR_EMAIL: 'contributor@example.com',
    GIT_COMMITTER_NAME: 'A Contributor',
    GIT_COMMITTER_EMAIL: 'contributor@example.com',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  }
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  let files = 0
  /** Commits a new file with this message, and answers with the commit's hash. */
  const commit = (message) => {
    files += 1
    writeFileSync(join(cwd, `file-${files}.txt`), `${files}\n`)
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  commit('Start the repository')
  return { cwd, git, commit }
}

/** Runs the check as CI does, and answers with its exit code and what it said. */
const check = (cwd, range) => {
  const ran = spawnSync(process.execPath, [SCRIPT, range], { cwd, encoding: 'utf8' })
  return { code: ran.status, said: `${ran.stdout}${ran.stderr}` }
}

test('passes a pull request whose commits carry no session link', () => {
  const { cwd, git, commit } = repository()
  git('checkout', '-q', '-b', 'change')
  commit('Give a business id one home\n\nCo-Authored-By: A Model <model@example.com>')
  assert.deepEqual(commitsWithSessionLinks('main..change', cwd), [])
  const { code, said } = check(cwd, 'main..change')
  assert.equal(code, 0)
  assert.match(said, /carry no session links in main\.\.change/)
})

test('fails a pull request whose own merge of main carries the trailer, which is how one reached main', () => {
  const { cwd, git, commit } = repository()
  // The pull request's branch has one clean commit, and main moves on while it's open.
  git('checkout', '-q', '-b', 'change')
  commit('Give a business id one home')
  git('checkout', '-q', 'main')
  commit('Another change lands on main')
  // The branch is brought up to date by merging main, and the merge commit's message carries
  // the trailer. No file changes in it, so only its message says anything.
  git('checkout', '-q', 'change')
  git('merge', '-q', '--no-ff', 'main', '-m', `Merge main into change\n\n${TRAILER}`)
  const merge = git('rev-parse', 'HEAD')
  assert.equal(git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').length, 3)

  assert.deepEqual(commitsWithSessionLinks('main..change', cwd), [
    { hash: merge, subject: 'Merge main into change' },
  ])
  const { code, said } = check(cwd, 'main..change')
  assert.equal(code, 1)
  assert.match(said, /Commit messages carry no session links\. In main\.\.change, these do\./)
  assert.ok(said.includes(`${merge.slice(0, 12)} Merge main into change`))
})

test('fails a merge group whose own merge commit carries a link, whatever the commits under it say', () => {
  const { cwd, git, commit } = repository()
  const base = git('rev-parse', 'HEAD')
  git('checkout', '-q', '-b', 'change')
  commit('A clean commit')
  // The queue's merge commit is the message that lands on main. A squash, or a setting that puts
  // a pull request's description there, would put a link in it with every commit under it clean.
  git('checkout', '-q', '-b', 'queue', 'main')
  git('merge', '-q', '--no-ff', 'change', '-m', `Merge pull request #1\n\n${TRAILER}`)
  const head = git('rev-parse', 'HEAD')
  assert.deepEqual(
    commitsWithSessionLinks(`${base}..${head}`, cwd).map((c) => c.hash),
    [head],
  )
  assert.equal(check(cwd, `${base}..${head}`).code, 1)
})

test('finds a bare link with no trailer, and an older commit under a clean one', () => {
  const { cwd, git, commit } = repository()
  git('checkout', '-q', '-b', 'change')
  const linked = commit(
    `Fix a typo\n\nSee https://${['claude.ai', 'code'].join('/')}/session_fixture`,
  )
  commit('A clean commit on top')
  assert.deepEqual(
    commitsWithSessionLinks('main..change', cwd).map((c) => c.hash),
    [linked],
  )
})

test('refuses to run without one range, and fails on a range git does not know', () => {
  const { cwd } = repository()
  assert.equal(spawnSync(process.execPath, [SCRIPT], { cwd }).status, 2)
  assert.notEqual(check(cwd, 'main..no-such-branch').code, 0)
})
