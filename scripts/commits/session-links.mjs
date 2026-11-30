#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * Commit messages carry no session links. This repo is public, and a link to the session a commit
 * was written in is a private address that tells a reader nothing about the change.
 *
 * `node scripts/commits/session-links.mjs <range>` reads every commit in a git range, merge
 * commits among them, and exits with 1 when a message holds a session trailer or a link to a
 * coding session. CI runs it over a pull request's own commits, and over a merge group's commits
 * with the queue's merge commit, which is the message that lands on main.
 */

/** What a commit message may not hold: a session trailer, or a link to a coding session. */
export const SESSION_LINK = /Claude-Session|claude\.ai\/code/i

/**
 * Every commit in a range whose message holds a session link, newest first, as its hash and the
 * first line of its message. A range that names no commit git knows throws.
 */
export function commitsWithSessionLinks(range, cwd = process.cwd()) {
  // A record is a hash, a NUL, the whole message, and a mark no message holds.
  const log = execFileSync('git', ['log', '--format=%H%x00%B%x01', range, '--'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return log
    .split('\x01')
    .map((record) => record.replace(/^\n/, '').split('\x00'))
    .filter(([hash, message]) => hash && SESSION_LINK.test(message ?? ''))
    .map(([hash, message]) => ({ hash, subject: (message ?? '').split('\n')[0] ?? '' }))
}

function main(args) {
  const [range, ...more] = args
  if (!range || more.length > 0) {
    console.error('Give one git range, such as origin/main..HEAD.')
    return 2
  }
  const found = commitsWithSessionLinks(range)
  if (found.length === 0) {
    console.log(`Commit messages carry no session links in ${range}.`)
    return 0
  }
  console.error(`Commit messages carry no session links. In ${range}, these do.`)
  for (const { hash, subject } of found) console.error(`  ${hash.slice(0, 12)} ${subject}`)
  console.error(
    'Reword each message to drop the link, with git commit --amend for the newest or git rebase for an older one, then push again.',
  )
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
