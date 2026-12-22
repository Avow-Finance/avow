import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { keepServer, keptServerLine, lastingPaths, setUpLine } from './lasting-server.js'
import { readServerHeader, serverHeader } from './server-header.js'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist')
const CLI = join(DIST, 'node', 'cli.js')
const BUILT = join(DIST, 'server', 'mcp.js')
const VERSION = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
).version

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'avow lasting ')))

/** A server file as a package of `version` carries it. */
function carried(version: string, body = `console.log(${JSON.stringify(version)})\n`): string {
  const file = join(temp(), 'mcp.js')
  const sha256 = createHash('sha256').update(body).digest('hex')
  writeFileSync(file, `${serverHeader({ version, sha256 })}\n${body}`)
  return file
}

const leftovers = (home: string) =>
  readdirSync(lastingPaths(home).dir, { recursive: true }).filter((f) => String(f).endsWith('.tmp'))

describe('the kept server', () => {
  it('is made once, only its user can change it, and a client starts it through the finder', () => {
    const home = temp()
    const paths = lastingPaths(home)
    const kept = keepServer({ home, carried: carried('1.2.3'), platform: 'linux' })
    expect(kept).toEqual({
      did: 'made',
      version: '1.2.3',
      dir: paths.dir,
      start: { command: paths.finder, script: paths.script },
    })
    expect(paths.script).toMatch(/[\\/]node[\\/]mcp\.js$/)
    if (process.platform !== 'win32') {
      expect(statSync(paths.dir).mode & 0o777).toBe(0o700)
      expect(statSync(paths.script).mode & 0o777).toBe(0o600)
      expect(statSync(paths.finder).mode & 0o777).toBe(0o700)
    }
    expect(leftovers(home)).toEqual([])
    const again = keepServer({ home, carried: carried('1.2.3'), platform: 'linux' })
    expect(again.did).toBe('same')
    expect(keptServerLine(again)).toBeNull()
  })

  it('moves to a newer version, says both, and keeps a newer one from an older command', () => {
    const home = temp()
    keepServer({ home, carried: carried('0.9.0') })
    const updated = keepServer({ home, carried: carried('0.10.0') })
    expect(updated).toMatchObject({ did: 'updated', version: '0.10.0', other: '0.9.0' })
    expect(setUpLine(updated)).toContain('from 0.9.0 to 0.10.0')
    expect(setUpLine(updated)).toContain('Every other client that starts it')

    const before = readFileSync(lastingPaths(home).script)
    const kept = keepServer({ home, carried: carried('0.9.0') })
    expect(kept).toMatchObject({ did: 'kept', version: '0.10.0', other: '0.9.0' })
    expect(readFileSync(lastingPaths(home).script).equals(before)).toBe(true)

    const back = keepServer({ home, carried: carried('0.9.0'), allowOlder: true })
    expect(back).toMatchObject({ did: 'moved_back', version: '0.9.0', other: '0.10.0' })
  })

  it('replaces a copy cut short or changed, whichever version its first line names', () => {
    const home = temp()
    const { script } = lastingPaths(home)
    const older = carried('0.9.0')
    for (const damage of ['short', 'changed', 'empty']) {
      keepServer({ home, carried: carried('1.0.0') })
      const whole = readFileSync(script, 'utf8')
      if (damage === 'short') writeFileSync(script, whole.slice(0, -4))
      if (damage === 'changed') writeFileSync(script, `${whole}// more\n`)
      if (damage === 'empty') writeFileSync(script, '')
      expect(keepServer({ home, carried: older }), damage).toMatchObject({
        did: 'repaired',
        version: '0.9.0',
      })
      expect(readFileSync(script).equals(readFileSync(older)), damage).toBe(true)
    }
  })

  it('refuses to keep a damaged server, and leaves the copy there as it was', () => {
    const home = temp()
    keepServer({ home, carried: carried('1.0.0') })
    const before = readFileSync(lastingPaths(home).script, 'utf8')
    const cut = carried('1.1.0')
    writeFileSync(cut, readFileSync(cut, 'utf8').slice(0, -3))
    expect(() => keepServer({ home, carried: cut })).toThrow('npx avow-sandbox@latest')
    expect(() => keepServer({ home, carried: join(home, 'none') })).toThrow()
    expect(readFileSync(lastingPaths(home).script, 'utf8')).toBe(before)
  })

  it('clears what a stopped command left behind once it is old, and never a fresh one', () => {
    const home = temp()
    const { script } = lastingPaths(home)
    mkdirSync(dirname(script), { recursive: true })
    const old = `${script}.1-aa.tmp`
    const fresh = `${script}.2-bb.tmp`
    for (const f of [old, fresh]) writeFileSync(f, 'half')
    const hoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000)
    utimesSync(old, hoursAgo, hoursAgo)
    keepServer({ home, carried: carried('1.0.0') })
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })

  it('names Node itself on Windows, following the link fnm removes with its terminal', () => {
    const home = temp()
    const install = join(home, 'install')
    mkdirSync(install)
    writeFileSync(join(install, 'node.exe'), '')
    mkdirSync(join(home, 'fnm_multishells'))
    symlinkSync(install, join(home, 'fnm_multishells', '12_34'), 'junction')
    const start = (node: string) =>
      keepServer({ home, carried: carried('1.0.0'), platform: 'win32', node }).start
    const { script, finder } = lastingPaths(home)
    const fixed = 'C:\\Program Files\\nodejs\\node.exe'
    expect(start(fixed)).toEqual({ command: fixed, script })
    expect(start(join(home, 'fnm_multishells', '12_34', 'node.exe')).command).toBe(
      join(install, 'node.exe'),
    )
    expect(existsSync(finder)).toBe(false)
  })
})

