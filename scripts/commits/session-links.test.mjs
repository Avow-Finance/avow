import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { commitsWithSessionLinks, linkIn, RangeUnread } from './session-links.mjs'

const SCRIPT = fileURLToPath(new URL('./session-links.mjs', import.meta.url))

// The pieces a fixture's link is put together from, so no line of this file holds one whole.
const KEY = ['Claude', 'Session'].join('-')
const HOST = ['claude', 'ai'].join('.')
const SESSION = `https://${HOST}/code/session_fixture`
const TRAILER = `${KEY}: ${SESSION}`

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
    // The message is read from a file outside the repository, so a byte no shell argument
    // carries reaches git whole and the file is never committed.
    const file = join(mkdtempSync(join(tmpdir(), 'avow-message-')), 'message')
    writeFileSync(file, message)
    git('commit', '-q', '--cleanup=verbatim', '-F', file)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  commit('Start the repository')
  return { cwd, git, commit }
}

/** Runs the check as CI does, and answers with its exit code and what it said. */
const check = (cwd, range, env = process.env) => {
  const ran = spawnSync(process.execPath, [SCRIPT, range], { cwd, encoding: 'utf8', env })
  return { code: ran.status, said: `${ran.stdout}${ran.stderr}` }
}
const hashes = (found) => found.map((c) => c.hash)

test('passes a pull request whose commits carry no session link', () => {
  const { cwd, git, commit } = repository()
  git('checkout', '-q', '-b', 'change')
  commit('Give a business id one home\n\nCo-Authored-By: A Model <model@example.com>')
  assert.deepEqual(commitsWithSessionLinks('main..change', cwd), [])
  const { code, said } = check(cwd, 'main..change')
  assert.equal(code, 0)
  assert.match(said, /carry no session links in that range/)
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
    { hash: merge, holds: 'trailer' },
  ])
  const { code, said } = check(cwd, 'main..change')
  assert.equal(code, 1)
  assert.match(said, /Commit messages carry no session links\. These commits do\./)
  assert.ok(said.includes(`${merge.slice(0, 12)} (trailer)`))
})

test('names a commit by its hash alone, so a link in its first line never reaches the log', () => {
  const { cwd, git, commit } = repository()
  git('checkout', '-q', '-b', 'change')
  const linked = commit(`See ${SESSION} for how this was written`)
  const { code, said } = check(cwd, 'main..change')
  assert.equal(code, 1)
  assert.ok(said.includes(linked.slice(0, 12)))
  // Nothing of the message is printed: the link, its host, or the words around it.
  assert.ok(!said.includes(HOST))
  assert.ok(!said.includes('session_fixture'))
  assert.ok(!said.includes('how this was written'))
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
  assert.deepEqual(hashes(commitsWithSessionLinks(`${base}..${head}`, cwd)), [head])
  assert.equal(check(cwd, `${base}..${head}`).code, 1)
})

test("reads a pull request's own commits in a merge group, behind the merge's second parent", () => {
  const { cwd, git, commit } = repository()
  const base = git('rev-parse', 'HEAD')
  git('checkout', '-q', '-b', 'change')
  const linked = commit(`A commit of the pull request\n\n${TRAILER}`)
  commit('A clean commit on top of it')
  // The queue's own merge commit is clean. The linked commit is reachable only through the
  // merge's second parent, which a read of first parents alone would never follow.
  git('checkout', '-q', '-b', 'queue', 'main')
  git('merge', '-q', '--no-ff', 'change', '-m', 'Merge pull request #1')
  const head = git('rev-parse', 'HEAD')
  assert.deepEqual(git('rev-list', '--first-parent', `${base}..${head}`).split('\n'), [head])
  assert.deepEqual(hashes(commitsWithSessionLinks(`${base}..${head}`, cwd)), [linked])
  assert.equal(check(cwd, `${base}..${head}`).code, 1)
})

test('finds a link after a control byte in a message, which once hid everything after it', () => {
  const { cwd, git, commit } = repository()
  git('checkout', '-q', '-b', 'change')
  // The byte the check once split its records on, then the exact trailer.
  const hidden = commit(`A message with a control byte\n\n\x01\n${TRAILER}`)
  const clean = commit('A clean commit\n\n\x01 and nothing else')
  assert.notEqual(clean, hidden)
  assert.deepEqual(commitsWithSessionLinks('main..change', cwd), [
    { hash: hidden, holds: 'trailer' },
  ])
  assert.equal(check(cwd, 'main..change').code, 1)
})

