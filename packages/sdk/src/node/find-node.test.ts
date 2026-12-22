import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findNodeScript, MIN_NODE, NODE_PLACES } from './find-node.js'

const temp = () => mkdtempSync(join(tmpdir(), 'avow find-node '))

/** A file at `path` the shell can run, with the folders above it. */
function runnable(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
  chmodSync(path, 0o755)
  return path
}

/** This test's own Node, linked at `path`, as an install a version manager keeps. */
function nodeAt(path: string): string {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(process.execPath, path)
  return path
}

/** What a Node too old for the server does when it's asked, and a mark if it was ever trusted. */
const tooOld = '#!/bin/sh\n[ "$1" = -e ] && exit 1\necho too-old-ran\n'

/** Runs the script for a server that prints what it was given, with only what `o` names to find. */
function start(o: {
  recorded: string
  places?: readonly string[]
  path?: string
  home?: string
  script?: string
}) {
  const dir = temp()
  const script = join(dir, 'mcp.js')
  writeFileSync(
    script,
    "process.stdin.on('data', (d) => console.log(JSON.stringify([process.argv.slice(2), String(d)])))",
  )
  const finder = runnable(join(dir, 'find-node'), findNodeScript(o.recorded, o.places ?? []))
  return spawnSync(finder, [o.script ?? script, '--agent', 'my agent'], {
    cwd: dir,
    env: { HOME: o.home ?? dir, PATH: o.path ?? '/nowhere' },
    input: 'asked',
    encoding: 'utf8',
  })
}

/** What the server prints once it runs, holding each argument and its whole input. */
const RAN = `${JSON.stringify([['--agent', 'my agent'], 'asked'])}\n`

describe.skipIf(process.platform === 'win32')('the script that finds Node', () => {
  it('runs the Node that set the client up, with its arguments and input whole', () => {
    const done = start({ recorded: nodeAt(join(temp(), "it's here", 'node')) })
    expect(done.stderr).toBe('')
    expect(done.stdout).toBe(RAN)
  })

  it('finds another version nvm keeps once the first is gone, with no PATH to go by', () => {
    const home = temp()
    nodeAt(join(home, '.nvm', 'versions', 'node', 'v24.1.0', 'bin', 'node'))
    const places = NODE_PLACES.filter((p) => p.includes('NVM_DIR'))
    expect(places).toHaveLength(1)
    const gone = join(home, '.nvm', 'versions', 'node', 'v22.12.0', 'bin', 'node')
    expect(start({ recorded: gone, places, home }).stdout).toBe(RAN)
  })

  it('passes over a Node too old for the server, and one that no longer starts', () => {
    const home = temp()
    runnable(join(home, 'a', 'node'), tooOld)
    runnable(join(home, 'b', 'node'), '#!/nowhere/sh\n')
    nodeAt(join(home, 'c', 'node'))
    const done = start({
      recorded: join(home, 'a', 'node'),
      places: ['"$HOME"/b/node', '"$HOME"/c/node'],
      home,
    })
    expect(done.stdout).toBe(RAN)
  })

  it('looks on the PATH last, and never in a relative folder or a node_modules there', () => {
    const planted = temp()
    const mark = '#!/bin/sh\n[ "$1" = -e ] && exit 0\necho planted\n'
    runnable(join(planted, 'node_modules', '.bin', 'node'), mark)
    const real = temp()
    nodeAt(join(real, 'node'))
    const path = [join(planted, 'node_modules', '.bin'), '.', 'node_modules/.bin', '', real]
    expect(start({ recorded: '/nowhere/node', path: path.join(':') }).stdout).toBe(RAN)
    const none = start({ recorded: '/nowhere/node', path: path.slice(0, -1).join(':') })
    expect(none.stdout).toBe('')
    expect(none.status).toBe(1)
  })

  it('says in one line what to install when there is no Node, and nothing on standard output', () => {
    const done = start({ recorded: '/nowhere/node' })
    expect(done.status).toBe(1)
    expect(done.stdout).toBe('')
    expect(done.stderr).toBe(
      "Avow's server needs Node 22.12 or later, and this computer has none it could find. Install it from https://nodejs.org, then restart this app.\n",
    )
  })

  it('says how to put the server back when its file is gone', () => {
    const done = start({ recorded: process.execPath, script: '/nowhere/node/mcp.js' })
    expect(done.status).toBe(1)
    expect(done.stderr).toContain("Avow's server is missing at /nowhere/node/mcp.js.")
    expect(done.stderr).toContain('npx avow-sandbox@latest init')
  })

  it('names no shim, which could download a Node, and asks for the version the package needs', () => {
    expect(NODE_PLACES.filter((p) => /shims|multishells/.test(p))).toEqual([])
    const { engines } = JSON.parse(
      readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
    )
    expect(engines.node).toBe(`>=${MIN_NODE.major}.${MIN_NODE.minor}`)
  })
})
