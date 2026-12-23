import { createHash } from 'node:crypto'

/**
 * The files Avow keeps in the home folder each carry one line that says their version and the
 * sha256 of every byte after that line. A file that was cut short or changed is told from a whole
 * one that way, whichever version is looking.
 */

/** What comes before each kind of file's sealing line, and the words that line starts with. */
const KINDS = {
  server: { first: '', words: '// avow-sandbox MCP server' },
  // The shell reads the first line of a script to know what runs it, so the seal is the second.
  finder: { first: '#!/bin/sh\n', words: '# avow-sandbox find-node' },
} as const
export type SealedKind = keyof typeof KINDS

const sha256Of = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

/** A whole file of this kind, its seal and then `body`. */
export function seal(kind: SealedKind, version: string, body: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new RangeError(`${version} isn't a version`)
  const { first, words } = KINDS[kind]
  return `${first}${words} ${version}, sha256 ${sha256Of(body)}\n${body}`
}

/**
 * Whether a file starts as this kind does, so it's one Avow wrote, whole or not. An agent's records
 * are JSON, so none ever does.
 */
export function opensAs(kind: SealedKind, bytes: Buffer): boolean {
  const opening = Buffer.from(KINDS[kind].first + KINDS[kind].words)
  const length = Math.min(opening.length, bytes.length)
  return bytes.subarray(0, length).equals(opening.subarray(0, length))
}

/** The version of a whole file of this kind, or null for one cut short, changed or something else. */
export function sealedVersion(kind: SealedKind, bytes: Buffer): string | null {
  const { first, words } = KINDS[kind]
  const start = Buffer.byteLength(first)
  const end = bytes.indexOf('\n', start)
  if (end < 0 || bytes.toString('utf8', 0, start) !== first) return null
  const line = bytes.toString('utf8', start, end)
  const read = /^ (\d+\.\d+\.\d+), sha256 ([0-9a-f]{64})$/.exec(line.slice(words.length))
  if (!line.startsWith(words) || read === null) return null
  return read[2] === sha256Of(bytes.subarray(end + 1)) ? (read[1] as string) : null
}
