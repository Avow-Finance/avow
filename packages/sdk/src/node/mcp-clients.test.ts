import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { folderAgent } from './agent-home.js'
import {
  addedLines,
  addToClient,
  type ClaudeCodeEntry,
  type ClientDeps,
  claudeCodeConfig,
  claudeCodeEntries,
  claudeDesktopConfig,
  clientStart,
  folderNote,
  isAvowServer,
  isMcpClient,
  mcpServersJson,
  nextAfterAdd,
  PROJECT_FILE_NOTE,
  restoreLine,
  type ServerLaunch,
  WANT_EXAMPLE,
} from './mcp-clients.js'

const launch: ServerLaunch = {
  name: 'avow-sandbox',
  command: '/usr/bin/node',
  args: ['/srv/dist/node/mcp.js', '--dir', '/work/agent'],
}
const r = { place: folderAgent('/work/agent'), next: nextAfterAdd(false, 'claude-code') }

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
    list: () => [],
    real: () => null,
    home: '/home/dev',
    platform: 'linux',
    appData: undefined,
    claudeConfigDir: undefined,
    codexHome: undefined,
    onPath: () => false,
  }
  return { deps, ran, quiet, inFolder, written, backedUp }
}

const addLine = ['/usr/bin/node', '/srv/dist/node/mcp.js', '--dir', '/work/agent']

const CONFIG = claudeCodeConfig({ home: '/home/dev', claudeConfigDir: undefined })
const removeLocal = ['claude', 'mcp', 'remove', '--scope', 'local', 'avow-sandbox']
const removeUser = ['claude', 'mcp', 'remove', '--scope', 'user', 'avow-sandbox']
const addUser = ['claude', 'mcp', 'add', '--scope', 'user', 'avow-sandbox', '--', ...addLine]

/** An Avow entry as an earlier `mcp add` left it, for the agent in `dir`. */
const avowEntry = (dir: string) => ({
  type: 'stdio',
  command: '/usr/bin/node',
  args: ['/old/node_modules/@avow-finance/sdk/dist/node/mcp.js', '--dir', dir],
  env: {},
})

/** Claude Code's settings file holding these local entries, and this user-scope one. */
const settings = (local: Record<string, unknown>, user?: unknown) => ({
  [CONFIG]: JSON.stringify({
    ...(user === undefined ? {} : { mcpServers: { 'avow-sandbox': user } }),
    projects: Object.fromEntries(
      Object.entries(local).map(([folder, entry]) => [
        folder,
        { mcpServers: { 'avow-sandbox': entry } },
      ]),
    ),
  }),
})

