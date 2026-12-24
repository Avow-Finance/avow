import { type SpawnSyncReturns, spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  chownSync,
  copyFileSync,
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../test/temp.js'
import {
  keepServer,
  keptServerLine,
  lastingPaths,
  removeServer,
  setUpLine,
} from './lasting-server.js'
import { SERVER_LOCK } from './listen-lock.js'
import { ownPath } from './own-files.js'
import { seal, sealedVersion } from './sealed-file.js'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist')
const CLI = join(DIST, 'node', 'cli.js')
const BUILT = join(DIST, 'server', 'mcp.js')
const VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version

const temp = () => tempFolder('avow lasting ')

/** A server file as a package of `version` carries it. */
function carried(version: string, body = `console.log(${JSON.stringify(version)})\n`): string {
  const file = join(temp(), 'mcp.js')
  writeFileSync(file, seal('server', version, body))
  return file
}

const leftovers = (home: string) =>
  readdirSync(lastingPaths(home).dir, { recursive: true }).filter((f) => /\.tmp$/.test(String(f)))

/** Runs a module's code in a process of its own, with `hook` run before anything it imports. */
function inProcess(code: string, hook = '', shell?: string) {
  const args = [
    ...(hook === '' ? [] : ['--import', `data:text/javascript,${encodeURIComponent(hook)}`]),
    '--input-type=module',
    '-e',
    code,
  ]
  return shell === undefined
    ? spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
    : spawn('/bin/sh', ['-c', `${shell}; exec "$0" "$@"`, process.execPath, ...args], {
        stdio: ['ignore', 'pipe', 'inherit'],
      })
}

const finished = (child: ReturnType<typeof inProcess>) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    let out = ''
    child.stdout?.on('data', (d) => {
      out += d
    })
    child.on('close', (code) => done({ code, out }))
  })

/** Code that keeps the server file `from` in `home`, for a process of its own. */
const keeping = (home: string, from: string) =>
  `import { keepServer } from ${JSON.stringify(join(DIST, 'node', 'lasting-server.js'))}
   await keepServer({ home: ${JSON.stringify(home)}, carried: ${JSON.stringify(from)} })`

/** A hook that replaces calls of `node:fs`, given as statements over `fs` and `real`. */
const patching = (statements: string) =>
  `import fs from 'node:fs'
   import { syncBuiltinESMExports } from 'node:module'
   const real = { ...fs }
   ${statements}
   syncBuiltinESMExports()`

