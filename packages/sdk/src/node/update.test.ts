import { describe, expect, it } from 'vitest'
import type { KeptServer } from './lasting-server.js'
import { type ClientDeps, claudeCodeConfig, claudeDesktopConfig } from './mcp-clients.js'
import { updateCommand } from './update.js'

const START = {
  command: '/home/dev/.avow/server/find-node',
  script: '/home/dev/.avow/server/node/mcp.js',
}
const at = { start: START, dir: '/home/dev/.avow/server', version: '0.19.0' }

/** The command over settings held in memory, where any write to a client would fail the test. */
function run(argv: string[], kept: KeptServer | Error, files: Record<string, string> = {}) {
  const printed: string[] = []
  const asked: boolean[] = []
  const never = () => {
    throw new Error('update changed a client')
  }
  const clients: ClientDeps = {
    run: never,
    write: never,
    backup: never,
    read: (file) => files[file] ?? null,
    isDir: () => false,
    home: '/home/dev',
    platform: 'linux',
    appData: undefined,
    claudeConfigDir: undefined,
    codexHome: undefined,
    onPath: () => false,
  }
  const code = updateCommand(argv, {
    clients,
    keep: ({ allowOlder }) => {
      asked.push(allowOlder)
      if (kept instanceof Error) throw kept
      return kept
    },
    print: (line) => printed.push(line),
  })
  return { code, printed, asked }
}

const settings = (args: string[]) =>
  JSON.stringify({ mcpServers: { 'avow-sandbox': { command: 'node', args } } })
const CLAUDE = claudeCodeConfig({ home: '/home/dev', claudeConfigDir: undefined })
const DESKTOP = claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })
const OLD = '/home/dev/.npm/_npx/1a2b/node_modules/@avow-finance/sdk/dist/node/mcp.js'

describe('update', () => {
  it('says both versions and which client to restart, and changes no client', () => {
    const r = run(
      [],
      { ...at, did: 'updated', other: '0.18.0' },
      {
        [CLAUDE]: settings([START.script, '--agent', 'agent']),
      },
    )
    expect(r.code).toBe(0)
    expect(r.asked).toEqual([false])
    expect(r.printed).toEqual([
      "Updated Avow's server from 0.18.0 to 0.19.0, in /home/dev/.avow/server.",
      'Restart Claude Code to use it.',
    ])
  })

  it('names each client that still starts another copy, with the whole line that moves it', () => {
    const r = run(
      [],
      { ...at, did: 'made' },
      {
        [CLAUDE]: settings([OLD, '--agent', 'seller', '--tools', 'buying,selling']),
        [DESKTOP]: settings([OLD, '--dir', '/work/my agent']),
      },
    )
    expect(r.code).toBe(0)
    expect(r.printed[1]).toBe(
      "Claude Code still starts another copy of Avow's server, which this didn't change. To move it to this one, run npx avow-sandbox@latest init --name seller --tools buying,selling claude-code",
    )
    expect(r.printed[2]).toContain(
      "run npx avow-sandbox@latest --dir '/work/my agent' mcp add claude-desktop",
    )
  })

  it('refuses to go back to an older version unless told to, with the line that does', () => {
    const r = run([], { ...at, did: 'kept', other: '0.18.0' })
    expect(r.code).toBe(1)
    expect(r.printed).toHaveLength(1)
    expect(r.printed[0]).toContain('npx avow-sandbox@0.18.0 update --allow-older')
    expect(run(['--allow-older'], { ...at, did: 'moved_back', other: '0.20.0' }).asked).toEqual([
      true,
    ])
  })

  it('says so when there was nothing to do, nobody to use it or no way to write', () => {
    expect(run([], { ...at, did: 'same' }).printed).toEqual([
      "Avow's server is already at 0.19.0.",
      'No client starts it yet. Run npx avow-sandbox@latest init to give one an agent.',
    ])
    const failed = run([], new Error('EACCES'))
    expect(failed.code).toBe(1)
    expect(failed.printed[0]).toContain('EACCES')
    expect(run(['--force'], { ...at, did: 'same' })).toMatchObject({ code: 1, asked: [] })
  })
})
