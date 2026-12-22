import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { findNodeScript, MIN_NODE, SHARED_FOLDERS, WHICH } from './find-node.js'

/**
 * Which Node runs Avow's server beside an agent's key. The one running this command is the natural
 * choice, except where a project supplied it: npm's `node` package puts a Node of its own in
 * `node_modules`, and `npx` run there starts that one. Recording it would hand every client a Node
 * the project chose, so Avow looks in the usual places instead.
 */

/** The folder this process started in, before a leading `--dir` moves it. */
const STARTED_IN = (() => {
  try {
    return process.cwd()
  } catch {
    // The folder is gone, so nothing in it can supply a Node.
    return null
  }
})()

/** The folders this command runs for, where any project it was started from is found. */
export function startFolders(env: NodeJS.ProcessEnv = process.env): string[] {
  // npm says in INIT_CWD where its own command ran, which a script's folder can differ from.
  const all = [STARTED_IN, process.cwd(), env.INIT_CWD]
  return [...new Set(all.filter((f): f is string => typeof f === 'string' && isAbsolute(f)))]
}

const realOr = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/**
 * Whether a Node came with a project: under any `node_modules`, in a Python virtual environment,
 * or under `folder`, where a command started, or a folder above it. The home folder, the folders
 * it's in and `SHARED_FOLDERS` are no project themselves, since every version manager keeps its
 * installs under them.
 */
export function inProjectAt(folder: string, path: string, home: string): boolean {
  const file = realOr(path)
  const under = (f: string, dir: string) => f.startsWith(dir.endsWith(sep) ? dir : dir + sep)
  const paths = [path, file]
  if (paths.some((f) => /[\\/]node_modules[\\/]/.test(f))) return true
  if (paths.some((f) => existsSync(join(dirname(dirname(f)), 'pyvenv.cfg')))) return true
  const start = realOr(folder)
  const top = realOr(home)
  for (let here = start; dirname(here) !== here; here = dirname(here)) {
    if (here === top || under(top, here)) continue
    if (here !== start && (SHARED_FOLDERS as readonly string[]).includes(here)) continue
    if (paths.some((f) => under(f, here))) return true
  }
  return false
}

/** The Node chosen, and the one passed over because a project supplied it, or null. */
export interface ChosenNode {
  node: string
  passedOver: string | null
}

/** Whether a Node starts and is new enough to run the server. */
function runsServer(node: string): boolean {
  const { major, minor } = MIN_NODE
  const asked = spawnSync(node, ['-p', 'process.versions.node'], { encoding: 'utf8' })
  const [a = 0, b = 0] = (asked.stdout ?? '').split('.').map(Number)
  return a > major || (a === major && b >= minor)
}

/** The first Node the script finds with nothing recorded in it, run from `folder`. */
function found(places: readonly string[], folder: string, env: NodeJS.ProcessEnv): string | null {
  const script = findNodeScript({ version: '0.0.0', node: null, places })
  const ran = spawnSync('/bin/sh', ['-s', '--', WHICH], {
    input: script,
    cwd: folder,
    env,
    encoding: 'utf8',
  })
  return ran.status === 0 ? ran.stdout.replace(/\n$/, '') : null
}

/**
 * The Node to record for every client: `node`, the one running this command, unless a project any
 * of `folders` is in supplied it, and then the first one the usual places hold. It throws where
 * there's no other, so a client is never given a line that can't start.
 */
export function chooseNode(o: {
  node: string
  folders: readonly string[]
  home: string
  env: NodeJS.ProcessEnv
  windows: boolean
  places: readonly string[]
}): ChosenNode {
  const inProject = (path: string) => o.folders.some((f) => inProjectAt(f, path, o.home))
  if (!inProject(o.node)) return { node: o.node, passedOver: null }
  let other: string | null
  if (o.windows) {
    const usual = join(o.env.ProgramFiles ?? 'C:\\Program Files', 'nodejs', 'node.exe')
    other = existsSync(usual) && runsServer(usual) ? usual : null
  } else {
    other = found(o.places, o.folders[0] ?? '/', { ...o.env, HOME: o.home })
  }
  if (other === null || inProject(other)) {
    throw new Error(
      `This command runs on a Node inside a project, ${o.node}, which Avow won't run beside your agent's key, and it found no other from ${MIN_NODE.major}.${MIN_NODE.minor} on. Run it again from your home folder, or install Node from https://nodejs.org first.`,
    )
  }
  return { node: other, passedOver: o.node }
}
