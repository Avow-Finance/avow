import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { lastingPaths } from './lasting-server.js'

const CLI = fileURLToPath(new URL('../../dist/node/cli.js', import.meta.url))

/** A home folder with one named agent and its key, and a `claude` that logs what it's asked. */
function world() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'avow remove ')))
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
    writeFileSync(w.cursor, JSON.stringify({ mcpServers: { ...config.mcpServers, other }, a: 1 }))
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
      writeFileSync(join(dir, 'claude_desktop_config.json'), '{ not json')
    }
    const done = w.run('remove')
    expect(done.status).toBe(1)
    expect(done.stdout).toContain(
      'Cursor has an avow-sandbox entry that sets environment variables',
    )
    expect(done.stdout).toContain("Claude Desktop's settings at")
    expect(done.stdout).not.toContain('hidden')
    expect(json(w.cursor)).toEqual(config)
    expect(existsSync(lastingPaths(w.home).script)).toBe(true)
  })
})
