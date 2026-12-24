import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../test/temp.js'
import { inProjectAt } from './choose-node.js'
import { findNodeScript, MIN_NODE, nodePlaces, SHARED_FOLDERS, WHICH } from './find-node.js'

const temp = () => tempFolder('avow find-node ')

/** A file at `path` the shell can run, with the folders above it. */
function runnable(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  chmodSync(path, 0o755)
  return path
}

/** This test's own Node under another path, as a program there that isn't a link. */
const nodeAt = (path: string): string =>
  runnable(path, `#!/bin/sh\nexec '${process.execPath}' "$@"\n`)

/** A Node that says it is `version`, whatever asks it. */
const nodeSaying = (path: string, version: string): string =>
  runnable(
    path,
    `#!/bin/sh
if [ "$1" = -e ]; then
  exec '${process.execPath}' -e "Object.defineProperty(process.versions, 'node', { value: '${version}' }); $2"
fi
exec '${process.execPath}' "$@"
`,
  )

/** Runs the script for a server that prints what it was given, with only what `o` names to find. */
function start(o: {
  recorded?: string
  places?: readonly string[]
  path?: string
  home?: string | null
  cwd?: string
  args?: string[]
}) {
  const dir = temp()
  const script = join(dir, 'mcp.js')
  writeFileSync(
    script,
    "process.stdin.on('data', (d) => console.log(JSON.stringify([process.argv.slice(2), String(d), process.env.PATH])))",
  )
  const text = findNodeScript({
    version: '1.0.0',
    node: o.recorded ?? null,
    places: o.places ?? [],
  })
  const finder = runnable(join(dir, 'find-node'), text)
  return spawnSync(finder, o.args ?? [script, '--agent', 'my agent'], {
    cwd: o.cwd ?? dir,
    env: {
      ...(o.home === null ? {} : { HOME: o.home ?? dir }),
      PATH: o.path ?? '/nowhere',
    },
    input: 'asked',
    encoding: 'utf8',
  })
}

/** What the server prints once it runs: each argument, its whole input and the client's PATH. */
const ran = (path = '/nowhere') => `${JSON.stringify([['--agent', 'my agent'], 'asked', path])}\n`

describe.skipIf(process.platform === 'win32')('the script that finds Node', () => {
  it("runs the Node that set the client up, with its arguments, input and the client's PATH", () => {
    const done = start({ recorded: nodeAt(join(temp(), "it's here", 'node')) })
    expect(done.stderr).toBe('')
    expect(done.stdout).toBe(ran())
  })

  it('finds another version nvm keeps once the first is gone, with no PATH to go by', () => {
    const home = temp()
    nodeAt(join(home, '.nvm/versions/node/v24.1.0/bin/node'))
    const places = nodePlaces().filter((p) => p.includes('/.nvm'))
    expect(places).toHaveLength(1)
    const gone = join(home, '.nvm/versions/node/v22.12.0/bin/node')
    expect(start({ recorded: gone, places, home }).stdout).toBe(ran())
  })

  it('takes a Node from 22.12 on, and passes over an older one and one that no longer starts', () => {
    const runs = (version: string) =>
      start({ recorded: nodeSaying(join(temp(), 'node'), version) }).stdout === ran()
    for (const version of ['22.12.0', '22.13.1', '23.0.0', '100.1.0']) {
      expect(runs(version), version).toBe(true)
    }
    for (const version of ['22.11.9', '22.2.0', '21.99.0', '9.12.0']) {
      expect(runs(version), version).toBe(false)
    }
    const home = temp()
    runnable(join(home, 'b/node'), '#!/nowhere/sh\n')
    nodeAt(join(home, 'c/node'))
    expect(start({ places: ['"$HOME"/b/node', '"$HOME"/c/node'], home }).stdout).toBe(ran())
  })

  it('never takes a relative folder on the PATH, wherever it leads', () => {
    const work = temp()
    mkdirSync(join(work, 'in'))
    nodeAt(join(work, 'outside/node'))
    const cwd = join(work, 'in')
    expect(start({ path: '../outside', cwd, home: work }).stdout).toBe('')
    // The same folder by its full path is in the home folder and no project, so it's taken.
    const path = join(work, 'outside')
    expect(start({ path, cwd, home: work }).stdout).toBe(ran(path))
  })

  it("passes over a manager's shim, which can download a Node, by its folder and by what it is", () => {
    const home = temp()
    const mark = join(home, 'downloaded')
    const shim = `#!/bin/sh\ntouch '${mark}'\nexec '${process.execPath}' "$@"\n`
    runnable(join(home, '.volta/bin/volta-shim'), shim)
    symlinkSync('volta-shim', join(home, '.volta/bin/node'))
    runnable(join(home, '.asdf/shims/node'), shim)
    symlinkSync(join(home, '.asdf/shims'), join(home, 'linked'))
    const path = ['.volta/bin', '.asdf/shims', 'linked'].map((f) => join(home, f)).join(':')
    expect(start({ home, path }).stdout).toBe('')
    expect(start({ home, recorded: join(home, '.volta/bin/node') }).stdout).toBe('')
    expect(existsSync(mark)).toBe(false)
  })

  it('looks under no folder of the root when the client gives no HOME', () => {
    const planted = temp()
    nodeAt(join(planted, 'node'))
    // With HOME read as nothing, this place would be a folder at the root of the disk.
    expect(start({ home: null, places: [`"$HOME"'${planted}/node'`] }).stdout).toBe('')
  })

  it("uses the system's own tools, whatever the client's PATH holds under their names", () => {
    const planted = temp()
    const mark = join(planted, 'ran')
    for (const tool of ['readlink', 'dirname', 'basename']) {
      runnable(join(planted, tool), `#!/bin/sh\ntouch '${mark}'\n`)
    }
    nodeAt(join(planted, 'node'))
    expect(start({ path: planted }).stdout).toBe(ran(planted))
    expect(existsSync(mark)).toBe(false)
  })

  it('prints the Node it would use, and starts nothing, when asked which', () => {
    const node = nodeAt(join(temp(), 'node'))
    const done = start({ recorded: node, args: [WHICH] })
    expect(done.stdout).toBe(`${node}\n`)
  })

  it('says in one line what to install when there is no Node, and nothing on standard output', () => {
    const done = start({ recorded: '/nowhere/node' })
    expect(done.status).toBe(1)
    expect(done.stdout).toBe('')
    expect(done.stderr).toBe(
      "Avow's server needs Node 22.12 or later, and this computer has none it could find outside this project. Install it from https://nodejs.org, then restart this app.\n",
    )
  })

  it('says how to put the server back when its file is gone', () => {
    const done = start({ recorded: process.execPath, args: ['/nowhere/node/mcp.js'] })
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("Avow's server is missing at /nowhere/node/mcp.js.")
    // The one command that puts it back and touches no client's agent.
    expect(done.stderr).toContain('npx avow-sandbox@latest update')
    expect(done.stderr).not.toContain('init')
  })
})

