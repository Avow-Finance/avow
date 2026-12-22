import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../test/temp.js'
import { lastingPaths } from './lasting-server.js'
import { type ClientDeps, claudeDesktopConfig, cursorGlobalConfig } from './mcp-clients.js'
import { removeCommand } from './remove.js'

const CLI = fileURLToPath(new URL('../../dist/node/cli.js', import.meta.url))

/** A home folder with one named agent and its key, and a `claude` that logs what it's asked. */
function world() {
  const home = tempFolder('avow remove ')
  const bin = join(home, 'bin')
  mkdirSync(bin)
  const log = join(home, 'calls')
  writeFileSync(log, '')
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$(pwd -P) $*" >> '${log}'\n`)
  chmodSync(join(bin, 'claude'), 0o755)
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], {
      cwd: home,
      env: { HOME: home, PATH: `${bin}:/usr/bin:/bin` },
      encoding: 'utf8',
    })
  const key = join(home, '.avow', 'agents', 'agent', 'agent.json')
  const cursor = join(home, '.cursor', 'mcp.json')
  expect(run('init', 'cursor').status).toBe(0)
  writeFileSync(key, 'the key')
  return { home, run, key, cursor, calls: () => readFileSync(log, 'utf8') }
}

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'))

describe.skipIf(process.platform === 'win32')('remove', () => {
  it("takes Avow's lines out and deletes the server, and keeps every key and other server", () => {
    const w = world()
    const config = json(w.cursor)
    const other = { command: 'x' }
    const before = JSON.stringify({ mcpServers: { ...config.mcpServers, other }, a: 1 })
    writeFileSync(w.cursor, before)
    const folder = join(w.home, 'old agent')
    mkdirSync(folder)
    const entry = { command: 'node', args: ['/gone/node/mcp.js', '--dir', folder] }
    writeFileSync(
      join(w.home, '.claude.json'),
      JSON.stringify({
        mcpServers: { 'avow-sandbox': entry },
        projects: { [folder]: { mcpServers: { 'avow-sandbox': entry } } },
      }),
    )
    const done = w.run('remove')
    expect(done.status, done.stdout + done.stderr).toBe(0)
    expect(json(w.cursor)).toEqual({ mcpServers: { other }, a: 1 })
    expect(readFileSync(`${w.cursor}.bak`, 'utf8')).toBe(before)
    expect(w.calls().trim().split('\n')).toEqual([
      `${w.home} mcp remove --scope user avow-sandbox`,
      `${folder} mcp remove --scope local avow-sandbox`,
    ])
    expect(existsSync(lastingPaths(w.home).dir)).toBe(false)
    expect(readFileSync(w.key, 'utf8')).toBe('the key')
    expect(done.stdout).toContain('Removed Avow from Claude Code and Cursor.')
    expect(done.stdout).toContain(`keep their keys, in ${join(w.home, '.avow')}`)
    expect(done.stdout).toContain('deletes those keys for good, and nothing brings a key back')
  })

  it('keeps the server while a client may still start it, and says which', () => {
    const w = world()
    const config = json(w.cursor)
    config.mcpServers['avow-sandbox'].env = { SECRET: 'hidden' }
    writeFileSync(w.cursor, JSON.stringify(config))
    const desktop = join(w.home, 'Library/Application Support/Claude')
    const linux = join(w.home, '.config/Claude')
    for (const dir of [desktop, linux]) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'claude_desktop_config.json'), '{ avow-sandbox not json')
    }
    const done = w.run('remove')
    expect(done.status).toBe(1)
    expect(done.stdout).toContain(
      `Cursor has an entry named avow-sandbox in ${w.cursor} that sets environment variables`,
    )
    expect(done.stdout).toContain("Claude Desktop's settings at")
    expect(done.stdout).not.toContain('hidden')
    expect(json(w.cursor)).toEqual(config)
    expect(existsSync(lastingPaths(w.home).script)).toBe(true)
  })

  it('finds the copy under any name and with no agent, and takes those lines out too', () => {
    const w = world()
    const { finder, script } = lastingPaths(w.home)
    const bare = { command: finder, args: [script] }
    const mine = { command: 'node', args: [script, '--agent', 'agent'] }
    writeFileSync(w.cursor, JSON.stringify({ mcpServers: { 'avow-sandbox': bare, buyer: mine } }))
    writeFileSync(join(w.home, '.claude.json'), JSON.stringify({ mcpServers: { shop: mine } }))
    const done = w.run('remove')
    expect(done.status, done.stdout + done.stderr).toBe(0)
    expect(json(w.cursor)).toEqual({ mcpServers: {} })
    expect(w.calls()).toBe(`${w.home} mcp remove --scope user shop\n`)
    expect(existsSync(lastingPaths(w.home).dir)).toBe(false)
  })

  it('keeps the server for a line it leaves, naming each, and says what starts something else', () => {
    const w = world()
    const { finder, script } = lastingPaths(w.home)
    const line = { command: finder, args: [script, '--agent', 'agent'] }
    const wrapped = { command: 'sh', args: ['-c', `X=1 '${finder}' '${script}' --agent agent`] }
    writeFileSync(w.cursor, JSON.stringify({ mcpServers: { wrapped } }))
    mkdirSync(join(w.home, '.codex'))
    writeFileSync(
      join(w.home, '.codex', 'config.toml'),
      `[mcp_servers."my avow"]\ncommand = "${finder}"\nargs = ["${script}"]\n\n[mcp_servers."my avow".env]\nKEY = "hidden"\n`,
    )
    writeFileSync(join(w.home, '.mcp.json'), JSON.stringify({ mcpServers: { shared: line } }))
    mkdirSync(join(w.home, '.vscode'))
    writeFileSync(join(w.home, '.vscode', 'mcp.json'), `// ours\n{ "servers": "${script}" }`)
    writeFileSync(
      join(w.home, '.claude.json'),
      JSON.stringify({ mcpServers: { 'avow-sandbox': { command: 'my-own' } } }),
    )
    const done = w.run('remove')
    expect(done.status).toBe(1)
    expect(done.stdout).toContain(`Cursor has an entry named wrapped in ${w.cursor} that someone`)
    expect(done.stdout).toContain('Codex has an entry named my avow in')
    expect(done.stdout).toContain(`has an entry named shared in ${join(w.home, '.mcp.json')}, a`)
    expect(done.stdout).toContain(`VS Code's settings at ${join(w.home, '.vscode', 'mcp.json')}`)
    expect(done.stdout).toContain('Claude Code keeps an entry named avow-sandbox in')
    expect(done.stdout).not.toContain('hidden')
    expect(existsSync(script)).toBe(true)
  })

  it("stops for an agent kept in the server's own folder, and says nothing was deleted there", () => {
    const w = world()
    const { dir } = lastingPaths(w.home)
    mkdirSync(join(dir, '.avow'))
    writeFileSync(join(dir, '.avow', 'agent.json'), 'its key')
    const done = w.run('remove')
    expect(done.status).toBe(1)
    expect(done.stdout).toContain('so nothing in it was deleted')
    expect(done.stdout).not.toContain('keep their keys')
    expect(readFileSync(join(dir, '.avow', 'agent.json'), 'utf8')).toBe('its key')
  })
})

