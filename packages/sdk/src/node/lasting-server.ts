import { randomBytes } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseNode, inProjectAt, startFolders } from './choose-node.js'
import { findNodeScript, nodePlaces } from './find-node.js'
import { isLockText, SERVER_LOCK, waitForLock } from './listen-lock.js'
import type { ServerStart } from './mcp-clients.js'
import { ownPath } from './own-files.js'
import { opensAs, sealedVersion } from './sealed-file.js'

/**
 * The copy of the MCP server every client starts, kept in the home folder's `.avow-server`. A line
 * that named the package where npx unpacked it would stop working once npm cleared its cache,
 * and would change under the client each time npx fetched a newer version. The copy changes only
 * when a person runs `init`, `agent use`, `mcp add` or `update`, and it comes from the package that
 * command runs from, so nothing here downloads anything.
 *
 * - `node/mcp.js` is the server as one file, which the SDK's build writes.
 * - `find-node` starts it with a Node that can run it, on macOS and Linux.
 * - `package.json` says the file is an ES module, whatever a `package.json` above it says.
 *
 * Every client shares the one copy. One command changes it at a time, and each file is written
 * beside its place and renamed over it, so a command that's stopped part way leaves a server that
 * starts. The server and `find-node` go together, so an older command changes neither.
 *
 * It has a folder of its own beside `.avow`, which holds the agents' keys. An `agent adopt` from
 * before this copy existed moves whatever it doesn't know out of the home folder's `.avow`, and a
 * person can delete this folder without losing a key.
 */

/** The folder in the home folder that holds the copy. */
const SERVER_DIR = '.avow-server'