describe('where the script looks', () => {
  it('asks for the version the package needs', () => {
    const { engines } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    )
    expect(engines.node).toBe(`>=${MIN_NODE.major}.${MIN_NODE.minor}`)
  })

  it('names MacPorts, nix-darwin and each manager, and never a shim', () => {
    const places = nodePlaces().join('\n')
    expect(places).toContain('/opt/local/bin/node')
    expect(places).toContain('/run/current-system/sw/bin/node')
    expect(places).toContain('/etc/profiles/per-user/')
    expect(places).toContain('/.config/nvm"/versions/node/')
    expect(places).not.toMatch(/shims|multishells|\.volta"?\/bin/)
  })

  it("writes in a manager's folder that a variable moved, unless a project moved it", () => {
    const env = { NVM_DIR: '/data/my nvm', VOLTA_HOME: '/work/app/volta', FNM_DIR: 'fnm' }
    const places = nodePlaces(env, (f) => f.startsWith('/work/app/'))
    expect(places[0]).toBe("'/data/my nvm'/versions/node/*/bin/node")
    expect(places.join('\n')).not.toMatch(/\/work\/app|^fnm/m)
  })
})

/**
 * The rule on what counts as a project's own Node, which the script holds in shell and the commands
 * hold in `inProjectAt`. Each case is a Node's path from a home folder, and whether a client or a
 * command running in `work/app/sub` may take it. Nothing marks `work/app` as a project.
 */
const CASES: [string, boolean][] = [
  ['tools/node', true],
  ['workshop/node', true],
  ['.nvm/versions/node/v24.0.0/bin/node', true],
  ['elsewhere/.venv/bin/node', false],
  ['work/app/.venv/bin/node', false],
  ['work/other/node', false],
  ['work/app/tools/node', false],
  ['work/app/sub/node', false],
  ['work/app/sub/deep/node', false],
  ['work/app/node_modules/.bin/node', false],
  ['lib/node_modules/node/bin/node', false],
  ['links/into-app/node', false],
]

describe.skipIf(process.platform === 'win32')("a project's own Node", () => {
  const world = () => {
    const home = temp()
    mkdirSync(join(home, 'work/app/sub'), { recursive: true })
    mkdirSync(join(home, 'elsewhere/.venv'), { recursive: true })
    writeFileSync(join(home, 'elsewhere/.venv/pyvenv.cfg'), '')
    mkdirSync(join(home, 'links'))
    symlinkSync(join(home, 'work/app/tools'), join(home, 'links/into-app'))
    for (const [path] of CASES) if (!path.startsWith('links/')) nodeAt(join(home, path))
    return { home, cwd: join(home, 'work/app/sub') }
  }

  it('is passed over on the PATH by the script and by the commands alike', () => {
    const { home, cwd } = world()
    for (const [path, may] of CASES) {
      const folder = dirname(join(home, path))
      expect(start({ home, cwd, path: folder }).stdout === ran(folder), path).toBe(may)
      expect(!inProjectAt(cwd, join(home, path), home), path).toBe(may)
    }
  })

  it('shares the folders neither side counts, word for word', () => {
    const text = findNodeScript({ version: '1.0.0', node: null, places: [] })
    expect(text).toContain(`${SHARED_FOLDERS.join(' | ')}) ours=$runs_in ;;`)
  })

  it('is never what running in the home folder makes of a Node kept there', () => {
    const { home } = world()
    const folder = join(home, 'tools')
    expect(start({ home, cwd: home, path: folder }).stdout).toBe(ran(folder))
    expect(inProjectAt(home, join(folder, 'node'), home)).toBe(false)
    expect(inProjectAt('/', '/usr/bin/node', home)).toBe(false)
    // A folder that holds much besides the project is no part of it, and any other above it is.
    expect(inProjectAt('/usr/local/src/app', '/usr/local/bin/node', home)).toBe(false)
    expect(inProjectAt('/code/app/sub', '/code/app/bin/node', home)).toBe(true)
    expect(inProjectAt('/code/app/sub', '/code/bin/node', home)).toBe(true)
  })
})
