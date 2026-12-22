import { createHash, randomBytes } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SANDBOX_DIR, SERVER_FOLDER } from './agent-home.js'
import { findNodeScript } from './find-node.js'
import type { ServerStart } from './mcp-clients.js'
import { readServerHeader } from './server-header.js'

/**
 * The copy of the MCP server every client starts, kept in the home folder under `.avow/server`. A
 * line that named the package where npx unpacked it would stop working once npm cleared its cache,
 * and would change under the client each time npx fetched a newer version. The copy changes only
 * when a person runs `init`, `agent use`, `mcp add` or `update`, and it comes from the package that
 * command runs from, so nothing here downloads anything.
 *
 * - `node/mcp.js` is the server as one file, which the SDK's build writes.
 * - `find-node` starts it with a Node that can run it, on macOS and Linux.
 * - `package.json` says the file is an ES module, whatever a `package.json` above it says.
 *
 * Every client shares the one copy. Each file is written beside its place and renamed over it, so a
 * command that's stopped part way leaves the old copy whole, and two at once leave one or the other.
 */

/** Where the copy's files are, for a home folder. */
export function lastingPaths(home: string = homedir()) {
  const dir = join(home, SANDBOX_DIR, SERVER_FOLDER)
  return {
    dir,
    // The same ending the package's own server has, so every version reads the line as Avow's.
    script: join(dir, 'node', 'mcp.js'),
    finder: join(dir, 'find-node'),
    manifest: join(dir, 'package.json'),
  }
}

/** What keeping the copy did. */
export type KeptServer = {
  /** How a client starts the copy. */
  start: ServerStart
  /** The version the copy is at now. */
  version: string
  dir: string
} & (
  | {
      /** `made` where there was none, `repaired` where the one there was damaged, and `same`. */
      did: 'made' | 'repaired' | 'same'
    }
  | {
      /**
       * `updated` and `moved_back` replaced a whole copy of the version `other`, and `kept` left a
       * newer copy there, since this command carries the older version `other`.
       */
      did: 'updated' | 'moved_back' | 'kept'
      other: string
    }
)

/** The server as the package this command runs from carries it. */
const CARRIED = fileURLToPath(new URL('../server/mcp.js', import.meta.url))

/** The version of a whole server file, or null for one cut short, changed or not a server. */
function wholeVersion(bytes: Buffer): string | null {
  const end = bytes.indexOf('\n')
  const header = end < 0 ? null : readServerHeader(bytes.toString('utf8', 0, end))
  if (header === null) return null
  const sha256 = createHash('sha256')
    .update(bytes.subarray(end + 1))
    .digest('hex')
  return sha256 === header.sha256 ? header.version : null
}

/** A file's bytes, or null where there's no such file. */
function bytesOf(file: string): Buffer | null {
  try {
    return readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Whether a version comes before another, by each number in turn. */
function isOlder(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number)) as [number[], number[]]
  const at = x.findIndex((n, i) => n !== y[i])
  return at >= 0 && (x[at] as number) < (y[at] as number)
}