describe('remove, over settings it cannot write', () => {
  it('says which clients it changed and which it could not, and keeps the server', async () => {
    const home = '/home/dev'
    const deps = { home, platform: 'linux' as const, appData: undefined }
    const [desktop, cursor] = [claudeDesktopConfig(deps), cursorGlobalConfig(deps)]
    const line = {
      command: `${home}/.avow-server/find-node`,
      args: [`${home}/.avow-server/node/mcp.js`, '--agent', 'agent'],
    }
    const files: Record<string, string> = {
      [desktop]: JSON.stringify({ mcpServers: { 'avow-sandbox': line } }),
      [cursor]: JSON.stringify({ mcpServers: { 'avow-sandbox': line } }),
    }
    const printed: string[] = []
    let deleted = false
    const clients: ClientDeps = {
      ...deps,
      run: () => false,
      read: (file) => files[file] ?? null,
      write(file, text) {
        if (file === cursor) throw Object.assign(new Error('EACCES: denied'), { code: 'EACCES' })
        files[file] = text
      },
      backup: () => {},
      isDir: () => false,
      claudeConfigDir: undefined,
      codexHome: undefined,
      onPath: () => false,
    }
    const removeServer = async () => {
      deleted = true
      return true
    }
    const print = (l: string) => printed.push(l)
    expect(await removeCommand([], { clients, cwd: home, home, removeServer, print })).toBe(1)
    expect(printed[0]).toBe('Removed Avow from Claude Desktop. Restart it to finish.')
    expect(printed[1]).toBe(
      `Cursor still has its entry named avow-sandbox, since ${cursor} can't be written.`,
    )
    expect(printed.join('\n')).not.toContain('EACCES')
    expect(deleted).toBe(false)
  })
})