describe("adding the MCP server to Claude Code's user scope", () => {
  it("adds for every folder, so Claude Code starts this folder's agent wherever it runs", () => {
    const m = machineWith()
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    // With no entry to replace, it removes nothing and adds once.
    expect(m.ran).toEqual([addUser])
    expect(added.message).toContain(
      "Claude Code now uses the agent in /work/agent, whichever folder you start it in. Running this command in another agent's folder switches Claude Code to that agent, and a session already open keeps the agent it started with until you restart Claude Code.",
    )
    expect(added.message).toContain(PROJECT_FILE_NOTE)
  })

  it("removes another folder's Avow entry, which would shadow this one, with the line that puts it back", () => {
    const m = machineWith(settings({ '/work/old agent': avowEntry('/work/old agent') }), true, [
      '/work/old agent',
    ])
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    // The removal runs in the entry's own folder, since that's the folder Claude Code's local
    // scope reads, silenced, since a first add has nothing there.
    expect(m.inFolder).toEqual({ '/work/old agent': [removeLocal] })
    expect(m.quiet).toEqual([removeLocal])
    expect(m.ran.at(-1)).toEqual(addUser)
    expect(added.message).toContain(
      'This command removed the older Avow entry Claude Code kept for /work/old agent, which it would have started in place of this agent.',
    )
    expect(added.message).toContain(
      "  cd '/work/old agent' && claude mcp add --scope local avow-sandbox -- /usr/bin/node /old/node_modules/@avow-finance/sdk/dist/node/mcp.js --dir '/work/old agent'",
    )
  })

  it('names every folder whose entry it removed, with a line for each', () => {
    const folders = ['/work/a', '/work/b', '/work/c']
    const m = machineWith(
      settings(Object.fromEntries(folders.map((f) => [f, avowEntry(f)]))),
      true,
      folders,
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.message).toContain(
      'This command removed the older Avow entries Claude Code kept for /work/a, /work/b and /work/c, which it would have started in place of this agent.',
    )
    for (const f of folders) {
      expect(added.message).toContain(
        `  cd ${f} && claude mcp add --scope local avow-sandbox -- /usr/bin/node /old/node_modules/@avow-finance/sdk/dist/node/mcp.js --dir ${f}`,
      )
    }
    expect(added.message).not.toMatch(/that entry is gone/)
  })

  it('leaves an entry under the name that starts something else alone, and says so', () => {
    const own = { type: 'stdio', command: 'python', args: ['my_server.py'], env: {} }
    const remote = { type: 'http', url: 'https://example.com/mcp' }
    const noDir = { type: 'stdio', command: '/usr/bin/node', args: ['/x/node/mcp.js'], env: {} }
    const m = machineWith(
      settings({ '/work/mine': own, '/work/http': remote, '/work/nodir': noDir }),
      true,
      ['/work/mine', '/work/http', '/work/nodir'],
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    expect(m.inFolder).toEqual({})
    expect(m.ran).toEqual([addUser])
    for (const f of ['/work/mine', '/work/http', '/work/nodir']) {
      expect(added.message).toContain(
        `Claude Code keeps an entry named avow-sandbox for ${f} that doesn't start an Avow agent, so it was left as it is`,
      )
    }
  })

  it("adds nothing over a user-scope entry under the name that isn't Avow's, and removes nothing", () => {
    const m = machineWith(
      settings(
        { '/work/old': avowEntry('/work/old') },
        { type: 'stdio', command: 'python', args: ['mine.py'], env: {} },
      ),
      true,
      ['/work/old'],
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(m.ran).toEqual([])
    expect(added.message).toContain(
      "Claude Code already holds a user-scope server named avow-sandbox that doesn't start an Avow agent, so it was left as it is and nothing was added or removed.",
    )
  })

  it('replaces the user-scope Avow entry for another agent, with the line that puts it back', () => {
    const m = machineWith(settings({}, avowEntry('/work/before')))
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(m.ran).toEqual([removeUser, addUser])
    expect(added.message).toContain('kept for every folder')
    // Claude Code refuses to add over the entry this command put there, so the line removes it first.
    expect(added.message).toContain(
      '  claude mcp remove --scope user avow-sandbox && claude mcp add --scope user avow-sandbox -- /usr/bin/node /old/node_modules/@avow-finance/sdk/dist/node/mcp.js --dir /work/before',
    )
  })

  it('says nothing to put back for an entry that starts exactly this agent', () => {
    const same = { type: 'stdio', command: launch.command, args: [...launch.args], env: {} }
    const m = machineWith(settings({ '/work/agent': same }, same), true, ['/work/agent'])
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(m.ran).toEqual([removeLocal, removeUser, addUser])
    expect(added.message).not.toMatch(/This command removed/)
  })

  it('repairs an older line for this same agent with nothing to put back', () => {
    const m = machineWith(settings({}, avowEntry('/work/agent')))
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(m.ran).toEqual([removeUser, addUser])
    expect(added.message).not.toMatch(/This command removed/)
    // Where the add fails the old line is gone all the same, so the way back is given.
    const failing = machineWith(settings({}, avowEntry('/work/agent')), (a) => a[1] !== 'add')
    const failed = addToClient('claude-code', launch, r, failing.deps)
    expect(failed.ok).toBe(false)
    expect(failed.message).toContain('claude mcp add --scope user avow-sandbox -- /usr/bin/node')
  })

  it('names what it removed and how to put it back when the final add fails', () => {
    const m = machineWith(
      settings({ '/work/old': avowEntry('/work/old') }),
      (args) => args[1] !== 'add',
      ['/work/old'],
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(added.message).toContain('"claude" "mcp" "add" "--scope" "user" "avow-sandbox"')
    expect(added.message).toContain(
      'This command removed the older Avow entry Claude Code kept for /work/old',
    )
    expect(added.message).toContain(
      '  cd /work/old && claude mcp add --scope local avow-sandbox -- /usr/bin/node /old/node_modules/@avow-finance/sdk/dist/node/mcp.js --dir /work/old',
    )
  })

  it('names a folder whose entry it could not remove, and skips one that is gone', () => {
    const m = machineWith(
      settings({ '/work/stuck': avowEntry('/work/stuck'), '/work/gone': avowEntry('/work/gone') }),
      (args, cwd) => !(cwd === '/work/stuck' && args[1] === 'remove'),
      ['/work/stuck'],
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    expect(m.inFolder).toEqual({ '/work/stuck': [removeLocal] })
    expect(added.message).toContain(
      "Claude Code still keeps an older Avow entry for /work/stuck, and starts that folder's agent there in place of this one. Run cd /work/stuck && claude mcp remove --scope local avow-sandbox",
    )
    expect(added.message).not.toContain('/work/gone')
  })

  it("still adds when Claude Code's settings can't be read, and says it looked for no older entries", () => {
    for (const code of ['EISDIR', 'EACCES']) {
      const m = machineWith()
      m.deps.read = () => {
        throw Object.assign(new Error(`${code}: cannot read`), { code })
      }
      const added = addToClient('claude-code', launch, r, m.deps)
      expect(added.ok).toBe(true)
      expect(m.ran).toEqual([addUser])
      expect(added.message).toContain(
        `Claude Code's settings at ${CONFIG} couldn't be read (${code}), so this command found no older Avow entries to remove.`,
      )
    }
  })

  it("reads Claude Code's settings where the person moved them, and each entry's shape", () => {
    expect(claudeCodeConfig({ home: '/home/dev', claudeConfigDir: '/cfg' })).toBe(
      '/cfg/.claude.json',
    )
    expect(claudeCodeEntries('not json', 'avow-sandbox')).toEqual({ user: null, local: [] })
    expect(claudeCodeEntries('{"projects":null}', 'avow-sandbox')).toEqual({
      user: null,
      local: [],
    })
    const read = claudeCodeEntries(
      JSON.stringify({
        projects: {
          '/b': { mcpServers: { 'avow-sandbox': avowEntry('/b') } },
          '/a': { mcpServers: { 'avow-sandbox': { type: 'sse', url: 'x' } } },
          '/c': {},
        },
      }),
      'avow-sandbox',
    )
    expect(read.local.map((l) => l.folder)).toEqual(['/a', '/b'])
    expect(read.local.map((l) => isAvowServer(l.entry))).toEqual([false, true])
    // The registry listing's shape, which runs the package through npx.
    const listing = {
      kind: 'stdio',
      server: {
        command: 'npx',
        args: ['-y', 'avow-sandbox@0.16.13', 'mcp', '--dir', '/x'],
        env: {},
      },
    } satisfies ClaudeCodeEntry
    expect(isAvowServer(listing)).toBe(true)
    expect(
      isAvowServer({
        kind: 'stdio',
        server: { ...listing.server, args: ['-y', 'avow-sandbox', 'mcp'] },
      }),
    ).toBe(false)
  })

  it('writes a restore line the shell reads back word for word', () => {
    expect(
      restoreLine(
        'avow-sandbox',
        { command: 'node', args: ["/it's here/mcp.js", '--dir', '/a b'] },
        '/a b',
      ),
    ).toBe(
      "cd '/a b' && claude mcp add --scope local avow-sandbox -- node '/it'\\''s here/mcp.js' --dir '/a b'",
    )
  })

  it('leaves an Avow entry that sets environment variables alone, never printing their values', () => {
    const secret = { ...avowEntry('/work/env'), env: { API_TOKEN: 'sk-very-secret', MODE: 'x' } }
    const m = machineWith(settings({ '/work/env': secret }), true, ['/work/env'])
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(true)
    expect(m.inFolder).toEqual({})
    expect(m.ran).toEqual([addUser])
    expect(added.message).toContain(
      'Claude Code keeps an Avow entry for /work/env that sets environment variables (API_TOKEN, MODE), which this command never sets, so it was left as it is',
    )
    expect(added.message).toContain('Run cd /work/env && claude mcp get avow-sandbox to see it')
    expect(added.message).not.toContain('sk-very-secret')
  })

  it('adds nothing over a user-scope Avow entry that sets environment variables', () => {
    const m = machineWith(
      settings({}, { ...avowEntry('/work/u'), env: { API_TOKEN: 'sk-secret' } }),
    )
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(m.ran).toEqual([])
    expect(added.message).toContain(
      'Claude Code already holds a user-scope server named avow-sandbox that sets environment variables (API_TOKEN)',
    )
    expect(added.message).not.toContain('sk-secret')
  })
})

describe('adding the MCP server to a client', () => {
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
      args: ['/srv/dist/node/mcp.js', '--dir', '/work/agent'],
    })
  })

  it("quotes a client's own command for the shell on Windows, and runs it with none elsewhere", () => {
    const args = ['mcp', 'add', 'C:\\Program Files\\nodejs\\node.exe']
    expect(clientStart('win32', 'claude', args)).toEqual({
      command: 'claude mcp add ^"C:\\Program^ Files\\nodejs\\node.exe^"',
      args: [],
      shell: true,
    })
    expect(clientStart('darwin', 'claude', args)).toEqual({ command: 'claude', args, shell: false })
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
        'avow-sandbox': {
          command: '/usr/bin/node',
          args: ['/srv/dist/node/mcp.js', '--dir', '/work/agent'],
        },
      },
    })
    expect(m.backedUp).toEqual([file])
  })

  it('says which agent an entry it replaced started, where the old file is and how to go on using it', () => {
    const file = claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })
    const add = (args: readonly string[]) => {
      const entry = { command: '/usr/bin/node', args: ['/old/dist/node/mcp.js', ...args] }
      const m = machineWith({ [file]: JSON.stringify({ mcpServers: { 'avow-sandbox': entry } }) })
      const added = addToClient('claude-desktop', launch, r, m.deps)
      expect(added.ok).toBe(true)
      expect(m.backedUp).toEqual([file])
      return added.message
    }
    const folder = add(['--dir', '/work/old'])
    expect(folder).toContain(
      `This replaced the Avow entry there, which started the agent in /work/old, and the file as it was is kept in ${file}.bak.`,
    )
    expect(folder).toContain(
      'cd /work/old && npx avow-sandbox agent adopt <name>, then npx avow-sandbox agent use <name> claude-desktop.',
    )
    const named = add(['--agent', 'buyer'])
    expect(named).toContain('which started your agent named buyer')
    expect(named).toContain('run npx avow-sandbox agent use buyer claude-desktop.')
    // The same agent under an older script is no other agent, so nothing is said.
    expect(add(['--dir', '/work/agent'])).not.toContain('This replaced')
  })

  it("leaves a config file that isn't JSON alone and says what to add", () => {
    const file = claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })
    const m = machineWith({ [file]: 'not json' })
    const added = addToClient('claude-desktop', launch, r, m.deps)
    expect(added.ok).toBe(false)
    expect(added.message).toContain('"mcpServers"')
    expect(m.written).toEqual({})
  })

  it('leaves a file that holds no JSON object, or whose mcpServers is none, alone', () => {
    const file = claudeDesktopConfig({ home: '/home/dev', platform: 'linux', appData: undefined })
    for (const text of ['null', '[]', '3', '{"mcpServers": null}', '{"mcpServers": []}']) {
      const m = machineWith({ [file]: text })
      const added = addToClient('claude-desktop', launch, r, m.deps)
      expect(added.ok, text).toBe(false)
      expect(added.message, text).toContain('left as it is')
      expect(m.written, text).toEqual({})
      expect(m.backedUp, text).toEqual([])
    }
  })

  it("leaves an entry under the server's name that starts something else or sets environment variables", () => {
    const desktop = claudeDesktopConfig({
      home: '/home/dev',
      platform: 'linux',
      appData: undefined,
    })
    const cursor = join('/work/agent', '.cursor', 'mcp.json')
    const someone = { command: 'docker', args: ['run', 'someone/avow-sandbox'] }
    const withEnv = {
      command: 'node',
      args: ['/old/dist/node/mcp.js', '--dir', '/work/old'],
      env: { AVOW_TOKEN: 'x' },
    }
    for (const [client, file] of [
      ['claude-desktop', desktop],
      ['cursor', cursor],
    ] as const) {
      for (const entry of [someone, withEnv]) {
        const m = machineWith({ [file]: JSON.stringify({ mcpServers: { 'avow-sandbox': entry } }) })
        const added = addToClient(client, launch, r, m.deps)
        expect(added.ok).toBe(false)
        expect(added.message).toContain('already holds a server named avow-sandbox')
        expect(m.written).toEqual({})
      }
    }
    expect(
      addToClient(
        'claude-desktop',
        launch,
        r,
        machineWith({
          [desktop]: JSON.stringify({
            mcpServers: {
              'avow-sandbox': {
                command: 'node',
                args: ['/old/dist/node/mcp.js', '--agent', 'buyer'],
              },
            },
          }),
        }).deps,
      ).ok,
    ).toBe(true)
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
        'avow-sandbox': {
          command: '/usr/bin/node',
          args: ['/srv/dist/node/mcp.js', '--dir', '/work/agent'],
        },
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
    const next = nextAfterAdd(false, 'claude-code')
    expect(next).toContain(`"${WANT_EXAMPLE}"`)
    expect(next).toMatch(/If you already have an Avow business, ask it to connect to that business/)
    expect(next.indexOf(WANT_EXAMPLE)).toBeLessThan(next.indexOf('connect'))
  })

  it('reads as one message in every client it adds to', () => {
    const m = machineWith()
    const added = addToClient('claude-code', launch, r, m.deps)
    expect(added.message).toBe(
      `Added. Claude Code now uses the agent in /work/agent, whichever folder you start it in. Running this command in another agent's folder switches Claude Code to that agent, and a session already open keeps the agent it started with until you restart Claude Code. ${PROJECT_FILE_NOTE} Start Claude Code in any folder by running claude, then tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead.`,
    )
  })

  it('has a connected agent told what to buy too, and names init for a new one', () => {
    const next = nextAfterAdd(true, 'cursor')
    expect(next).toContain(`"${WANT_EXAMPLE}"`)
    expect(next).toContain('it books within the limits you approved')
    // `mcp add` in a new empty folder adds nothing, so a fresh start is init's.
    expect(next).toContain('run npx avow-sandbox init --name <name> cursor instead')
    expect(next).not.toMatch(/empty folder|GPU compute/)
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
  it('sends a person who ran it in their home folder to init or a new empty folder', () => {
    expect(folderNote('cursor', '/Users/someone', '/Users/someone')).toContain(
      'Run npx avow-sandbox init --name <name> cursor instead, which keeps a named agent apart in .avow/agents, or make a new empty folder for the agent and run this command there.',
    )
    expect(folderNote('cursor', '/Users/someone/', '/Users/someone')).not.toBeNull()
    expect(folderNote('cursor', '/Users/someone/avow-agent', '/Users/someone')).toBeNull()
  })

  it('says nothing about the folder when the add failed', () => {
    const home = '/Users/someone'
    const ok = { ok: true, message: 'Added.' }
    expect(addedLines(ok, 'cursor', home, home)).toEqual([
      'Added.',
      folderNote('cursor', home, home),
    ])
    expect(addedLines({ ok: false, message: 'Failed.' }, 'cursor', home, home)).toEqual(['Failed.'])
    expect(addedLines(ok, 'cursor', `${home}/avow-agent`, home)).toEqual(['Added.'])
  })
})
