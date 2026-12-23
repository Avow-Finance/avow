import { describe, expect, it } from 'vitest'
import type { KeptServer } from './lasting-server.js'
import { type ClientDeps, claudeCodeConfig, claudeDesktopConfig } from './mcp-clients.js'
import { updateCommand } from './update.js'

const START = {
  command: '/home/dev/.avow-server/find-node',
  script: '/home/dev/.avow-server/node/mcp.js',
}
const at = {
  start: START,
  dir: '/home/dev/.avow-server',
  version: '0.19.0',
  node: '/n',
  passedOver: null,
}

/** The command over settings held in memory, where any write to a client would fail the test. */
async function run(
  argv: string[],
  kept: KeptServer | Error,
  files: Record<string, string> = {},
  installed: string[] = [],
) {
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
    list: () => [],
    real: () => null,
    home: '/home/dev',
    platform: 'linux',
    appData: undefined,
    claudeConfigDir: undefined,
    codexHome: undefined,
    onPath: (command) => installed.includes(command),
  }
  const code = await updateCommand(argv, {
    clients,
    cwd: '/work/app',
    keep: async ({ allowOlder }) => {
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
  it('says both versions and which client to restart, and changes no client', async () => {
    const r = await run(
      [],
      { ...at, did: 'updated', other: '0.18.0' },
      {
        [CLAUDE]: settings([START.script, '--agent', 'agent']),
      },
    )
    expect(r.code).toBe(0)
    expect(r.asked).toEqual([false])
    expect(r.printed).toEqual([
      "Updated Avow's server from 0.18.0 to 0.19.0, in /home/dev/.avow-server.",
      'Restart Claude Code to use it.',
    ])
  })

  it('names each client that still starts another copy, with the whole line that moves it', async () => {
    const r = await run(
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

  it('refuses to go back to an older version unless told to, with the line that does', async () => {
    const r = await run([], { ...at, did: 'kept', other: '0.18.0' })
    expect(r.code).toBe(1)
    expect(r.printed).toHaveLength(1)
    expect(r.printed[0]).toContain('npx avow-sandbox@0.18.0 update --allow-older')
    expect(
      (await run(['--allow-older'], { ...at, did: 'moved_back', other: '0.20.0' })).asked,
    ).toEqual([true])
  })

  it('says so when there was nothing to do, nobody to use it or no way to write', async () => {
    expect((await run([], { ...at, did: 'same' })).printed).toEqual([
      "Avow's server is already at 0.19.0.",
      'This found no client that starts it. Run npx avow-sandbox@latest init to give one an agent.',
    ])
    const failed = await run([], new Error('EACCES'))
    expect(failed.code).toBe(1)
    expect(failed.printed[0]).toContain('EACCES')
    expect(await run(['--force'], { ...at, did: 'same' })).toMatchObject({ code: 1, asked: [] })
  })

  it("names Cursor's project lines and Claude Code's folder entries, each with what moves it", async () => {
    const claude = JSON.stringify({
      projects: {
        '/work/one two': {
          mcpServers: {
            'avow-sandbox': { command: 'node', args: [OLD, '--dir', '/work/one two'] },
          },
        },
        '/work/set': {
          mcpServers: {
            'avow-sandbox': {
              command: 'node',
              args: [OLD, '--agent', 'a'],
              env: { KEY: 'hidden' },
            },
          },
        },
      },
    })
    const r = await run(
      [],
      { ...at, did: 'updated', other: '0.18.0' },
      {
        [CLAUDE]: claude,
        '/work/app/.cursor/mcp.json': settings([OLD, '--dir', '/work/app']),
        '/work/one two/.cursor/mcp.json': settings([START.script, '--dir', '/work/one two']),
      },
      ['cursor'],
    )
    const text = r.printed.join('\n')
    expect(text).toContain(
      "Claude Code in /work/one two still starts another copy of Avow's server, which this didn't change. To move it to this one, run cd '/work/one two' && claude mcp remove --scope local avow-sandbox && cd '/work/one two' && claude mcp add --scope local avow-sandbox -- /home/dev/.avow-server/find-node /home/dev/.avow-server/node/mcp.js --dir '/work/one two'",
    )
    expect(text).toContain(
      `Claude Code in /work/set still starts another copy of Avow's server, which this didn't change. To move it to this one, set its command to ${START.command} and its first argument to ${START.script} in ${CLAUDE}`,
    )
    expect(text).not.toContain('hidden')
    expect(text).toContain('run npx avow-sandbox@latest --dir /work/app mcp add cursor')
    expect(text).toContain('Restart Cursor to use it.')
    expect(text).toContain("Cursor doesn't list its projects")
    expect(text).not.toContain('no client')
  })

  it('claims to have found no client only when every file it looks in read', async () => {
    const r = await run(
      [],
      { ...at, did: 'same' },
      {
        [CLAUDE]: '{ "avow-sandbox"',
        [DESKTOP]: '// avow-sandbox',
      },
    )
    expect(r.printed).toContain(
      `Claude Code's settings at ${CLAUDE} didn't read, so this can't say what it starts.`,
    )
    expect(r.printed.join('\n')).toContain("Claude Desktop's settings at")
    expect(r.printed.join('\n')).not.toContain('no client')
  })
})