test('matches the trailer key however it is spelled, and the plain words around it pass', () => {
  for (const key of [
    KEY,
    KEY.toLowerCase(),
    KEY.replace('-', ' '),
    KEY.replace('-', '_'),
    KEY.replace('-', '‑'),
    KEY.replace('-', '–'),
    KEY.replace('-', ''),
  ]) {
    assert.equal(linkIn(`Fix a typo\n\n${key}: abc`), 'trailer', JSON.stringify(key))
  }
  // The exact key is found wherever it's written, as the grep a person runs finds it.
  assert.equal(linkIn(`Remove the ${KEY} line from a note`), 'trailer')
  // Talking about a session, with no trailer and no link, is no session link.
  assert.equal(linkIn('Say what a Claude session keeps between runs'), null)
  assert.equal(linkIn('Co-Authored-By: Claude Example 1.0 <noreply@example.com>'), null)
})

test("matches a link to the assistant's site however it is written", () => {
  const links = {
    plain: SESSION,
    'no scheme': `${HOST}/code/abc`,
    'wrapped across lines': `https://${HOST}/co\nde/session_\n  fixture`,
    'doubled slashes': `https://${HOST}//code/abc`,
    'a port': `https://${HOST}:443/code/abc`,
    'a trailing dot': `https://${HOST}./code/abc`,
    'a percent-encoded slash': `https://${HOST}%2Fcode%2Fabc`,
    'a zero-width character': `https://${HOST.replace('.', '​.')}/code/abc`,
    'upper case': `HTTPS://${HOST.toUpperCase()}/CODE/ABC`,
    // Any other page there is as private as a session, so each of these fails too.
    'a chat': `https://${HOST}/chat/abc`,
    'a shared page': `https://${HOST}/share/abc`,
    'an artifact': `https://${HOST}/artifact/abc`,
  }
  for (const [how, link] of Object.entries(links)) {
    assert.equal(linkIn(`Fix a typo\n\nSee ${link}.`), 'link', how)
  }
  // The site named with no page, and another site, are no link to a private page.
  assert.equal(linkIn(`Works with the app at ${HOST}.`), null)
  assert.equal(linkIn('See https://example.com/code/abc and https://claude.com/claude-code'), null)
})

test('matches a session id with no link around it, and no name that only starts like one', () => {
  const id = ['session', '01ABCDEFGHJKLMNPQRSTUV'].join('_')
  assert.equal(linkIn(`Written in ${id}`), 'id')
  assert.equal(linkIn(`Written in ${id.toUpperCase()}`), 'id')
  // Names in code that start the same way, with the words that follow them.
  assert.equal(linkIn('Read session_id from the folder and keep it for the next run'), null)
  assert.equal(linkIn('Rename session_authorization_expiry_seconds to something shorter'), null)
  assert.equal(linkIn('Keep session_abcdefghijklmnopqrstuvwxyz as a constant name'), null)
})

test('leaves out what was on main before the check, and still reads what came after', () => {
  const { cwd, git, commit } = repository()
  // Main holds a commit with a session line from before anything read commit messages.
  const old = commit(`An old commit on main\n\n${TRAILER}`)
  const after = commit('The next commit on main')
  // A pull request stacked on a base from before both, which merges main in to catch up.
  git('checkout', '-q', '-b', 'stacked', `${old}^`)
  commit('A clean commit of the pull request')
  git('merge', '-q', '--no-ff', 'main', '-m', 'Merge main into stacked')
  const range = `${old}^..stacked`
  // With nothing left out it would fail on a commit it can't change.
  assert.deepEqual(hashes(commitsWithSessionLinks(range, cwd, null)), [old])
  assert.deepEqual(commitsWithSessionLinks(range, cwd, after), [])
  // A link the pull request itself adds is still found.
  const linked = commit(`A new commit\n\n${TRAILER}`)
  assert.deepEqual(hashes(commitsWithSessionLinks(range, cwd, after)), [linked])
  // A repository without that commit, such as a fixture, reads the whole range.
  assert.deepEqual(hashes(commitsWithSessionLinks(range, cwd, '0'.repeat(40))), [linked, old])
})

test('says nothing of what it read when git fails part way, and exits with 2', () => {
  const { cwd } = repository()
  // A git that writes a commit with a link and then fails, as a read cut short would.
  const bin = mkdtempSync(join(tmpdir(), 'avow-git-'))
  const hash = 'a'.repeat(40)
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\nprintf '%s\\n%s\\0' '${hash}' 'Half a log ${TRAILER}'\necho 'fatal: ${SESSION}' >&2\nexit 1\n`,
  )
  chmodSync(join(bin, 'git'), 0o755)
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` }
  const { code, said } = check(cwd, 'main..change', env)
  assert.equal(code, 2)
  assert.equal(said.trim(), "The commits in that range couldn't be read, so nothing was checked.")
  assert.throws(() => commitsWithSessionLinks('main..no-such-branch', cwd), RangeUnread)
})

test('refuses to run without one range, and exits with 2 on a range git does not know', () => {
  const { cwd } = repository()
  assert.equal(spawnSync(process.execPath, [SCRIPT], { cwd }).status, 2)
  const { code, said } = check(cwd, 'main..no-such-branch')
  assert.equal(code, 2)
  assert.ok(!said.includes('fatal'))
})
