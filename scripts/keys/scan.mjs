#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * No file git tracks holds a private key, a service's token or a file that keeps keys.
 *
 * `node scripts/keys/scan.mjs [folder]` reads every file git tracks in a repository, this one by
 * default, and exits with 1 when one holds what `findingsIn` or `pathFinding` matches. It names each
 * finding by file, line and kind, and never prints the text it matched, so a key that reached a
 * commit isn't copied into a public log as well. It exits with 2 when it couldn't list the files.
 *
 * It matches what it's written to match, and no more. A wallet key is 32 bytes of hex, which is
 * what every hash looks like too, so it counts as a key only where a name ending in key, secret or
 * seed is set to it. A key under any other name, or split across lines, passes. A line that has to
 * hold a match, such as a published test vector, says `key-scan: allow` on that same line.
 */

/** What a line says to be left out, with the reason a reviewer reads beside it. */
export const ALLOW = 'key-scan: allow'

/** The most a file can hold and still be read, which no source file comes near. */
const MOST_BYTES = 4 * 1024 * 1024

/**
 * What a line may not hold, by kind.
 *
 * - `wallet-key`: 32 bytes of hex, with or without `0x`, set with `=` or `:` to a name that ends in
 *   key, secret or seed, as in `APPROVAL_KEY=0x...` or `"rootKey": "0x..."`. A name that only
 *   starts with one of them, such as `keyAuthorizedIn`, holds a hash and passes.
 * - `pem-key`: the first line of a PEM private key of any kind.
 * - The rest are the shapes each service gives its tokens.
 */
const LINE_RULES = {
  'wallet-key': /(?:key|secret|seed)["'`]?\s*[:=]\s*["'`]?(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/i,
  'pem-key': /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  'npm-token': /\bnpm_[A-Za-z0-9]{36}\b/,
  'github-token': /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})/,
  'anthropic-key': /\bsk-ant-[A-Za-z0-9_-]{20,}/,
  'openrouter-key': /\bsk-or-v1-[0-9a-f]{64}\b/,
  'aws-access-key': /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
}

/**
 * What a file's path may not be, by kind. The SDK and the quickstarts keep keys in `.avow` and in
 * `.avow-` folders, and a `.env` file is where a key is most often pasted. An example file of
 * settings, `.env.example`, is the one `.env` file a repository may hold.
 */
const PATH_RULES = {
  'key-folder': /(?:^|\/)\.avow(?:-[^/]+)?\//,
  'env-file': /(?:^|\/)\.env(?:\.(?!example$)[^/]+)?$/,
  'keys-file': /(?:^|\/)keys\.json$/,
  'key-file': /\.(?:pem|p12|pfx)$|(?:^|\/)id_(?:rsa|dsa|ecdsa|ed25519)$/,
}

/** Each line of a file's text that holds a key or a token, by its number and kind. */
export function findingsIn(text) {
  const found = []
  text.split('\n').forEach((line, i) => {
    if (line.includes(ALLOW)) return
    for (const [kind, pattern] of Object.entries(LINE_RULES)) {
      if (pattern.test(line)) found.push({ line: i + 1, kind })
    }
  })
  return found
}

/** The kind of file a path names that keeps keys, or null when it names none. */
export function pathFinding(path) {
  for (const [kind, pattern] of Object.entries(PATH_RULES)) if (pattern.test(path)) return kind
  return null
}

/** What a failed listing throws, so whoever catches it says so and checks nothing. */
export class FilesUnlisted extends Error {
  constructor() {
    super("The files git tracks couldn't be listed, so nothing was checked.")
    this.name = 'FilesUnlisted'
  }
}

/** Every file git tracks under `cwd`, as paths relative to it. */
function trackedFiles(cwd) {
  const ran = spawnSync('git', ['ls-files', '-z'], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (ran.error || ran.status !== 0) throw new FilesUnlisted()
  return ran.stdout.split('\0').filter((path) => path !== '')
}

/**
 * Every finding in the files git tracks under `cwd`, as the file, the line or null for the path
 * itself, and the kind. A file git tracks but the folder lacks, such as one deleted and not yet
 * committed, is left out, and so is one too large to be source or holding a NUL byte, which makes
 * it binary.
 */
export function scan(cwd = process.cwd()) {
  return trackedFiles(cwd).flatMap((file) => {
    const byPath = pathFinding(file)
    const found = byPath ? [{ file, line: null, kind: byPath }] : []
    let text
    try {
      if (statSync(join(cwd, file)).size > MOST_BYTES) return found
      text = readFileSync(join(cwd, file), 'utf8')
    } catch {
      return found
    }
    if (text.includes('\0')) return found
    return [...found, ...findingsIn(text).map((f) => ({ file, ...f }))]
  })
}

function main(args) {
  const [folder, ...more] = args
  if (more.length > 0) {
    console.error('Give at most one folder, the repository to read.')
    return 2
  }
  let found
  try {
    found = scan(folder ?? process.cwd())
  } catch {
    console.error(new FilesUnlisted().message)
    return 2
  }
  if (found.length === 0) {
    console.log('No file git tracks holds a key, a token or a file that keeps keys.')
    return 0
  }
  // Only where and what kind is printed. The line is what holds the key.
  console.error('No file git tracks may hold a key, a token or a file that keeps keys. These do.')
  for (const { file, line, kind } of found) {
    console.error(`  ${file}${line === null ? '' : `:${line}`} (${kind})`)
  }
  console.error(
    `Take each one out of the commit and treat it as seen, so replace the key or token it holds. A line that has to hold one, such as a published test vector, says "${ALLOW}" on the same line.`,
  )
  return 1
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)))