/** Writes a file whole: beside its place, onto the disk, then renamed over what was there. */
function writeWhole(file: string, content: Buffer | string, mode: number): void {
  const temporary = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    const fd = openSync(temporary, 'wx', mode)
    try {
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** How old a temporary file is before no command can still be writing it, in ms. */
const LEFT_BEHIND_MS = 60 * 60 * 1000

/** Removes the temporary files a stopped command left beside `file`. */
function clearLeftBehind(file: string): void {
  for (const name of readdirSync(dirname(file))) {
    if (!name.startsWith(`${basename(file)}.`) || !name.endsWith('.tmp')) continue
    const left = join(dirname(file), name)
    const at = statSync(left, { throwIfNoEntry: false })?.mtimeMs
    if (at !== undefined && Date.now() - at > LEFT_BEHIND_MS) rmSync(left, { force: true })
  }
}

/**
 * The Node a client's line names on Windows, where there's no script to find one: the one running
 * this command, by the path it was started from, which an upgrade keeps. fnm starts Node through a
 * link that goes with the terminal, so that one is followed to the install behind it.
 */
function nodeOnWindows(node: string): string {
  return /[\\/]fnm_multishells[\\/]/.test(node) ? realpathSync.native(node) : node
}

/**
 * Keeps the server this command carries as the copy every client starts, and says what it did. A
 * newer copy already there stays unless `allowOlder`, so a command from an old npx cache never
 * brings an old version back. A copy that's damaged is replaced by whichever version this is. It
 * throws where the folder can't be written, and leaves the copy there as it was.
 */
export function keepServer(
  o: {
    home?: string
    allowOlder?: boolean
    platform?: NodeJS.Platform
    node?: string
    carried?: string
  } = {},
): KeptServer {
  const { home, allowOlder = false, platform = process.platform, node = process.execPath } = o
  const bytes = bytesOf(o.carried ?? CARRIED)
  const version = bytes === null ? null : wholeVersion(bytes)
  if (bytes === null || version === null) {
    throw new Error(
      "This copy of Avow doesn't carry the server whole. Run it as npx avow-sandbox@latest instead.",
    )
  }
  const paths = lastingPaths(home)
  mkdirSync(dirname(paths.script), { recursive: true, mode: 0o700 })
  chmodSync(paths.dir, 0o700)
  clearLeftBehind(paths.script)

  const held = bytesOf(paths.script)
  const was = held === null ? null : wholeVersion(held)
  const kept = was !== null && isOlder(version, was) && !allowOlder
  // The manifest goes first, so no moment has a server Node would read as another kind of file.
  writeWhole(paths.manifest, '{ "type": "module" }\n', 0o600)
  const same = held?.equals(bytes) === true
  if (!kept && !same) writeWhole(paths.script, bytes, 0o600)
  const windows = platform === 'win32'
  if (!windows) writeWhole(paths.finder, findNodeScript(node), 0o700)

  const at = {
    start: { command: windows ? nodeOnWindows(node) : paths.finder, script: paths.script },
    dir: paths.dir,
  }
  if (kept) return { ...at, version: was, did: 'kept', other: version }
  if (same) return { ...at, version, did: 'same' }
  if (held === null) return { ...at, version, did: 'made' }
  // The same version with other bytes is a damaged copy, or a build of it made on this machine.
  if (was === null || was === version) return { ...at, version, did: 'repaired' }
  return { ...at, version, did: isOlder(version, was) ? 'moved_back' : 'updated', other: was }
}

/** What a command says when the copy couldn't be kept, so it set nothing up. */
export const notKeptWords = (error: unknown): string =>
  `Avow's server couldn't be kept in your home folder, so nothing was set up. ${error instanceof Error ? error.message : String(error)}`

/** What keeping the copy did, in a sentence, or null when nothing changed. */
export function keptServerLine(kept: KeptServer): string | null {
  switch (kept.did) {
    case 'made':
      return `Avow's server ${kept.version} is kept in ${kept.dir}, so clearing npm's cache won't stop it. Nothing updates it by itself. npx avow-sandbox@latest update does.`
    case 'updated':
      return `Updated Avow's server from ${kept.other} to ${kept.version}, in ${kept.dir}.`
    case 'moved_back':
      return `Moved Avow's server back from ${kept.other} to ${kept.version}, in ${kept.dir}.`
    case 'repaired':
      return `Avow's server in ${kept.dir} wasn't the ${kept.version} this command carries, so it was replaced.`
    case 'kept':
      return `Kept Avow's server at ${kept.version}, newer than the ${kept.other} this command carries.`
    case 'same':
      return null
  }
}

/** The same for a command that sets one client up, whose update reaches every other client too. */
export function setUpLine(kept: KeptServer): string | null {
  const line = keptServerLine(kept)
  return kept.did === 'updated'
    ? `${line} Every other client that starts it gets the new one at its next restart.`
    : line
}