describe('the server the build carries', () => {
  it('is one whole file at this version, with the licences of what it holds', () => {
    const text = readFileSync(BUILT, 'utf8')
    const line = text.slice(0, text.indexOf('\n'))
    const sha256 = createHash('sha256')
      .update(text.slice(line.length + 1))
      .digest('hex')
    expect(readServerHeader(line)).toEqual({ version: VERSION, sha256 })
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
function handshake(line: { command: string; args: string[] }, o: { home: string; cwd: string }) {
  const ask = (id: number, method: string, params: object) =>
    `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`
  const done = spawnSync(line.command, line.args, {
    cwd: o.cwd,
    // What an app opened from the macOS Dock gets, and nothing a terminal would add.
    env: { HOME: o.home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', AVOW_NO_BROWSER: '1' },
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

  it("starts from a client's own line once the Node that wrote it has moved", () => {
    const home = temp()
    // Homebrew and nvm keep each version in a folder named for it, which an upgrade removes.
    const first = join(home, '.nvm', 'versions', 'node', 'v22.12.0')
    const node = join(first, 'bin', 'node')
    mkdirSync(dirname(node), { recursive: true })
    symlinkSync(process.execPath, node)
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status, done.stderr).toBe(0)
    const line = cursorLine(home)
    const { finder, script } = lastingPaths(home)
    expect(line).toEqual({ command: finder, args: [script, '--agent', 'agent'] })
    expect(JSON.stringify(line)).not.toContain(DIST)

    keepServer({ home, node, carried: BUILT })
    renameSync(first, join(home, '.nvm', 'versions', 'node', 'v24.0.0'))
    const told = handshake(line, { home, cwd: temp() })
    expect(told.stdout, told.stderr).toContain('"name":"avow-sandbox"')
    expect(told.stdout).toContain('"want"')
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

  it('leaves the old copy whole when the command is killed before the new one is in place', () => {
    const home = temp()
    keepServer({ home, carried: carried('0.0.1') })
    const { script } = lastingPaths(home)
    const before = readFileSync(script, 'utf8')
    // Dies at the moment the server's new file would take the old one's place.
    const dies = `data:text/javascript,${encodeURIComponent(
      `import fs from 'node:fs'
       import { syncBuiltinESMExports } from 'node:module'
       const real = fs.renameSync
       fs.renameSync = (from, to) => {
         if (to.endsWith('mcp.js')) process.kill(process.pid, 'SIGKILL')
         return real(from, to)
       }
       syncBuiltinESMExports()`,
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
    keepServer({ home, carried: a })
    const module = JSON.stringify(join(DIST, 'node', 'lasting-server.js'))
    const writer = (from: string) =>
      new Promise<number | null>((done) => {
        const code = `import { keepServer } from ${module}
          for (let i = 0; i < 15; i++) keepServer({ home: ${JSON.stringify(home)}, carried: ${JSON.stringify(from)} })`
        spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' }).on(
          'exit',
          done,
        )
      })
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

  it('says what stopped it when the home folder cannot be written, and changes no client', () => {
    const home = temp()
    mkdirSync(join(home, '.avow'))
    writeFileSync(join(home, '.avow', 'server'), 'a file where the folder goes')
    const done = run(CLI, home, ['init', 'cursor'])
    expect(done.status).toBe(1)
    expect(done.stdout).toContain("Avow's server couldn't be kept in your home folder")
    expect(existsSync(join(home, '.cursor', 'mcp.json'))).toBe(false)
    rmSync(join(home, '.avow', 'server'))
    expect(run(CLI, home, ['init', 'cursor']).status).toBe(0)
  })
})
