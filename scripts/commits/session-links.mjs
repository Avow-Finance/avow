#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

/**
 * Commit messages carry no session links. This repo is public, and a link to the session a commit
 * was written in, or to any other private page of the assistant that helped write it, tells a
 * reader nothing about the change.
 *
 * `node scripts/commits/session-links.mjs <range>` reads the message of every commit in a git
 * range, merge commits and every commit behind one among them. It exits with 1 when a message
 * holds what `linkIn` matches, and names each such commit by its hash alone, so a link in a
 * message is never copied into a public log. It exits with 2 when it couldn't read the range.
 *
 * It matches what it's written to match, and no more: a trailer, a session id and a link to one
 * site, in the spellings below. Another tool's links, or a spelling nobody thought of, pass. It
 * reads commit messages only, so a pull request's title and description are a reviewer's to read.
 */

/**
 * The commit on main that every range starts after. Nine commits at or before it carry a session
 * line, from before anything read commit messages, and no pull request can change them. A pull
 * request stacked on an older base would otherwise fail on history it didn't write.
 */
export const READ_AFTER = '11a7c4de8d7987ca1e58ca010f4e8e2cb0a847e2'

/** A dash as a message might spell one: a hyphen, a non-breaking hyphen, a dash or a minus. */
const DASH = '[-_\\u2010-\\u2015\\u2212]'

/**
 * What a message may not hold.
 *
 * - `trailer`: the session trailer's key, with a hyphen as it's written, or with a space, an
 *   underscore or another dash before the colon that makes it a trailer.
 * - `link`: any link to the assistant's site, a session, a chat, a shared page or an artifact,
 *   with or without a port, a trailing dot or doubled slashes.
 * - `id`: a session id by itself, with no link around it.
 *
 * The first two are tested with every space and line break taken out, so a link wrapped across
 * lines is still one link. An id is tested with them left in, since without them a name such as
 * `session_id` runs into the words after it and reads as an id.
 */
const JOINED = {
  trailer: new RegExp(`claude-session|claude${DASH}?session[:=]`),
  link: /claude\.ai\.?(?::[0-9]+)?\/+[0-9a-z_~%@-]/,
}
const SESSION_ID = /session_(?=[0-9a-z]*[0-9])[0-9a-z]{16,}/

/**
 * A message as a reader sees it: in lower case, without the characters that take no room on a
 * page, and with a percent escape for a printable character read as that character.
 */
function seen(message) {
  return message
    .toLowerCase()
    .replace(/[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, '')
    .replace(/%([2-7][0-9a-f])/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)))
}

/** What a message holds that it may not, by name, or null when it holds none of them. */
export function linkIn(message) {
  const text = seen(message)
  const joined = text.replace(/\s/g, '')
  for (const [name, pattern] of Object.entries(JOINED)) if (pattern.test(joined)) return name
  return SESSION_ID.test(text) ? 'id' : null
}

/** What a failed read throws, so whoever catches it says so and prints nothing git wrote. */
export class RangeUnread extends Error {
  constructor() {
    super("The commits in that range couldn't be read, so nothing was checked.")
    this.name = 'RangeUnread'
  }
}

/** Runs git and answers with what it wrote, or null when it failed or wrote too much to hold. */
function git(args, cwd) {
  const ran = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    // Git's own words about a range are kept out of the log too.
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return ran.error || ran.status !== 0 ? null : ran.stdout
}

/**
 * Every commit in a range whose message holds a session link, newest first, as its hash and which
 * kind it holds. It reads each commit reachable from the range's head, through every parent of a
 * merge. Commits at or before `after` are left out when the repository has that commit. A range
 * git can't read, or a read that fails part way, throws `RangeUnread` with nothing of what was
 * read.
 */
export function commitsWithSessionLinks(range, cwd = process.cwd(), after = READ_AFTER) {
  const known = after !== null && git(['cat-file', '-e', `${after}^{commit}`], cwd) !== null
  // A record is a hash on a line of its own and then the whole message, and NUL ends a record,
  // which is the one byte no commit message can hold.
  const log = git(
    ['log', '-z', '--format=%H%n%B', range, ...(known ? [`^${after}`] : []), '--'],
    cwd,
  )
  if (log === null) throw new RangeUnread()
  return log
    .split('\0')
    .filter((record) => record !== '')
    .flatMap((record) => {
      const at = record.indexOf('\n')
      const hash = at < 0 ? record : record.slice(0, at)
      const holds = linkIn(at < 0 ? '' : record.slice(at + 1))
      return holds ? [{ hash, holds }] : []
    })
}

function main(args) {
  const [range, ...more] = args
  if (!range || more.length > 0) {
    console.error('Give one git range, such as origin/main..HEAD.')
    return 2
  }
  let found
  try {
    found = commitsWithSessionLinks(range)
  } catch {
    // Nothing of the failure is printed, since what git read before it failed may hold a link.
    console.error(new RangeUnread().message)
    return 2
  }
  if (found.length === 0) {
    console.log('Commit messages carry no session links in that range.')
    return 0
  }
  // Only the hash is printed. The message is what holds the link, its first line included.
  console.error('Commit messages carry no session links. These commits do.')
  for (const { hash, holds } of found) console.error(`  ${hash.slice(0, 12)} (${holds})`)
  console.error(
    'Reword each message to drop it, with git commit --amend for the newest or git rebase for an older one, then push again.',
  )
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
