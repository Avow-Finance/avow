import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  addedLines,
  addToClient,
  type ClientDeps,
  claudeCodeConfig,
  claudeCodeLocalEntries,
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
function machineWith(
  files: Record<string, string> = {},
  ok: boolean | ((args: readonly string[], cwd?: string) => boolean) = true,
  dirs: readonly string[] = [],
) {
  const ran: string[][] = []
  const quiet: string[][] = []
  const inFolder: Record<string, string[][]> = {}
  const written: Record<string, string> = {}
  const backedUp: string[] = []
  const deps: ClientDeps = {
    run(command, args, opts = {}) {
      ran.push([command, ...args])
      if (opts.quiet) quiet.push([command, ...args])
      if (opts.cwd) inFolder[opts.cwd] = [...(inFolder[opts.cwd] ?? []), [command, ...args]]
      return typeof ok === 'function' ? ok(args, opts.cwd) : ok
    },
    read: (file) => written[file] ?? files[file] ?? null,
    write(file, text) {
      written[file] = text
    },
    backup: (file) => backedUp.push(file),
    isDir: (path) => dirs.includes(path),
    home: '/home/dev',
    platform: 'linux',
    appData: undefined,
    claudeConfigDir: undefined,
  }
  return { deps, ran, quiet, inFolder, written, backedUp }
}

const addLine = ['/usr/bin/node', '/srv/mcp.js', '--dir', '/work/agent']

describe('adding the MCP server to a client', () => {
  it("adds to Claude Code's user scope, so it starts this folder's agent in every folder", () => {
    const m = machineWith()
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    expect(m.ran).toEqual([
      ['claude', 'mcp', 'remove', '--scope', 'local', 'avow-sandbox'],
      ['claude', 'mcp', 'remove', '--scope', 'user', 'avow-sandbox'],
      ['claude', 'mcp', 'add', '--scope', 'user', 'avow-sandbox', '--', ...addLine],
    ])
    // A first add has nothing to remove, and the client's complaint about that would read as a
    // failure, so only the remove steps run silenced.
    expect(m.quiet).toEqual(m.ran.slice(0, 2))
    expect(added.message).toContain(
      "Claude Code now uses the agent in /work/agent, whichever folder you start it in. Running this command in another agent's folder switches Claude Code to that agent.",
    )
  })

  it('removes the local entry an earlier version left in any folder, which would shadow this one', () => {
    const config = claudeCodeConfig({ home: '/home/dev', claudeConfigDir: undefined })
    const servers = { 'avow-sandbox': { command: 'node' } }
    const m = machineWith(
      {
        [config]: JSON.stringify({
          mcpServers: servers,
          projects: {
            '/work/old-agent': { mcpServers: servers },
            '/work/agent': { mcpServers: servers },
            '/work/gone': { mcpServers: servers },
            '/work/stuck': { mcpServers: servers },
            '/work/other': { mcpServers: { other: { command: 'x' } } },
          },
        }),
      },
      (args, cwd) => !(cwd === '/work/stuck' && args[1] === 'remove'),
      ['/work/old-agent', '/work/agent', '/work/stuck'],
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    const removeLocal = ['claude', 'mcp', 'remove', '--scope', 'local', 'avow-sandbox']
    // Each removal runs in its own folder, since that's the folder Claude Code's local scope
    // reads, and a folder that's gone is left alone.
    expect(m.inFolder).toEqual({
      '/work/agent': [removeLocal],
      '/work/old-agent': [removeLocal],
      '/work/stuck': [removeLocal],
    })
    expect(m.ran.at(-1)).toEqual([
      'claude',
      'mcp',
      'add',
      '--scope',
      'user',
      'avow-sandbox',
      '--',
      ...addLine,
    ])
    expect(added.message).toContain(
      'Claude Code also kept an older Avow entry for /work/old-agent, which it would have started there in place of this agent, so that entry is gone.',
    )
    expect(added.message).not.toContain('older Avow entry for /work/agent')
    expect(added.message).toContain(
      "Claude Code still keeps an older Avow entry for /work/stuck, and starts that folder's agent there in place of this one. Run claude mcp remove --scope local avow-sandbox in that folder",
    )
  })

  it("reads Claude Code's settings where the person moved them, and finds no entry in a file it can't read", () => {
    expect(claudeCodeConfig({ home: '/home/dev', claudeConfigDir: '/cfg' })).toBe(
      '/cfg/.claude.json',
    )
    expect(claudeCodeLocalEntries(null, 'avow-sandbox')).toEqual([])
    expect(claudeCodeLocalEntries('not json', 'avow-sandbox')).toEqual([])
    expect(claudeCodeLocalEntries('{"projects":null}', 'avow-sandbox')).toEqual([])
    expect(
      claudeCodeLocalEntries(
        '{"projects":{"/b":{"mcpServers":{"avow-sandbox":{}}},"/a":{"mcpServers":{"avow-sandbox":{}}},"/c":{}}}',
        'avow-sandbox',
      ),
    ).toEqual(['/a', '/b'])
  })

  it("runs Codex's own command, which keeps one server for every folder", () => {
    const m = machineWith()
    const added = addToClient('codex', launch, r, m.deps)
    expect(added.ok).toBe(true)
    expect(m.ran).toEqual([
      ['codex', 'mcp', 'remove', 'avow-sandbox'],
      ['codex', 'mcp', 'add', 'avow-sandbox', '--', ...addLine],
    ])
    expect(m.quiet).toEqual([['codex', 'mcp', 'remove', 'avow-sandbox']])
    expect(added.message).toContain('Codex now uses the agent in /work/agent')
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
      `Added. Claude Code now uses the agent in /work/agent, whichever folder you start it in. Running this command in another agent's folder switches Claude Code to that agent. Start Claude Code in any folder by running claude, then tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead.`,
    )
  })

  it('has a folder with an agent book, and says why that differs from Start here', () => {
    expect(nextAfterAdd(true)).toMatch(/^ask it to book \$200 of GPU compute\. /)
    expect(nextAfterAdd(true)).toContain(
      'This folder already holds an Avow agent, so to start afresh as Start here does, run this command in a new empty folder instead',
    )
  })

  it('says to start the agent in any folder and speak to it, never to the shell', () => {
    const m = machineWith()
    expect(addToClient('claude-code', launch, r, m.deps).message).toMatch(
      /Start Claude Code in any folder by running claude, then tell it what you want/,
    )
    expect(addToClient('codex', launch, r, m.deps).message).toMatch(
      /Start Codex in any folder, then tell it what you want/,
    )
  })

  it('says which agent each client that keeps one server for every folder now uses', () => {
    const m = machineWith()
    const switches = "Running this command in another agent's folder switches"
    for (const client of ['claude-code', 'codex', 'vscode', 'claude-desktop'] as const) {
      const message = addToClient(client, launch, r, m.deps).message
      expect(message).toContain('now uses the agent in /work/agent')
      expect(message).toContain(switches)
    }
    // Cursor reads the project's own file, so each agent's folder keeps its own agent.
    const cursor = addToClient('cursor', launch, r, m.deps).message
    expect(cursor).toContain('Cursor reads it in this folder only')
    expect(cursor).not.toContain(switches)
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