describe('the kept server', () => {
  it('is made once, only its user can change it, and a client starts it through the finder', async () => {
    const home = temp()
    const paths = lastingPaths(home)
    const kept = await keepServer({ home, carried: carried('1.2.3'), platform: 'linux' })
    expect(kept).toEqual({
      did: 'made',
      version: '1.2.3',
      dir: paths.dir,
      start: { command: paths.finder, script: paths.script },
      node: process.execPath,
      passedOver: null,
    })
    expect(paths.script).toMatch(/[\\/]node[\\/]mcp\.js$/)
    expect(leftovers(home)).toEqual([])
    const again = await keepServer({ home, carried: carried('1.2.3'), platform: 'linux' })
    expect(again.did).toBe('same')
    expect(keptServerLine(again)).toBeNull()
  })

  it("is kept outside .avow, whose agents' keys it never sits beside and agent adopt moves", () => {
    // agent adopt in 0.17.0, run in a home folder that keeps an agent of its own, moves whatever
    // it doesn't know out of the home folder's .avow.
    const home = temp()
    expect(relative(join(home, '.avow'), lastingPaths(home).dir)).toMatch(/^\.\./)
  })

  it('moves to a newer version, says both, and keeps a newer one from an older command', async () => {
    const home = temp()
    await keepServer({ home, carried: carried('0.9.0') })
    const updated = await keepServer({ home, carried: carried('0.10.0') })
    expect(updated).toMatchObject({ did: 'updated', version: '0.10.0', other: '0.9.0' })
    expect(setUpLine(updated)).toContain('from 0.9.0 to 0.10.0')
    expect(setUpLine(updated)).toContain('Every other client that starts it')

    const before = readFileSync(lastingPaths(home).script)
    const kept = await keepServer({ home, carried: carried('0.9.0') })
    expect(kept).toMatchObject({ did: 'kept', version: '0.10.0', other: '0.9.0' })
    expect(readFileSync(lastingPaths(home).script).equals(before)).toBe(true)

    const back = await keepServer({ home, carried: carried('0.9.0'), allowOlder: true })
    expect(back).toMatchObject({ did: 'moved_back', version: '0.9.0', other: '0.10.0' })
  })

  it('replaces a copy cut short or changed, whichever version its first line names', async () => {
    const home = temp()
    const { script } = lastingPaths(home)
    const older = carried('0.9.0')
    for (const damage of ['short', 'changed', 'empty']) {
      await keepServer({ home, carried: carried('1.0.0') })
      const whole = readFileSync(script, 'utf8')
      if (damage === 'short') writeFileSync(script, whole.slice(0, -4))
      if (damage === 'changed') writeFileSync(script, `${whole}// more\n`)
      if (damage === 'empty') writeFileSync(script, '')
      expect(await keepServer({ home, carried: older }), damage).toMatchObject({
        did: 'repaired',
        version: '0.9.0',
      })
      expect(readFileSync(script).equals(readFileSync(older)), damage).toBe(true)
    }
  })

  it('refuses to keep a damaged server, and leaves the copy there as it was', async () => {
    const home = temp()
    await keepServer({ home, carried: carried('1.0.0') })
    const before = readFileSync(lastingPaths(home).script, 'utf8')
    const cut = carried('1.1.0')
    writeFileSync(cut, readFileSync(cut, 'utf8').slice(0, -3))
    await expect(keepServer({ home, carried: cut })).rejects.toThrow('npx avow-sandbox@latest')
    await expect(keepServer({ home, carried: join(home, 'none') })).rejects.toThrow()
    expect(readFileSync(lastingPaths(home).script, 'utf8')).toBe(before)
  })

  it('clears what a stopped command left behind once it is old, and never a fresh one', async () => {
    const home = temp()
    const { script } = lastingPaths(home)
    mkdirSync(dirname(script), { recursive: true, mode: 0o700 })
    const old = `${script}.1-aa.tmp`
    const fresh = `${script}.2-bb.tmp`
    for (const f of [old, fresh]) writeFileSync(f, '// avow-sandbox MCP')
    const hoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000)
    utimesSync(old, hoursAgo, hoursAgo)
    await keepServer({ home, carried: carried('1.0.0') })
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })

  it('names Node itself on Windows, following the link fnm removes with its terminal', async () => {
    const home = temp()
    const install = join(home, 'install')
    mkdirSync(install)
    writeFileSync(join(install, 'node.exe'), '')
    mkdirSync(join(home, 'fnm_multishells'))
    symlinkSync(install, join(home, 'fnm_multishells', '12_34'), 'junction')
    const start = async (node: string) =>
      (await keepServer({ home, carried: carried('1.0.0'), platform: 'win32', node })).start
    const { script, finder } = lastingPaths(home)
    const fixed = 'C:\\Program Files\\nodejs\\node.exe'
    expect(await start(fixed)).toEqual({ command: fixed, script })
    const linked = await start(join(home, 'fnm_multishells', '12_34', 'node.exe'))
    expect(linked.command).toBe(join(install, 'node.exe'))
    expect(existsSync(finder)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('the kept server and other commands', () => {
  it('leaves the newer of two commands that ran at once, whichever started first', async () => {
    const home = temp()
    const older = carried('0.9.0')
    const newer = carried('1.0.0')
    // The older one stops for a second once it has compared versions and written its new file.
    const slow = patching(`fs.fsyncSync = (fd) => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000)
      return real.fsyncSync(fd)
    }`)
    const first = finished(inProcess(keeping(home, older), slow))
    await new Promise((next) => setTimeout(next, 700))
    const second = finished(inProcess(keeping(home, newer)))
    expect([(await first).code, (await second).code]).toEqual([0, 0])
    const { script, finder } = lastingPaths(home)
    expect(sealedVersion('server', readFileSync(script))).toBe('1.0.0')
    expect(sealedVersion('finder', readFileSync(finder))).toBe('1.0.0')
  })

  it('leaves find-node with the newer server it belongs to, and says when that is damaged', async () => {
    const home = temp()
    const { finder } = lastingPaths(home)
    await keepServer({ home, carried: carried('1.0.0') })
    const before = readFileSync(finder, 'utf8')
    const node = join(temp(), 'node')
    symlinkSync(process.execPath, node)
    const older = { home, carried: carried('0.9.0'), node }
    expect((await keepServer(older)).did).toBe('kept')
    expect(readFileSync(finder, 'utf8')).toBe(before)
    for (const damage of [before.slice(0, -5), null]) {
      if (damage === null) rmSync(finder)
      else writeFileSync(finder, damage)
      await expect(keepServer(older)).rejects.toThrow('npx avow-sandbox@latest update')
    }
    // The older version goes back whole when a person asks for that.
    await keepServer({ ...older, allowOlder: true })
    expect(sealedVersion('finder', readFileSync(finder))).toBe('0.9.0')
  })

  it('refuses a link at each step, and never writes or reads through one', async () => {
    const paths = lastingPaths('/')
    for (const step of [paths.dir, dirname(paths.script), paths.script, paths.finder]) {
      const home = temp()
      const elsewhere = temp()
      await keepServer({ home, carried: carried('1.0.0') })
      const at = join(home, step)
      const planted = join(elsewhere, 'planted')
      renameSync(at, planted)
      symlinkSync(planted, at)
      const seen = () =>
        statSync(planted).isDirectory()
          ? readdirSync(planted, { recursive: true }).sort().join()
          : readFileSync(planted, 'utf8')
      const before = seen()
      await expect(keepServer({ home, carried: carried('1.1.0') }), step).rejects.toThrow(
        `${at} is a link to somewhere else.`,
      )
      expect(seen(), step).toBe(before)
    }
  })

  it('refuses a folder or a file others can write to at each step, the home folder too', async () => {
    const paths = lastingPaths('/')
    const steps = ['/', paths.dir, dirname(paths.script), paths.script, paths.finder]
    for (const step of steps) {
      for (const bit of [0o020, 0o002]) {
        const home = temp()
        await keepServer({ home, carried: carried('1.0.0') })
        const at = step === '/' ? home : join(home, step)
        chmodSync(at, (statSync(at).mode & 0o777) | bit)
        await expect(keepServer({ home, carried: carried('1.1.0') }), step).rejects.toThrow(
          `Other users of this computer can write to ${at}.`,
        )
        expect(sealedVersion('server', readFileSync(join(home, paths.script)))).toBe('1.0.0')
      }
    }
  })

  it('makes folders and files only its user can open, whatever the umask lets through', async () => {
    const home = temp()
    expect((await finished(inProcess(keeping(home, carried('1.0.0')), '', 'umask 000'))).code).toBe(
      0,
    )
    const paths = lastingPaths(home)
    const mode = (path: string) => statSync(path).mode & 0o777
    expect(mode(paths.dir)).toBe(0o700)
    expect(mode(dirname(paths.script))).toBe(0o700)
    expect(mode(paths.script)).toBe(0o600)
    expect(mode(paths.manifest)).toBe(0o600)
    expect(mode(paths.finder)).toBe(0o700)
  })

  it('puts each file on the disk before it takes the place of the old one', async () => {
    const home = temp()
    const log = patching(`
      const names = new Map()
      fs.openSync = (path, ...rest) => {
        const fd = real.openSync(path, ...rest)
        names.set(fd, String(path))
        return fd
      }
      fs.fsyncSync = (fd) => (console.log('sync ' + names.get(fd)), real.fsyncSync(fd))
      fs.renameSync = (from, to) => (console.log('rename ' + from), real.renameSync(from, to))`)
    const { code, out } = await finished(inProcess(keeping(home, carried('1.0.0')), log))
    expect(code).toBe(0)
    const steps = out.trim().split('\n')
    expect(steps).toHaveLength(6)
    for (let i = 0; i < 6; i += 2) {
      expect(steps[i]?.replace('sync ', '')).toBe(steps[i + 1]?.replace('rename ', ''))
      expect(steps[i]).toMatch(/^sync /)
    }
  })
})

describe('deleting the kept server', () => {
  it('deletes each file the commands write, a stopped one among them, and then the folder', async () => {
    const home = tempFolder('avow delete ')
    const { dir, script, finder } = lastingPaths(home)
    await keepServer({ home, carried: carried('1.0.0') })
    const half = (file: string) => readFileSync(file).subarray(0, 60)
    writeFileSync(`${script}.12-0123abcd.tmp`, half(script))
    writeFileSync(`${finder}.12-0123abcd.tmp`, half(finder))
    writeFileSync(join(dir, 'package.json.12-0123abcd.tmp'), '{ "ty')
    writeFileSync(join(dir, `${SERVER_LOCK}.98.tmp`), '{"pid":98,"ho')
    writeFileSync(join(dir, `${SERVER_LOCK}.99-0123abcd.tmp`), '')
    expect(await removeServer(home)).toBe(true)
    expect(existsSync(dir)).toBe(false)
    expect(await removeServer(home)).toBe(false)
  })

  it("deletes nothing while the folder holds anything else, such as an agent's key", async () => {
    for (const other of [
      '.avow/agent.json',
      'agent.json',
      'node/agent.json',
      'node/mine.js',
      'notes.txt',
      'node/mcp.js.tmp',
    ]) {
      const home = tempFolder('avow delete ')
      const { dir, script, finder } = lastingPaths(home)
      await keepServer({ home, carried: carried('1.0.0') })
      mkdirSync(dirname(join(dir, other)), { recursive: true })
      writeFileSync(join(dir, other), 'the key')
      await expect(removeServer(home), other).rejects.toThrow('so nothing in that folder')
      expect(readFileSync(join(dir, other), 'utf8')).toBe('the key')
      expect(existsSync(script) && existsSync(finder)).toBe(true)
    }
  })

  it("keeps an agent's key that's linked to a file under one of its names, as init does", async () => {
    const key = '{"signingKey":"the key","owner":"the owner"}\n'
    const names = ['package.json', 'node/mcp.js', 'find-node', SERVER_LOCK]
    const temporary = [
      'package.json.1-0123abcd.tmp',
      'node/mcp.js.1-0123abcd.tmp',
      `${SERVER_LOCK}.1.tmp`,
      `${SERVER_LOCK}.${process.pid}.tmp`,
    ]
    for (const [link, how] of [
      [symlinkSync, 'soft'],
      [linkSync, 'hard'],
    ] as const) {
      for (const name of [...names, ...temporary]) {
        const home = tempFolder('avow linked ')
        const { dir } = lastingPaths(home)
        await keepServer({ home, carried: carried('1.0.0') })
        const at = join(dir, name)
        const agent = join(home, '.avow', 'agents', 'agent')
        mkdirSync(agent, { recursive: true })
        writeFileSync(at, key)
        const old = new Date(Date.now() - 3 * 60 * 60 * 1000)
        utimesSync(at, old, old)
        link(at, join(agent, 'agent.json'))
        const before = readdirSync(dir, { recursive: true }).sort()
        const change = keepServer({ home, carried: carried('1.1.0') })
        if (names.includes(name))
          await expect(change, name).rejects.toThrow(`${at} holds something`)
        else await change
        await expect(removeServer(home), `${how} ${name}`).rejects.toThrow(`${at} holds something`)
        expect(readFileSync(join(agent, 'agent.json'), 'utf8'), `${how} ${name}`).toBe(key)
        expect(readFileSync(at, 'utf8'), `${how} ${name}`).toBe(key)
        expect(readdirSync(dir, { recursive: true }).sort(), `${how} ${name}`).toEqual(before)
      }
    }
  }, 60_000)

  it("keeps an agent's key linked there while the command waits for another to finish", async () => {
    const key = '{"signingKey":"the key"}\n'
    for (const name of ['package.json', 'node/mcp.js', 'find-node', SERVER_LOCK]) {
      const home = tempFolder('avow waiting ')
      const { dir } = lastingPaths(home)
      await keepServer({ home, carried: carried('1.0.0') })
      const lock = join(dir, SERVER_LOCK)
      // This test's own parent runs, so the command waits for it.
      const holder = { pid: process.ppid, host: hostname(), boot: null, start: null }
      writeFileSync(lock, `${JSON.stringify(holder)}\n`)
      const change = keepServer({ home, carried: carried('1.1.0') }).catch((e: Error) => e.message)
      await new Promise((next) => setTimeout(next, 300))
      const at = join(dir, name)
      const agent = join(home, 'agent.json')
      // The key is whole before it takes the name, as a file moved there is.
      writeFileSync(`${agent}.new`, key, { mode: 0o600 })
      renameSync(`${agent}.new`, at)
      symlinkSync(at, agent)
      if (name !== SERVER_LOCK) rmSync(lock)
      expect(await change, name).toContain(`${at} holds something`)
      expect(readFileSync(agent, 'utf8'), name).toBe(key)
    }
  }, 60_000)

  it("keeps the key of an agent whose folder is a link to the server's own", async () => {
    const home = tempFolder('avow linked ')
    const { script } = lastingPaths(home)
    await keepServer({ home, carried: carried('1.0.0') })
    mkdirSync(join(home, '.avow', 'agents'), { recursive: true })
    const agent = join(home, '.avow', 'agents', 'agent')
    symlinkSync(dirname(script), agent, 'junction')
    writeFileSync(join(agent, 'agent.json'), 'the key')
    await expect(removeServer(home)).rejects.toThrow('node/agent.json holds something')
    expect(readFileSync(join(agent, 'agent.json'), 'utf8')).toBe('the key')
    expect(existsSync(script)).toBe(true)
  })
})

describe.skipIf(process.platform === 'win32')('a command paused part way', () => {
  /** Starts a command for 1.0.0 over 0.9.0 and stops it once it has compared the two. */
  const paused = async () => {
    const home = tempFolder('avow paused ')
    await keepServer({ home, carried: carried('0.9.0') })
    const [stopped, go] = [join(home, 'stopped'), join(home, 'go')]
    const hook = patching(`fs.fsyncSync = (fd) => {
      real.writeFileSync(${JSON.stringify(stopped)}, '')
      const wait = new Int32Array(new SharedArrayBuffer(4))
      while (!real.existsSync(${JSON.stringify(go)})) Atomics.wait(wait, 0, 0, 20)
      return real.fsyncSync(fd)
    }`)
    // Its refusal, where it has one, is read from its exit code.
    const older = finished(inProcess(keeping(home, carried('1.0.0')), hook, 'exec 2>/dev/null'))
    while (!existsSync(stopped)) await new Promise((next) => setTimeout(next, 20))
    const { dir, script } = lastingPaths(home)
    const version = () => sealedVersion('server', readFileSync(script))
    return { home, older, version, lock: join(dir, SERVER_LOCK), go: () => writeFileSync(go, '') }
  }

  it('keeps its lock however old that is, and a newer command waits for it', async () => {
    const p = await paused()
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
    utimesSync(p.lock, hourAgo, hourAgo)
    const newer = keepServer({ home: p.home, carried: carried('2.0.0') })
    await new Promise((next) => setTimeout(next, 1000))
    expect(p.version()).toBe('0.9.0')
    p.go()
    expect((await p.older).code).toBe(0)
    expect((await newer).did).toBe('updated')
    expect(p.version()).toBe('2.0.0')
  }, 60_000)

  it('stops, and leaves the newer server, once someone removed its lock and updated', async () => {
    const p = await paused()
    rmSync(p.lock)
    await keepServer({ home: p.home, carried: carried('2.0.0') })
    p.go()
    expect((await p.older).code).not.toBe(0)
    expect(p.version()).toBe('2.0.0')
    expect(leftovers(p.home)).toEqual([])
  }, 60_000)
})

describe('a lock a power cut left on the kept server', () => {
  const left = async (holder: object | null, ageMs: number) => {
    const home = tempFolder('avow lock ')
    await keepServer({ home, carried: carried('1.0.0') })
    const lock = join(lastingPaths(home).dir, SERVER_LOCK)
    writeFileSync(lock, holder === null ? '' : `${JSON.stringify(holder)}\n`)
    const at = new Date(Date.now() - ageMs)
    utimesSync(lock, at, at)
    const began = Date.now()
    await keepServer({ home, carried: carried('1.1.0') })
    expect(existsSync(lock)).toBe(false)
    return Date.now() - began
  }

  it('is taken over at once when its holder is gone or the computer started again since', async () => {
    // The process id is this test's own parent, which runs, as another program can under that id.
    const holder = { pid: process.ppid, host: hostname(), boot: null, start: null }
    const gone = spawnSync(process.execPath, ['-e', '']).pid
    if (process.platform === 'linux') {
      expect(await left({ ...holder, boot: 'an earlier start' }, 1000)).toBeLessThan(5000)
    }
    expect(await left({ ...holder, pid: gone }, 1000)).toBeLessThan(5000)
    expect(await left(null, 60 * 60 * 1000)).toBeLessThan(5000)
  }, 60_000)
})

describe('the server the build carries', () => {
  it('is one whole file at this version, with the licences of what it holds', () => {
    const text = readFileSync(BUILT, 'utf8')
    expect(sealedVersion('server', Buffer.from(text))).toBe(VERSION)
    // Nothing outside Node is left to load, so the copy needs no node_modules beside it.
    const loads = [...text.matchAll(/^import .*from ["']([^"']+)["'];?$/gm)].map((m) => m[1])
    expect(loads.length).toBeGreaterThan(5)
    expect(loads.filter((l) => !l?.startsWith('node:'))).toEqual([])
    const licences = readFileSync(join(DIST, 'server', 'THIRD-PARTY-LICENSES.txt'), 'utf8')
    for (const name of ['viem', 'ox', 'zod', '@noble/hashes']) {
      expect(licences).toMatch(new RegExp(`^${name}@\\d`, 'm'))
    }
  })
})

/** The first two answers an MCP client gets from a server it starts with `line`. */
function handshake(
  line: { command: string; args: string[] },
  o: { home: string; cwd: string; env?: NodeJS.ProcessEnv },
) {
  const ask = (id: number, method: string, params: object) =>
    `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
  const done = spawnSync(line.command, line.args, {
    cwd: o.cwd,
    // What an app opened from the macOS Dock gets, and nothing a terminal would add.
    env: { HOME: o.home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', AVOW_NO_BROWSER: '1', ...o.env },
    input:
      ask(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'test', version: '0' },
      }) + ask(2, 'tools/list', {}),
    encoding: 'utf8',
    timeout: 20_000,
  })
  return { stdout: done.stdout, stderr: done.stderr }
}

describe.skipIf(process.platform === 'win32')('a setup that lasts', () => {
  /** Runs the command from `cli` with a home folder of its own. */
  const run = (cli: string, home: string, args: string[], node = process.execPath) =>
    spawnSync(node, [cli, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, AVOW_AGENT: '', CLAUDE_CONFIG_DIR: '' },
      encoding: 'utf8',
    })
  const cursorLine = (home: string) =>
    JSON.parse(readFileSync(join(home, '.cursor', 'mcp.json'), 'utf8')).mcpServers['avow-sandbox']

  it("starts from a client's own line once the Node that wrote it has moved", async () => {
    const home = temp()
    // Homebrew and nvm keep each version in a folder named for it, which an upgrade removes.
    const first = join(home, '.nvm', 'versions', 'node', 'v22.12.0')
    const node = join(first, 'bin', 'node')
    mkdirSync(dirname(node), { recursive: true })
    symlinkSync(process.execPath, node)
    // A package.json above the server that says otherwise doesn't change how Node reads it.
    writeFileSync(join(home, 'package.json'), '{ "type": "commonjs" }')
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status, done.stderr).toBe(0)
    const line = cursorLine(home)
    const { finder, script } = lastingPaths(home)
    expect(line).toEqual({ command: finder, args: [script, '--agent', 'agent'] })
    expect(JSON.stringify(line)).not.toContain(DIST)

    await keepServer({ home, node, carried: BUILT })
    renameSync(first, join(home, '.nvm', 'versions', 'node', 'v24.0.0'))
    const told = handshake(line, { home, cwd: temp() })
    expect(told.stdout, told.stderr).toContain('"name":"avow-sandbox"')
    expect(told.stdout).toContain('"want"')
    // Nor does it rest on Node guessing the kind of file, which a person can turn off.
    const env = { NODE_OPTIONS: '--no-experimental-detect-module' }
    expect(handshake(line, { home, cwd: temp(), env }).stdout).toContain('"name":"avow-sandbox"')
  })

  it('repairs a line into the npx cache when init runs again, keeping its tool sets', () => {
    const home = temp()
    const file = join(home, '.cursor', 'mcp.json')
    mkdirSync(dirname(file))
    const gone = join(home, '.npm/_npx/1a2b/node_modules/@avow-finance/sdk/dist/node/mcp.js')
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          'avow-sandbox': {
            command: '/gone/node',
            args: [gone, '--agent', 'agent', '--tools', 'selling'],
          },
          other: { command: 'x' },
        },
      }),
    )
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status, done.stderr).toBe(0)
    expect(cursorLine(home).args.slice(1)).toEqual(['--agent', 'agent', '--tools', 'selling'])
    expect(JSON.parse(readFileSync(file, 'utf8')).mcpServers.other).toEqual({ command: 'x' })
    expect(done.stdout).toContain('It still lists the tool sets selling, as before.')
    expect(done.stdout).not.toContain('npx can clear')
    const told = handshake(cursorLine(home), { home, cwd: temp() })
    expect(told.stdout, told.stderr).toContain('"publish_offer"')
  })

  it('gives mcp add the same copy, and prints the block alone for config', () => {
    const home = temp()
    const folder = join(home, 'my agent')
    mkdirSync(join(folder, '.avow'), { recursive: true })
    const done = run(CLI, home, ['--dir', folder, 'mcp', 'add', 'config'])
    expect(done.status, done.stderr).toBe(0)
    const { finder, script } = lastingPaths(home)
    expect(JSON.parse(done.stdout).mcpServers['avow-sandbox']).toEqual({
      command: finder,
      args: [script, '--dir', folder],
    })
    expect(done.stderr).toContain(`Avow's server ${VERSION} is kept in`)
  })

  it('leaves the old copy whole when the command is killed before the new one is in place', async () => {
    const home = temp()
    await keepServer({ home, carried: carried('0.0.1') })
    const { script } = lastingPaths(home)
    const before = readFileSync(script, 'utf8')
    // Dies at the moment the server's new file would take the old one's place.
    const dies = `data:text/javascript,${encodeURIComponent(
      patching(`fs.renameSync = (from, to) => {
        if (to.endsWith('mcp.js')) process.kill(process.pid, 'SIGKILL')
        return real.renameSync(from, to)
      }`),
    )}`
    const killed = spawnSync(process.execPath, ['--import', dies, CLI, 'update'], {
      cwd: home,
      env: { ...process.env, HOME: home },
      encoding: 'utf8',
    })
    expect(killed.signal).toBe('SIGKILL')
    expect(leftovers(home)).toHaveLength(1)
    expect(readFileSync(script, 'utf8')).toBe(before)
    const done = run(CLI, home, ['update'])
    expect(done.status, done.stderr).toBe(0)
    expect(done.stdout).toContain(`Updated Avow's server from 0.0.1 to ${VERSION}`)
    expect(readFileSync(script).equals(readFileSync(BUILT))).toBe(true)
  })

  it('keeps a whole copy at every moment while several commands write it at once', async () => {
    const home = temp()
    const { script } = lastingPaths(home)
    const a = carried('1.0.0', `// ${'a'.repeat(3_000_000)}\n`)
    const b = carried('1.0.0', `// ${'b'.repeat(3_000_000)}\n`)
    await keepServer({ home, carried: a })
    const module = JSON.stringify(join(DIST, 'node', 'lasting-server.js'))
    const writer = async (from: string) => {
      const code = `import { keepServer } from ${module}
        for (let i = 0; i < 15; i++) await keepServer({ home: ${JSON.stringify(home)}, carried: ${JSON.stringify(from)} })`
      return (await finished(inProcess(code))).code
    }
    const whole = new Set([readFileSync(a, 'utf8'), readFileSync(b, 'utf8')])
    let writing = true
    const codes = Promise.all([writer(a), writer(b)]).finally(() => {
      writing = false
    })
    let looks = 0
    while (writing) {
      expect(whole.has(readFileSync(script, 'utf8'))).toBe(true)
      looks += 1
      await new Promise((next) => setTimeout(next, 2))
    }
    expect(await codes).toEqual([0, 0])
    expect(looks).toBeGreaterThan(3)
    expect(leftovers(home)).toEqual([])
  })

  it('says what works when someone else owns the home folder, and that it changed nothing', () => {
    const home = tempFolder('avow owned ')
    const me = process.getuid?.() ?? 0
    expect(() => ownPath(home, 'folder', me + 1)).toThrow(
      `belongs to another user, with the id ${me}, and this runs as ${me + 1}. Run this and your MCP client as that user, or set HOME to a folder of your own for both.`,
    )
    if (me !== 0) return
    // Only root can give a folder away, as a container's root finds a home folder it doesn't own.
    chownSync(home, 1000, 1000)
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status).toBe(1)
    expect(done.stdout).toContain('so nothing changed.')
    expect(readdirSync(home)).toEqual([])
    expect(run(CLI, tempFolder('avow own '), ['init', 'cursor']).status).toBe(0)
  })

  it('says what stopped it when the home folder cannot be written, and changes no client', () => {
    const home = temp()
    const { dir } = lastingPaths(home)
    writeFileSync(dir, 'a file where the folder goes')
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status).toBe(1)
    expect(done.stdout).toContain("Avow's server couldn't be kept in your home folder")
    expect(existsSync(join(home, '.cursor', 'mcp.json'))).toBe(false)
    expect(existsSync(join(home, '.avow'))).toBe(false)
    rmSync(dir)
    expect(run(CLI, home, ['init', 'cursor']).status).toBe(0)
  })

  /** This test's Node copied into a project, as npm's node package keeps one there. */
  function project() {
    const app = join(temp(), 'my app')
    const node = join(app, 'node_modules', 'node', 'bin', 'node')
    const tool = join(app, 'tools', 'node')
    for (const file of [node, tool]) {
      mkdirSync(dirname(file), { recursive: true })
      copyFileSync(process.execPath, file)
    }
    mkdirSync(join(app, 'packages', 'one'), { recursive: true })
    return { app, node, tool }
  }

  /** What a command run from a project left behind: nothing of the project's, and another Node. */
  function expectNoProjectNode(done: SpawnSyncReturns<string>, home: string, app: string) {
    expect(done.status, done.stdout + done.stderr).toBe(0)
    const finder = readFileSync(lastingPaths(home).finder, 'utf8')
    expect(finder).not.toContain(app)
    const chosen = /Avow's server starts with (.+) instead\./.exec(done.stdout + done.stderr)?.[1]
    expect(chosen).toBeDefined()
    expect(finder).toContain(chosen)
    expect(done.stdout + done.stderr).toContain('has a Node of its own')
  }

  it("never records a project's own Node for every client, and says which it chose", () => {
    const { app, node, tool } = project()
    const outside = join(temp(), 'bin')
    mkdirSync(outside)
    symlinkSync(process.execPath, join(outside, 'node'))
    const from = (cwd: string, using: string, args: string[]) => {
      const home = temp()
      // npx puts the project's own Node first, and the person's comes after it.
      const path = `${dirname(using)}:${outside}:/usr/bin:/bin`
      const env = { ...process.env, HOME: home, AVOW_AGENT: '', CLAUDE_CONFIG_DIR: '', PATH: path }
      const { INIT_CWD: _npm, ...clean } = env as NodeJS.ProcessEnv
      return { home, done: spawnSync(using, [CLI, ...args], { cwd, env: clean, encoding: 'utf8' }) }
    }
    const folder = temp()
    mkdirSync(join(folder, '.avow'))
    for (const [cwd, using, args] of [
      [app, node, ['init', 'cursor']],
      [app, node, ['update']],
      [app, tool, ['init', 'cursor']],
      [join(app, 'packages', 'one'), tool, ['init', 'cursor']],
      // A leading --dir moves the command to another folder, and the project still supplied Node.
      [app, tool, ['--dir', folder, 'mcp', 'add', 'config']],
    ] as const) {
      const { home, done } = from(cwd, using, [...args])
      expectNoProjectNode(done, home, app)
    }
  }, 60_000)

  it("stops with nothing kept when a project's Node is the only one there is", async () => {
    const { app, node } = project()
    const home = temp()
    const only = { home, carried: carried('1.0.0'), node, folders: [app], places: [] }
    await expect(keepServer({ ...only, env: { PATH: dirname(node) } })).rejects.toThrow(
      'Run it again from your home folder',
    )
    expect(existsSync(lastingPaths(home).finder)).toBe(false)
    expect(existsSync(lastingPaths(home).script)).toBe(false)
  })
})