/** Where the copy's files are, for a home folder. */
export function lastingPaths(home: string = homedir()) {
  const dir = join(home, SERVER_DIR)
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
  /** The Node a project supplied, passed over for the one in `node`, or null where none was. */
  passedOver: string | null
  /** The Node the copy starts with first, or null where this command left the copy as it was. */
  node: string | null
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

/** The manifest's whole text. */
const MANIFEST = '{ "type": "module" }\n'

/**
 * What the commands write in the copy's folder, by name, their temporary files among them, and how
 * each file's content is told from anything else. A name alone doesn't say a file is Avow's, since
 * an agent's own files can be links to one here, its key among them.
 */
const WRITTEN: readonly { name: RegExp; ours: (bytes: Buffer) => boolean }[] = [
  { name: /^node\/mcp\.js(?:\.\d+-[0-9a-f]+\.tmp)?$/, ours: (b) => opensAs('server', b) },
  { name: /^find-node(?:\.\d+-[0-9a-f]+\.tmp)?$/, ours: (b) => opensAs('finder', b) },
  {
    name: /^package\.json(?:\.\d+-[0-9a-f]+\.tmp)?$/,
    ours: (b) => MANIFEST.startsWith(b.toString('utf8')),
  },
  { name: /^server\.lock(?:\.\d+\.tmp)?$/, ours: (b) => isLockText(b.toString('utf8')) },
]

/**
 * Whether the file at `name` in the copy's folder is one the commands wrote, by its content too. One
 * that's gone by now, as another command's lock can be, holds nothing to lose.
 */
function isWritten(dir: string, name: string): boolean {
  const kind = WRITTEN.find((w) => w.name.test(name))
  if (kind === undefined) return false
  const stats = lstatSync(join(dir, name), { throwIfNoEntry: false })
  if (stats !== undefined && !stats.isFile()) return false
  const bytes = bytesOf(join(dir, name))
  // A power cut can leave a file of zeros, which holds nothing to lose either.
  return bytes === null || bytes.every((b) => b === 0) || kind.ours(bytes)
}

/**
 * Writes a file whole: beside its place, onto the disk, then renamed over what was there. `ready`
 * runs just before the rename and throws where the file may no longer be replaced.
 */
function writeWhole(
  file: string,
  content: Buffer | string,
  mode: number,
  ready: () => void,
): void {
  const temporary = `${file}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    const fd = openSync(temporary, 'wx', mode)
    try {
      writeFileSync(fd, content)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    ready()
    renameSync(temporary, file)
  } catch (error) {
    rmSync(temporary, { force: true })
    throw error
  }
}

/** How old a temporary file is before no command can still be writing it, in ms. */
const LEFT_BEHIND_MS = 60 * 60 * 1000

/** Removes the temporary files a stopped command left beside the server's file. */
function clearLeftBehind({ dir, script }: ReturnType<typeof lastingPaths>): void {
  for (const name of readdirSync(dirname(script))) {
    if (!name.endsWith('.tmp') || !isWritten(dir, `node/${name}`)) continue
    const left = join(dirname(script), name)
    const at = lstatSync(left, { throwIfNoEntry: false })?.mtimeMs
    if (at !== undefined && Date.now() - at > LEFT_BEHIND_MS) rmSync(left, { force: true })
  }
}

/**
 * The Node a client's line names on Windows, where there's no script to find one, by the path it was
 * started from, which an upgrade keeps. fnm starts Node through a link that goes with the terminal,
 * so that one is followed to the install behind it.
 */
function nodeOnWindows(node: string): string {
  return /[\\/]fnm_multishells[\\/]/.test(node) ? realpathSync.native(node) : node
}

/**
 * Checks each step on the way to the copy, and each file of it, is this user's own, and that each
 * file holds what Avow's commands write. It runs before the lock is taken, since the lock's own file
 * is one a command replaces.
 */
function checkOwn(home: string): void {
  const { dir, script, finder, manifest } = lastingPaths(home)
  ownPath(home, 'folder')
  if (!ownPath(dir, 'folder')) return
  ownPath(dirname(script), 'folder')
  for (const file of [script, finder, manifest, join(dir, SERVER_LOCK)]) {
    const there = ownPath(file, 'file')
    if (there && !isWritten(dir, relative(dir, file).split(sep).join('/'))) {
      throw new Error(foreignWords(file))
    }
  }
}

/** What a command says of a file in the copy's folder that holds something else. */
const foreignWords = (file: string): string =>
  `${file} holds something Avow's commands didn't write there, which could be an agent's key, so nothing in that folder was changed or deleted. Move it somewhere else, then run this again.`

/**
 * Runs `change` while no other command changes the copy, once each step to it is checked. `change`
 * calls what it's given just before each file it replaces or deletes, which throws once another
 * command holds the lock, as when a person removed it by hand while this one was paused.
 */
async function changingServer<T>(home: string, change: (ready: () => void) => T): Promise<T> {
  const { dir, script } = lastingPaths(home)
  checkOwn(home)
  mkdirSync(dirname(script), { recursive: true, mode: 0o700 })
  // Made just now or not, what's there has to be this user's before anything is written in it.
  checkOwn(home)
  const lock = await waitForLock(dir, SERVER_LOCK)
  if (!lock.ok) {
    throw new Error(`${lock.why} Once you're sure none is, remove ${lock.file} and run this again.`)
  }
  try {
    return change(() => {
      if (lock.holds()) return
      throw new Error(
        'Another command changed it at the same time, so this one stopped. Run it again.',
      )
    })
  } finally {
    lock.release()
  }
}

/** What a test replaces of this machine and package. */
export interface KeepOptions {
  home?: string
  allowOlder?: boolean
  platform?: NodeJS.Platform
  node?: string
  carried?: string
  folders?: readonly string[]
  env?: NodeJS.ProcessEnv
  places?: readonly string[]
}

/**
 * Keeps the server this command carries as the copy every client starts, and says what it did. A
 * newer copy already there stays whole, `find-node` with it, unless `allowOlder`, so a command from
 * an old npx cache never brings an old version back. A copy that's damaged is replaced by whichever
 * version this is. It throws where the copy can't be kept safely, and leaves what was there.
 */
export async function keepServer(o: KeepOptions = {}): Promise<KeptServer> {
  const { allowOlder = false, node = process.execPath, env = process.env } = o
  const windows = (o.platform ?? process.platform) === 'win32'
  const folders = o.folders ?? startFolders(env)
  const bytes = bytesOf(o.carried ?? CARRIED)
  const version = bytes === null ? null : sealedVersion('server', bytes)
  if (bytes === null || version === null) {
    throw new Error(
      "This copy of Avow doesn't carry the server whole. Run it as npx avow-sandbox@latest instead.",
    )
  }
  // The home folder can be reached through a link of the system's own, such as /home.
  const home = realpathSync(o.home ?? homedir())
  const paths = lastingPaths(home)
  const places =
    o.places ?? nodePlaces(env, (f) => folders.some((from) => inProjectAt(from, f, home)))
  const choose = () => chooseNode({ node, folders, home, env, windows, places })
  return changingServer(home, (ready) => {
    clearLeftBehind(paths)
    const held = bytesOf(paths.script)
    const was = held === null ? null : sealedVersion('server', held)
    if (was !== null && isOlder(version, was) && !allowOlder) {
      const finder = bytesOf(paths.finder)
      if (!windows && (finder === null || sealedVersion('finder', finder) === null)) {
        throw new Error(
          `Avow's server here is ${was}, newer than this command's ${version}, and the script that starts it is damaged. Run npx avow-sandbox@latest update to repair it.`,
        )
      }
      // On Windows the client's own line names Node, so it's chosen for a newer copy too.
      const chosen = windows ? choose() : { node: null, passedOver: null }
      const command = chosen.node === null ? paths.finder : nodeOnWindows(chosen.node)
      const start = { command, script: paths.script }
      return { start, dir: paths.dir, version: was, did: 'kept', other: version, ...chosen }
    }
    const chosen = choose()
    // The manifest goes first, so no moment has a server Node would read as another kind of file.
    writeWhole(paths.manifest, MANIFEST, 0o600, ready)
    const same = held?.equals(bytes) === true
    if (!same) writeWhole(paths.script, bytes, 0o600, ready)
    if (!windows) {
      const finder = findNodeScript({ version, node: chosen.node, places })
      writeWhole(paths.finder, finder, 0o700, ready)
    }
    const at = {
      start: {
        command: windows ? nodeOnWindows(chosen.node) : paths.finder,
        script: paths.script,
      },
      dir: paths.dir,
      version,
      ...chosen,
    }
    if (same) return { ...at, did: 'same' }
    if (held === null) return { ...at, did: 'made' }
    // The same version with other bytes is a damaged copy, or a build of it made on this machine.
    if (was === null || was === version) return { ...at, did: 'repaired' }
    return { ...at, did: isOlder(version, was) ? 'moved_back' : 'updated', other: was }
  })
}

/**
 * Deletes the copy, and says whether there was one. It deletes only the files the commands wrote,
 * by name and by content. Anything else in the folder could be a person's, an agent's key among it,
 * so then it deletes nothing and throws, naming what it found.
 */
export async function removeServer(given: string = homedir()): Promise<boolean> {
  const home = realpathSync(given)
  const { dir } = lastingPaths(home)
  if (!ownPath(dir, 'folder')) return false
  await changingServer(home, (ready) => {
    const held = readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((f) =>
      f.split(sep).join('/'),
    )
    const files = held.filter((f) => f !== 'node')
    const other = files.find((f) => !isWritten(dir, f))
    if (other !== undefined) throw new Error(foreignWords(join(dir, other)))
    // The lock goes last, so no other command starts on a folder that's half gone.
    for (const file of files) {
      if (file === SERVER_LOCK) continue
      ready()
      rmSync(join(dir, file), { force: true })
    }
    // Neither goes unless it's empty, so a file that arrived meanwhile stays.
    rmdirSync(join(dir, 'node'))
    ready()
    rmSync(join(dir, SERVER_LOCK), { force: true })
    rmdirSync(dir)
  })
  return true
}

/** What a command says when the copy couldn't be kept, so it changed nothing. */
export const notKeptWords = (error: unknown): string =>
  `Avow's server couldn't be kept in your home folder, so nothing changed. ${error instanceof Error ? error.message : String(error)}`

/** What keeping the copy did, or null when nothing changed that a person needs to know. */
export function keptServerLine(kept: KeptServer): string | null {
  const did = didLine(kept)
  // A person who ran this in a project hears that the project's Node was left out, every time.
  const passed =
    kept.passedOver === null
      ? null
      : `This folder's project has a Node of its own, ${kept.passedOver}, which Avow won't run beside your agent's key. Avow's server starts with ${kept.node} instead.`
  return [did, passed].filter((l) => l !== null).join(' ') || null
}

function didLine(kept: KeptServer): string | null {
  switch (kept.did) {
    case 'made':
      return `Avow's server ${kept.version} is kept in ${kept.dir}, so clearing npm's cache won't stop it. ${kept.passedOver === null ? `It starts with the Node at ${kept.node}. ` : ''}Nothing updates it by itself. npx avow-sandbox@latest update does.`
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
