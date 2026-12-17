import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addedLines,
  addToClient,
  type ClientDeps,
  claudeDesktopConfig,
  folderNote,
  isMcpClient,
  mcpServersJson,
  nextAfterAdd,
  type ServerLaunch,
  WANT_EXAMPLE,
} from './mcp-clients.js'

const launch: ServerLaunch = {
  name: 'avow-sandbox',
  command: '/usr/bin/node',
  args: ['/srv/mcp.js', '--dir', '/work/agent'],
}
const r = { dir: '/work/agent', next: nextAfterAdd(false) }

/** A machine in memory, which records the commands run and the files written. */
function machineWith(files: Record<string, string> = {}, ok = true) {
  const ran: string[][] = []
  const quiet: string[][] = []
  const written: Record<string, string> = {}
  const backedUp: string[] = []
  const deps: ClientDeps = {
    run(command, args, silenced = false) {
      ran.push([command, ...args])
      if (silenced) quiet.push([command, ...args])
      return ok
    },
    read: (file) => written[file] ?? files[file] ?? null,
    write(file, text) {
      written[file] = text
    },
    backup: (file) => backedUp.push(file),
    home: '/home/dev',
    platform: 'linux',
    appData: undefined,
  }
  return { deps, ran, quiet, written, backedUp }
}

describe('adding the MCP server to a client', () => {
  it("runs Claude Code's and Codex's own commands, replacing an earlier entry", () => {
    for (const client of ['claude-code', 'codex'] as const) {
      const m = machineWith()
      const tool = client === 'codex' ? 'codex' : 'claude'
      expect(addToClient(client, launch, r, m.deps).ok).toBe(true)
      expect(m.ran).toEqual([
        [tool, 'mcp', 'remove', 'avow-sandbox'],
        [
          tool,
          'mcp',
          'add',
          'avow-sandbox',
          '--',
          '/usr/bin/node',
          '/srv/mcp.js',
          '--dir',
          '/work/agent',
        ],
      ])
      // A first add has nothing to remove, and the client's complaint about that would read
      // as a failure, so only the remove step runs silenced.
      expect(m.quiet).toEqual([[tool, 'mcp', 'remove', 'avow-sandbox']])
    }
  })

  it('adds a stdio server to VS Code through its own command', () => {
    const m = machineWith()
    addToClient('vscode', launch, r, m.deps)
    const [command, flag, spec] = m.ran[0] ?? []
    expect([command, flag]).toEqual(['code', '--add-mcp'])
    expect(JSON.parse(spec ?? '')).toEqual({
      name: 'avow-sandbox',
      type: 'stdio',
      command: '/usr/bin/node',
      args: ['/srv/mcp.js', '--dir', '/work/agent'],
    })
  })

  it('gives the exact line to run when a client command fails', () => {
    const m = machineWith({}, false)
    const added = addToClient('codex', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(added.message).toContain('"codex" "mcp" "add" "avow-sandbox" "--" "/usr/bin/node"')
  })

  it("writes Cursor's project file, keeping every other server and a copy of the old file", () => {
    const file = join('/work/agent', '.cursor', 'mcp.json')
    const m = machineWith({ [file]: JSON.stringify({ mcpServers: { other: { command: 'x' } } }) })
    expect(addToClient('cursor', launch, r, m.deps).ok).toBe(true)
    expect(JSON.parse(m.written[file] ?? '')).toEqual({
      mcpServers: {
        other: { command: 'x' },
        'avow-sandbox': { command: '/usr/bin/node', args: ['/srv/mcp.js', '--dir', '/work/agent'] },
      },
    })
    expect(m.backedUp).toEqual([file])
  })

  it("leaves a config file that isn't JSON alone and says what to add", () => {
    const file = claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })
    const m = machineWith({ [file]: 'not json' })
    const added = addToClient('claude-desktop', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(added.message).toContain('"mcpServers"')
    expect(m.written).toEqual({})
  })

  it("finds Claude Desktop's file on each platform", () => {
    expect(
      claudeDesktopConfig({ home: '/Users/dev', platform: 'darwin', appData: undefined }),
    ).toBe('/Users/dev/Library/Application Support/Claude/claude_desktop_config.json')
    expect(claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })).toBe(
      '/home/dev/.config/Claude/claude_desktop_config.json',
    )
  })

  it('prints the block any other client reads, and knows only the clients it sets up', () => {
    expect(JSON.parse(mcpServersJson(launch))).toEqual({
      mcpServers: {
        'avow-sandbox': { command: '/usr/bin/node', args: ['/srv/mcp.js', '--dir', '/work/agent'] },
      },
    })
    expect(isMcpClient('cursor')).toBe(true)
    expect(isMcpClient('windsurf')).toBe(false)
    expect(isMcpClient(undefined)).toBe(false)
  })
})

describe('what mcp add says to ask the agent next', () => {
  const startHere = readFileSync(
    join(import.meta.dirname, '../../../../fern/docs/pages/start-here.mdx'),
    'utf8',
  )

  it("gives a folder with no agent Start here's want sentence, and connecting only for a business that exists", () => {
    // MDX escapes the dollar sign, so the docs read it back with the escape taken out.
    expect(startHere.replaceAll('\\$', '$')).toContain(`> ${WANT_EXAMPLE}`)
    const next = nextAfterAdd(false)
    expect(next).toContain(`"${WANT_EXAMPLE}"`)
    expect(next).toMatch(/If you already have an Avow business, ask it to connect to that business/)
    expect(next.indexOf(WANT_EXAMPLE)).toBeLessThan(next.indexOf('connect'))
  })

  it('reads as one message in every client it adds to', () => {
    const m = machineWith()
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.message).toBe(
      `Added. Start Claude Code in this folder by running claude, then tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead.`,
    )
  })

  it('has a folder with an agent book, and says why that differs from Start here', () => {
    expect(nextAfterAdd(true)).toMatch(/^ask it to book \$200 of GPU compute\. /)
    expect(nextAfterAdd(true)).toContain(
      'This folder already holds an Avow agent, so to start afresh as Start here does, run this command in a new empty folder instead',
    )
  })

  it('says to start the agent in the folder and speak to it, never to the shell', () => {
    const m = machineWith()
    expect(addToClient('claude-code', launch, r, m.deps).message).toMatch(
      /^Added\. Start Claude Code in this folder by running claude, then tell it what you want/,
    )
    expect(addToClient('codex', launch, r, m.deps).message).toMatch(
      /^Added\. Start Codex in this folder, then tell it what you want/,
    )
  })
})

describe('the folder mcp add runs in', () => {
  it('sends a person who ran it in their home folder to a new empty folder', () => {
    expect(folderNote('/Users/someone', '/Users/someone')).toContain(
      'Make a new empty folder for the agent and run this command there instead.',
    )
    expect(folderNote('/Users/someone/', '/Users/someone')).not.toBeNull()
    expect(folderNote('/Users/someone/avow-agent', '/Users/someone')).toBeNull()
  })

  it('says nothing about the folder when the add failed', () => {
    const home = '/Users/someone'
    const ok = { ok: true, message: 'Added.' }
    expect(addedLines(ok, home, home)).toEqual(['Added.', folderNote(home, home)])
    expect(addedLines({ ok: false, message: 'Failed.' }, home, home)).toEqual(['Failed.'])
    expect(addedLines(ok, `${home}/avow-agent`, home)).toEqual(['Added.'])
  })
})
