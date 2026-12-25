import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { tempFolder } from '../test/temp.js'
import { processOn, wanted } from '../test/want-processes.js'
import { avow } from '../test/want-setup-avow.js'
import { type AgentCommandDeps, agentCommand, initCommand, sayNext } from './agent-commands.js'
import { agentsRoot, existingHomeAgent, folderHoldsAgent, homeAgentNames } from './agent-home.js'
import { clientAgents } from './client-agents.js'
import { clientNoAgentLines } from './command-buckets.js'
import type { KeptServer } from './lasting-server.js'
import {
  CLIENT_NAMES,
  claudeCodeConfig,
  folderNote,
  MCP_CLIENTS,
  type McpClient,
} from './mcp-clients.js'
import { fileStore } from './platform.js'
import { setupWaits } from './setup-waits.js'

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node')

/** The copy of the server the commands keep, already there and unchanged. */
const KEPT: KeptServer = {
  did: 'same',
  version: '1.0.0',
  dir: '/srv',
  node: '/usr/bin/node',
  passedOver: null,
  start: { command: '/srv/find-node', script: '/srv/node/mcp.js' },
}

/** A home folder of its own, so no test touches the real one. */
const tempHome = () => tempFolder('avow-home-')

/**
 * Commands over a temporary home folder, with the clients this machine has, the commands run and
 * the files written kept in memory, and the answers a person at the terminal types.
 */
function world(
  o: {
    installed?: readonly McpClient[]
    answers?: readonly string[] | null
    files?: Record<string, string>
    cwd?: string
    /** Fails the first rename of the source folder as moving to another disk does. */
    otherDisk?: boolean
    setupWaits?: AgentCommandDeps['setupWaits']
  } = {},
) {
  const home = tempHome()
  const printed: string[] = []
  const ran: string[][] = []
  const written: Record<string, string> = {}
  const answers = o.answers === undefined ? [] : o.answers === null ? null : [...o.answers]
  const onPath: Record<string, McpClient> = {
    claude: 'claude-code',
    cursor: 'cursor',
    code: 'vscode',
    codex: 'codex',
  }
  const deps: AgentCommandDeps = {
    home,
    cwd: o.cwd ?? home,
    print: (line) => printed.push(line),
    rename(from, to) {
      if (o.otherDisk && from.endsWith(`${sep}.avow`) && to.includes(`${sep}agents${sep}`)) {
        throw Object.assign(new Error('cross-device link not permitted'), { code: 'EXDEV' })
      }
      renameSync(from, to)
    },
    ask:
      answers === null
        ? null
        : async (q) => {
            printed.push(q)
            return answers.shift() ?? null
          },
    setupWaits: o.setupWaits ?? (async () => null),
    keep: async () => KEPT,
    clients: {
      run(command, args) {
        ran.push([command, ...args])
        return true
      },
      read: (file) => written[file] ?? o.files?.[file] ?? null,
      write(file, text) {
        written[file] = text
      },
      backup: () => {},
      isDir: (path) =>
        (o.installed ?? []).includes('claude-desktop') && path === join(home, '.config', 'Claude'),
      list: () => [],
      real: () => null,
      home,
      platform: 'linux',
      appData: undefined,
      claudeConfigDir: undefined,
      codexHome: undefined,
      onPath: (command) => (o.installed ?? []).includes(onPath[command] as McpClient),
    },
  }
  return { deps, home, printed, ran, written, text: () => printed.join('\n') }
}

const mode = (path: string) => statSync(path).mode & 0o777

describe('init', () => {
  it('makes the agent named agent in the home folder, only its user can open, kept out of git', async () => {
    const w = world({ installed: ['claude-code'] })
    expect(await initCommand([], w.deps)).toBe(0)
    const dir = join(w.home, '.avow', 'agents', 'agent')
    expect(existsSync(dir)).toBe(true)
    if (process.platform !== 'win32') {
      expect(mode(dir)).toBe(0o700)
      expect(mode(join(w.home, '.avow'))).toBe(0o700)
      expect(mode(agentsRoot(w.home))).toBe(0o700)
    }
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toContain('*')
    expect(w.text()).toContain(`Made your agent named agent, kept in ${dir}.`)
    expect(w.printed.at(-1)).toBe(sayNext(false))
  })

  it('ends with one line for someone with a business and someone without, and never starts a second', async () => {
    const w = world({ installed: ['claude-code'] })
    await initCommand([], w.deps)
    const last = w.printed.at(-1) as string
    expect(last).not.toContain('\n')
    expect(last).toMatch(/^Tell your agent what you want to buy, such as "/)
    expect(last).toMatch(
      /If you already have an Avow business, first say "Connect to my Avow business\."$/,
    )
    // Nothing before it says to start by buying.
    expect(w.printed.slice(0, -1).join(' ')).not.toContain('what you want to buy')
    // An agent that is connected already needs no telling.
    writeFileSync(join(w.home, '.avow', 'agents', 'agent', 'agent.json'), '{}')
    await initCommand([], w.deps)
    expect(w.printed.at(-1)).toMatch(/^Your agent is connected to your business\. Tell it what/)
  })

  it('names a setup that waits for the person before it says to buy anything', async () => {
    const fake = avow()
    const from = tempFolder('avow-init-setup-')
    const asked = processOn(from, fake.fetch, 1001)
    await asked.want.call(wanted(192))
    const w = world({
      installed: ['claude-code'],
      setupWaits: (state) => setupWaits(state, { fetch: fake.fetch }),
    })
    await initCommand([], w.deps)
    expect(w.printed.at(-1)).toBe(sayNext(false))
    const folder = fileStore(join(w.home, '.avow', 'agents', 'agent'))
    for (const item of ['setup', 'want'] as const) {
      await folder.write(item, (await asked.store.read(item)) as string)
    }
    const says = async () => {
      await initCommand([], w.deps)
      return w.printed.at(-1) as string
    }
    const waiting = await says()
    expect(waiting).toMatch(/^A setup from this agent already waits for you\. Open https:/)
    expect(waiting).toContain(`#setup-${'ab'.repeat(16)}`)
    expect(waiting).toMatch(/pairing code [A-Z0-9-]+\. It ends at .+\. The link grants nothing/)
    expect(waiting).not.toContain('what you want to buy')

    fake.execute()
    expect(await says()).toMatch(/^You approved this agent's setup, and Avow is finishing it\./)
    fake.move()
    expect(await says()).toMatch(
      /^This agent waits for the business you already have to approve it/,
    )
    // Offline it says so at once, after one try.
    let tries = 0
    w.deps.setupWaits = (state) =>
      setupWaits(state, {
        fetch: async (input, init) => {
          if (String(input).endsWith('/config.json')) return fake.fetch(input, init)
          tries += 1
          throw new TypeError('fetch failed')
        },
      })
    expect(await says()).toContain('may still wait for your approval')
    expect(tries).toBe(1)
    // A setup that ended waits for nobody.
    w.deps.setupWaits = (state) => setupWaits(state, { fetch: fake.fetch })
    fake.lapse()
    expect(await says()).toBe(sayNext(false))
  })

  it.each([
    ['vscode', 'VS Code', 'code'],
    ['codex', 'Codex', 'codex'],
  ] as const)(
    'says %s is not installed when it is not, with the line for once it is',
    async (client, name, command) => {
      const w = world()
      w.deps.clients.run = () => false
      expect(await initCommand([client], w.deps)).toBe(1)
      const last = w.printed.at(-1) as string
      expect(last).toContain(
        `${name} isn't installed here, or its ${command} command isn't on your PATH`,
      )
      expect(last).toContain(`"${command}"`)
      expect(last).not.toContain("didn't take it")
      // One that is installed and refused still says that.
      const refused = world({ installed: [client] })
      refused.deps.clients.run = () => false
      await initCommand([client], refused.deps)
      expect(refused.printed.at(-1)).toContain(`${name} didn't take it. Run this yourself`)
    },
  )

  it('gives Claude Code the agent by name at user scope, never a working folder', async () => {
    const w = world({ installed: ['claude-code'] })
    expect(await initCommand(['--name', 'buyer'], w.deps)).toBe(0)
    expect(w.ran.at(-1)).toEqual([
      'claude',
      'mcp',
      'add',
      '--scope',
      'user',
      'avow-sandbox',
      '--',
      '/srv/find-node',
      '/srv/node/mcp.js',
      '--agent',
      'buyer',
    ])
    expect(w.text()).toContain('Claude Code now uses your agent named buyer')
    expect(w.text()).toContain('agent use <name> claude-code')
  })

  it('picks the agent when it exists, and makes nothing new', async () => {
    const w = world({ installed: ['codex'] })
    await initCommand([], w.deps)
    w.printed.length = 0
    expect(await initCommand(['codex'], w.deps)).toBe(0)
    expect(w.printed[0]).toMatch(/^Using your agent named agent/)
  })

  it("writes Cursor's global file for a named agent", async () => {
    const w = world({ installed: ['cursor'] })
    expect(await initCommand(['cursor'], w.deps)).toBe(0)
    const file = join(w.home, '.cursor', 'mcp.json')
    expect(JSON.parse(w.written[file] as string).mcpServers['avow-sandbox'].args).toEqual([
      '/srv/node/mcp.js',
      '--agent',
      'agent',
    ])
  })

  it('asks which client when several are installed, and sets up the one picked', async () => {
    const w = world({ installed: ['claude-code', 'codex'], answers: ['2'] })
    expect(await initCommand([], w.deps)).toBe(0)
    expect(w.text()).toContain('1. Claude Code (claude-code)')
    expect(w.ran.some((c) => c[0] === 'codex' && c[2] === 'add')).toBe(true)
    expect(w.ran.some((c) => c[0] === 'claude')).toBe(false)
  })

  it('names the clients to choose from where nobody can type, and makes nothing', async () => {
    const w = world({ installed: ['claude-code', 'vscode'], answers: null })
    expect(await initCommand(['--name', 'seller'], w.deps)).toBe(1)
    expect(w.text()).toContain('npx avow-sandbox@latest init --name seller <client>')
    expect(existsSync(join(w.home, '.avow'))).toBe(false)
    expect(w.ran).toEqual([])
  })

  it('carries a name given into the line to run again, agent among them', async () => {
    const w = world({ installed: ['claude-code', 'vscode'], answers: null })
    expect(await initCommand(['--name', 'agent'], w.deps)).toBe(1)
    expect(w.text()).toContain('npx avow-sandbox@latest init --name agent <client>')
  })

  it('says so when no client is installed, and offers config', async () => {
    const w = world()
    expect(await initCommand([], w.deps)).toBe(1)
    expect(w.text()).toContain('or config')
  })

  it('prints the block any other client reads with config', async () => {
    const w = world()
    expect(await initCommand(['config'], w.deps)).toBe(0)
    expect(w.text()).toContain('"--agent",\n        "agent"')
  })

  it('says when it kept or updated the server, before what the client starts now', async () => {
    const w = world({ installed: ['cursor'] })
    w.deps.keep = async () => ({ ...KEPT, did: 'updated', other: '0.9.0' })
    expect(await initCommand([], w.deps)).toBe(0)
    const at = w.printed.findIndex((l) => l.includes("Updated Avow's server from 0.9.0 to 1.0.0"))
    expect(at).toBeGreaterThan(0)
    expect(w.printed[at + 1]).toContain('Cursor now uses your agent named agent')
    expect(w.printed.at(-1)).toBe(sayNext(false))
  })

  it('gives no client a line when the server could not be kept', async () => {
    for (const client of ['codex', 'config']) {
      const w = world()
      w.deps.keep = async () => {
        throw new Error('EROFS')
      }
      expect(await initCommand([client], w.deps)).toBe(1)
      expect(w.ran).toEqual([])
      expect(w.text()).toContain('EROFS')
      expect(w.text()).not.toContain('mcpServers')
    }
  })

  it("keeps the tool sets of the line it takes the place of, for the same agent's alone", async () => {
    const codex = (agent: string) => ({
      '.codex/config.toml': `[mcp_servers.avow-sandbox]\ncommand = "/gone/node"\nargs = ["/gone/_npx/1a/node/mcp.js", "--agent", "${agent}", "--tools", "selling"]\n`,
    })
    const line = async (agent: string, argv: string[]) => {
      const w = world()
      const held = codex(agent)['.codex/config.toml']
      w.deps.clients.read = (f) => (f === join(w.home, '.codex', 'config.toml') ? held : null)
      expect(await initCommand([...argv, 'codex'], w.deps)).toBe(0)
      return { args: w.ran.at(-1)?.slice(-4), text: w.text() }
    }
    const repaired = await line('agent', [])
    expect(repaired.args).toEqual(['--agent', 'agent', '--tools', 'selling'])
    expect(repaired.text).toContain('It still lists the tool sets selling, as before.')
    expect((await line('other', ['--name', 'agent'])).args?.slice(-2)).toEqual(['--agent', 'agent'])
    expect((await line('agent', ['--tools', 'buying'])).args?.at(-1)).toBe('buying')
  })

  it('refuses a name that breaks the rule, an unknown client and an unknown flag', async () => {
    for (const argv of [['--name', '../x'], ['claude'], ['--home', '/x'], ['a', 'b']]) {
      const w = world({ installed: ['claude-code'] })
      expect(await initCommand(argv, w.deps), argv.join(' ')).toBe(1)
      expect(w.ran).toEqual([])
    }
  })
})

describe('init over a client that starts an agent already', () => {
  type Entry = { args: readonly string[]; env?: Record<string, string> }
  const OLD = ['/gone/node_modules/@avow-finance/sdk/dist/node/mcp.js']

  /** A client's own settings file, holding one entry under Avow's name for every folder. */
  function settingsWith(client: McpClient, home: string, { args, env }: Entry): [string, string] {
    const entry = { type: 'stdio', command: 'node', args, env: env ?? {} }
    const json = (key: string) => JSON.stringify({ [key]: { 'avow-sandbox': entry } })
    switch (client) {
      case 'claude-code':
        return [claudeCodeConfig({ home, claudeConfigDir: undefined }), json('mcpServers')]
      case 'claude-desktop':
        return [join(home, '.config', 'Claude', 'claude_desktop_config.json'), json('mcpServers')]
      case 'cursor':
        return [join(home, '.cursor', 'mcp.json'), json('mcpServers')]
      case 'vscode':
        return [join(home, '.config', 'Code', 'User', 'mcp.json'), json('servers')]
      case 'codex': {
        const table = '[mcp_servers.avow-sandbox]'
        const vars =
          env === undefined ? '' : `env = { API_TOKEN = ${JSON.stringify(env.API_TOKEN)} }\n`
        return [
          join(home, '.codex', 'config.toml'),
          `${table}\ncommand = "node"\nargs = ${JSON.stringify(args)}\n${vars}`,
        ]
      }
    }
  }

  /** A machine whose clients keep these files, and whose folders are all there. */
  function over(files: (home: string) => [string, string][], gone: readonly string[] = []) {
    const w = world()
    const held = new Map(files(w.home))
    w.deps.clients.read = (file) => w.written[file] ?? held.get(file) ?? null
    w.deps.clients.isDir = (path) => !gone.includes(path)
    return w
  }
  const starting = (client: McpClient, ...agent: string[]) =>
    over((home) => [settingsWith(client, home, { args: [...OLD, ...agent] })])

  /** The arguments after the server's file that the client was given, or null for none. */
  function given(w: ReturnType<typeof world>, client: McpClient): readonly string[] | null {
    if (client === 'claude-desktop' || client === 'cursor') {
      const [file] = settingsWith(client, w.home, { args: [] })
      const text = w.written[file]
      return text === undefined ? null : JSON.parse(text).mcpServers['avow-sandbox'].args.slice(1)
    }
    const add = w.ran.find((c) => c.includes('add') || c.includes('--add-mcp'))
    if (add === undefined) return null
    return client === 'vscode'
      ? JSON.parse(add[2] as string).args.slice(1)
      : add.slice(add.indexOf('--') + 3)
  }

  it.each(MCP_CLIENTS)('keeps the named agent %s starts, says so and makes no other', async (c) => {
    const w = starting(c, '--agent', 'buyer', '--tools', 'selling')
    await agentCommand(['create', 'buyer'], w.deps)
    expect(await initCommand([c], w.deps)).toBe(0)
    expect(given(w, c)).toEqual(['--agent', 'buyer', '--tools', 'selling'])
    expect(homeAgentNames(w.home)).toEqual(['buyer'])
    expect(w.text()).toContain(`${CLIENT_NAMES[c]} already starts your agent named buyer, kept in`)
    expect(w.text()).toContain(`init --name <name> ${c}`)
    expect(w.text()).not.toMatch(/This replaced|This command removed/)
  })

  it.each(MCP_CLIENTS)('keeps the agent in a folder that %s starts everywhere', async (c) => {
    const w = starting(c, '--dir', '/work/shop')
    expect(await initCommand([c], w.deps)).toBe(0)
    expect(given(w, c)).toEqual(['--dir', '/work/shop'])
    expect(homeAgentNames(w.home)).toEqual([])
    expect(w.text()).toContain(`${CLIENT_NAMES[c]} already starts the agent in /work/shop`)
    expect(w.text()).toContain(`${CLIENT_NAMES[c]} now uses the agent in /work/shop`)
    expect(w.text()).toContain(`agent use <name> ${c} switches`)
  })

  /** Runs an `init` or `agent` line some advice gave, with a name for the one it asks for. */
  const follow = async (w: ReturnType<typeof world>, advice: string, line: RegExp) => {
    const said = line.exec(advice)?.[1]
    if (said === undefined) throw new Error(`No line to follow in: ${advice}`)
    const [command, ...args] = said.replace('<name>', 'buyer').split(' ')
    return command === 'init' ? initCommand(args, w.deps) : agentCommand(args, w.deps)
  }

  it.each(MCP_CLIENTS)(
    "gives advice that works where %s starts a folder's agent, when it's followed as it stands",
    async (c) => {
      // `mcp add` in the home folder, whose agent the client then starts.
      const added = starting(c, '--dir', '/home/dev')
      const note = folderNote(c, '/home/dev', '/home/dev') ?? ''
      expect(await follow(added, note, /Run npx avow-sandbox (init.*?) instead/)).toBe(0)
      expect(given(added, c)).toEqual(['--agent', 'buyer'])
      // The main agent, offered to someone who has none by name.
      const main = starting(c, '--dir', '/work/shop')
      const [offer = ''] = clientNoAgentLines(c, main.home)
      expect(await follow(main, offer, /run npx avow-sandbox (.*)\.$/)).toBe(0)
      expect(given(main, c)).toEqual(['--agent', 'agent'])
      const list = starting(c, '--dir', '/work/shop')
      await agentCommand(['list'], list.deps)
      const none = list.printed.find((l) => l.includes('no named agents')) ?? ''
      expect(await follow(list, none, /npx avow-sandbox(?:@latest)? (.*) makes one/)).toBe(0)
      expect(homeAgentNames(list.home)).toEqual(['buyer'])
    },
  )

  it.each(MCP_CLIENTS)('makes the agent named agent where %s starts none', async (c) => {
    const w = over(() => [])
    expect(await initCommand([c], w.deps)).toBe(0)
    expect(given(w, c)).toEqual(['--agent', 'agent'])
    expect(homeAgentNames(w.home)).toEqual(['agent'])
    expect(w.text()).not.toMatch(/already starts|This replaced|This command removed/)
  })

  it.each(MCP_CLIENTS)('gives %s the agent named, and says how to go back', async (c) => {
    for (const [was, back] of [
      [['--agent', 'buyer'], `agent use buyer ${c}`],
      [['--dir', '/work/shop'], `agent use <name> ${c}`],
    ] as const) {
      const w = starting(c, ...was)
      expect(await initCommand(['--name', 'seller', c], w.deps)).toBe(0)
      expect(given(w, c)).toEqual(['--agent', 'seller'])
      expect(w.text()).not.toContain('already starts')
      if (c === 'claude-code') {
        expect(w.text()).toContain('This command removed the older Avow entry')
        expect(w.text()).toContain(`${OLD[0]} ${was.join(' ')}`)
        continue
      }
      expect(w.text()).toMatch(/This replaced the Avow entry .*which started /)
      expect(w.text()).toContain(was[0] === '--dir' ? was[1] : 'your agent named buyer')
      expect(w.text()).toContain(back)
    }
  })

  it.each(MCP_CLIENTS)(
    'changes no settings of %s that it cannot read, named or not, and says how to add it by hand',
    async (c) => {
      const broken = (home: string): [string, string][] => [
        [settingsWith(c, home, { args: [] })[0], '{ avow-sandbox = sk-secret'],
      ]
      const w = over(broken)
      expect(await initCommand([c], w.deps)).toBe(1)
      expect(w.text()).toContain("so this can't say which agent it starts, and nothing changed.")
      expect(w.text()).toContain(`init --name <name> ${c}`)
      expect(w.ran).toEqual([])
      expect(existsSync(join(w.home, '.avow'))).toBe(false)
      expect(w.text()).not.toContain('sk-secret')
      const named = over(broken)
      expect(await initCommand(['--name', 'seller', c], named.deps)).toBe(1)
      expect(named.ran).toEqual([])
      expect(named.written).toEqual({})
      expect(named.text()).toContain('so they were left as they are and nothing was added')
      expect(named.text()).not.toContain('sk-secret')
      // The entry to add is one the client itself would then start.
      const block = named.text().split('in place of any entry named avow-sandbox:\n\n')[1] ?? ''
      const byHand = block.slice(0, block.indexOf('\n\n') < 0 ? undefined : block.indexOf('\n\n'))
      const [file] = settingsWith(c, named.home, { args: [] })
      named.deps.clients.read = (f) => (f === file ? byHand : null)
      expect(clientAgents(named.deps.clients)[c]).toMatchObject({
        at: 'agent',
        agent: { kind: 'home', name: 'seller' },
      })
    },
  )

  it("keeps the agent VS Code's settings name among comments and trailing commas", async () => {
    const w = over((home) => {
      const [file, text] = settingsWith('vscode', home, { args: [...OLD, '--agent', 'buyer'] })
      const entry = JSON.stringify(JSON.parse(text).servers['avow-sandbox'])
      return [
        [
          file,
          `{\n  // mine, at https://example.com\n  "servers": {\n    /* Avow's */ "avow-sandbox": ${entry},\n    "mine": { "url": "https://example.com/a,]", }, // last\n  },\n}\n`,
        ],
      ]
    })
    expect(await initCommand(['vscode'], w.deps)).toBe(0)
    expect(given(w, 'vscode')).toEqual(['--agent', 'buyer'])
    expect(homeAgentNames(w.home)).toEqual(['buyer'])
  })

  it('takes settings it cannot read for starting none when they never name Avow', async () => {
    const w = over((home) => [
      [settingsWith('vscode', home, { args: [] })[0], '{ "servers": broken }'],
    ])
    expect(await initCommand(['vscode'], w.deps)).toBe(0)
    expect(given(w, 'vscode')).toEqual(['--agent', 'agent'])
  })

  it('changes nothing when the folder of the agent a client starts is gone', async () => {
    const w = over(
      (home) => [settingsWith('codex', home, { args: [...OLD, '--dir', '/work/shop'] })],
      ['/work/shop'],
    )
    expect(await initCommand(['codex'], w.deps)).toBe(1)
    expect(w.text()).toContain("the agent in /work/shop, and that folder isn't there now")
    expect(w.ran).toEqual([])
    expect(homeAgentNames(w.home)).toEqual([])
  })

  it.each(['vscode', 'codex'] as const)(
    "leaves an entry of %s's that is someone's own, or sets variables, as it is",
    async (c) => {
      for (const entry of [
        { args: ['server.js'] },
        { args: [...OLD, '--agent', 'buyer'], env: { API_TOKEN: 'sk-secret' } },
      ]) {
        const w = over((home) => [settingsWith(c, home, entry)])
        expect(await initCommand(['--name', 'seller', c], w.deps)).toBe(1)
        expect(w.ran).toEqual([])
        expect(w.text()).toContain('so it was left as it is and nothing was added')
        expect(w.text()).not.toContain('sk-secret')
      }
    },
  )

  it.each(MCP_CLIENTS)(
    'names the agent of an entry of %s that sets variables, so the run after keeps it',
    async (c) => {
      const env = { API_TOKEN: 'sk-secret' }
      for (const [agent, keeps] of [
        [['--agent', 'buyer'], `npx avow-sandbox@latest init --name buyer ${c}`],
        [['--dir', '/work/shop'], `npx avow-sandbox@latest mcp add ${c}`],
      ] as const) {
        const entry = { args: [...OLD, ...agent], env }
        const plain = over((home) => [settingsWith(c, home, entry)])
        expect(await initCommand([c], plain.deps)).toBe(1)
        expect(plain.text()).toContain(keeps)
        expect(plain.text()).toContain('goes on with the same agent')
        expect(plain.text()).not.toContain('run this command again')
        const named = over((home) => [settingsWith(c, home, entry)])
        expect(await initCommand(['--name', 'seller', c], named.deps)).toBe(1)
        expect(named.text()).toContain('run this command again to use this agent')
        expect(named.text()).toContain(keeps)
        for (const w of [plain, named]) {
          expect(w.ran).toEqual([])
          expect(w.written).toEqual({})
          expect(w.text()).not.toContain('sk-secret')
        }
      }
    },
  )

  it('leaves an entry whose variables are written another way, or kept in a file', async () => {
    const [file, table] = settingsWith('codex', '', { args: [...OLD, '--agent', 'buyer'] })
    const codex = [
      `${table}env.API_TOKEN = "sk-secret"\n`,
      `${table}env_vars = ["API_TOKEN"]\n`,
      `${table}\n[mcp_servers.avow-sandbox.env]\nAPI_TOKEN = "sk-secret"\n`,
    ]
    const withFile = (client: McpClient, home: string): [string, string] => {
      const [at, text] = settingsWith(client, home, { args: [...OLD, '--agent', 'buyer'] })
      return [at, text.replace('"command"', '"envFile":"/work/sk-secret.env","command"')]
    }
    const cases = [
      ...codex.map((text) => ['codex', (home: string) => [join(home, file), text]] as const),
      ...(['vscode', 'cursor'] as const).map(
        (c) => [c, (home: string) => withFile(c, home)] as const,
      ),
    ]
    for (const [client, held] of cases) {
      const w = over((home) => [held(home) as [string, string]])
      expect(await initCommand(['--name', 'seller', client], w.deps), client).toBe(1)
      expect(w.ran).toEqual([])
      expect(w.written).toEqual({})
      expect(w.text()).toContain('sets environment variables')
      expect(w.text()).not.toContain('sk-secret')
    }
  })

  it("stops over an entry that isn't Avow's before it makes an agent nobody named", async () => {
    for (const c of MCP_CLIENTS) {
      const w = over((home) => [settingsWith(c, home, { args: ['server.js'] })])
      expect(await initCommand([c], w.deps), c).toBe(1)
      expect(w.text()).toContain("doesn't start an Avow agent this command knows")
      expect(homeAgentNames(w.home)).toEqual([])
      expect(w.ran).toEqual([])
    }
  })

  it('says when the agent a client starts is made anew, since its folder is gone', async () => {
    const w = starting('codex', '--agent', 'buyer')
    expect(await initCommand(['codex'], w.deps)).toBe(0)
    expect(w.text()).toContain("which this machine doesn't keep, so this makes it anew")
    expect(homeAgentNames(w.home)).toEqual(['buyer'])
  })

  it('says what Codex lost when it takes the old entry out and refuses the new one', async () => {
    const w = starting('codex', '--agent', 'buyer')
    const read = w.deps.clients.read
    let removed = false
    w.deps.clients.read = (file) => (removed ? null : read(file))
    w.deps.clients.run = (_command, args) => {
      if (args.includes('remove')) removed = true
      return args.includes('remove')
    }
    expect(await initCommand(['--name', 'seller', 'codex'], w.deps)).toBe(1)
    expect(w.text()).toContain('This took out the Avow entry Codex kept')
    expect(w.text()).toContain('agent use buyer codex')
  })

  describe("with the entries Claude Code keeps for one folder's agent", () => {
    const entry = (...agent: string[]) => ({
      mcpServers: { 'avow-sandbox': { command: 'node', args: [...OLD, ...agent] } },
    })
    const claude = (projects: Record<string, unknown>, user: object = {}) =>
      over((home) => [
        [
          claudeCodeConfig({ home, claudeConfigDir: undefined }),
          JSON.stringify({ ...user, projects }),
        ],
      ])

    it('keeps the one agent they start, in every folder', async () => {
      const w = claude({ '/work/shop': entry('--dir', '/work/shop') })
      expect(await initCommand(['claude-code'], w.deps)).toBe(0)
      expect(given(w, 'claude-code')).toEqual(['--dir', '/work/shop'])
      expect(homeAgentNames(w.home)).toEqual([])
      expect(w.text()).toContain('in one folder alone, so it keeps that one and now starts it in')
    })

    it('asks for a name when they start different agents', async () => {
      const w = claude({
        '/work/shop': entry('--dir', '/work/shop'),
        '/work/farm': entry('--agent', 'buyer'),
      })
      expect(await initCommand(['claude-code'], w.deps)).toBe(1)
      expect(w.text()).toContain('starts a different agent in each of 2 folders')
      expect(w.ran).toEqual([])
    })

    it("leaves another agent's folder as it is while it repairs the one kept", async () => {
      const w = claude({ '/work/shop': entry('--dir', '/work/shop') }, entry('--agent', 'buyer'))
      expect(await initCommand(['claude-code'], w.deps)).toBe(0)
      expect(given(w, 'claude-code')).toEqual(['--agent', 'buyer'])
      expect(w.ran.some((c) => c.includes('local'))).toBe(false)
      expect(w.text()).toContain('Claude Code still starts another agent in /work/shop')
    })
  })
})

describe('agent create', () => {
  it('makes a named agent and gives no client it, and refuses a name already taken', async () => {
    const w = world({ installed: ['codex'] })
    expect(await agentCommand(['create', 'seller'], w.deps)).toBe(0)
    const dir = join(agentsRoot(w.home), 'seller')
    if (process.platform !== 'win32') expect(mode(dir)).toBe(0o700)
    expect(existsSync(join(dir, '.gitignore'))).toBe(true)
    expect(w.ran).toEqual([])
    expect(await agentCommand(['create', 'seller'], w.deps)).toBe(1)
    expect(await agentCommand(['create', 'Bad'], w.deps)).toBe(1)
  })
})

describe('agent list and agent use', () => {
  it('shows each named agent with the clients that start it, and never reads a key', async () => {
    const w = world({ installed: ['claude-code', 'codex'] })
    await initCommand(['claude-code'], w.deps)
    await initCommand(['--name', 'seller', 'codex'], w.deps)
    // A key-shaped value in the agent's records, which listing never opens.
    const secret = 'ab'.repeat(32)
    writeFileSync(join(agentsRoot(w.home), 'agent', 'agent.json'), JSON.stringify({ k: secret }))
    const settings = {
      [claudeCodeConfig({ home: w.home, claudeConfigDir: undefined })]: JSON.stringify({
        mcpServers: {
          'avow-sandbox': { command: 'node', args: ['/x/node/mcp.js', '--agent', 'agent'] },
        },
      }),
      [join(w.home, '.codex', 'config.toml')]:
        '[mcp_servers.avow-sandbox]\ncommand = "node"\nargs = ["/x/node/mcp.js", "--dir", "/work/old"]\n',
      [join(w.home, '.config', 'Claude', 'claude_desktop_config.json')]: JSON.stringify({
        mcpServers: {
          'avow-sandbox': { command: 'node', args: ['/x/node/mcp.js', '--agent', 'gone'] },
        },
      }),
    }
    w.deps.clients.read = (file) => settings[file] ?? null
    w.printed.length = 0
    expect(await agentCommand(['list'], w.deps)).toBe(0)
    const text = w.text()
    expect(text).toMatch(/ {2}agent {3}Claude Code starts it/)
    expect(text).toMatch(/ {2}seller {2}no client starts it/)
    expect(text).toContain('Codex starts the agent kept in /work/old.')
    expect(text).toContain(
      "Claude Desktop starts an agent named gone, which this machine doesn't keep",
    )
    expect(text).not.toContain(secret)
    expect(homeAgentNames(w.home)).toEqual(['agent', 'seller'])
  })

  it.skipIf(process.platform === 'win32')(
    'never lists or uses a link under .avow/agents as an agent',
    async () => {
      const w = world({ installed: ['codex'] })
      await initCommand(['--name', 'real'], w.deps)
      const elsewhere = tempFolder('avow-elsewhere-')
      symlinkSync(elsewhere, join(agentsRoot(w.home), 'linked'))
      expect(homeAgentNames(w.home)).toEqual(['real'])
      expect(await agentCommand(['use', 'linked', 'codex'], w.deps)).toBe(1)
      expect(existingHomeAgent('linked', w.home)).toHaveProperty('error')
      expect(existingHomeAgent('real', w.home)).toHaveProperty('place')
    },
  )

  it("says a client naming an agent this machine lacks won't start until it is made", async () => {
    const w = world()
    w.deps.clients.read = (file) =>
      file === join(w.home, '.config', 'Claude', 'claude_desktop_config.json')
        ? JSON.stringify({
            mcpServers: {
              'avow-sandbox': { command: 'node', args: ['/x/node/mcp.js', '--agent', 'gone'] },
            },
          })
        : null
    expect(await agentCommand(['list'], w.deps)).toBe(0)
    expect(w.text()).toContain(
      "Claude Desktop starts an agent named gone, which this machine doesn't keep, so its server won't start until that name is made with npx avow-sandbox init --name gone or npx avow-sandbox agent create gone.",
    )
  })

  it('switches a client to a named agent that exists, and refuses one that does not', async () => {
    const w = world({ installed: ['codex'] })
    await initCommand(['--name', 'seller'], w.deps)
    w.ran.length = 0
    expect(await agentCommand(['use', 'seller', 'codex'], w.deps)).toBe(0)
    expect(w.ran.at(-1)?.slice(-2)).toEqual(['--agent', 'seller'])
    expect(await agentCommand(['use', 'nobody', 'codex'], w.deps)).toBe(1)
    expect(w.text()).toContain('init --name nobody')
  })
})

describe('agent adopt', () => {
  /** A project folder with an agent kept in its `.avow`. */
  const project = (files: Record<string, string> = { 'agent.json': '{}' }) => {
    const dir = tempFolder('avow-project-')
    mkdirSync(join(dir, '.avow'), { mode: 0o700 })
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, '.avow', name)), { recursive: true })
      writeFileSync(join(dir, '.avow', name), text, { mode: 0o600 })
    }
    return dir
  }

  it('moves the folder agent under a name, whole, and names each client still starting the folder', async () => {
    const dir = project({ 'agent.json': '{"a":1}', 'workers/abc/worker.json': '{}' })
    const w = world({ cwd: dir })
    const settings = {
      [claudeCodeConfig({ home: w.home, claudeConfigDir: undefined })]: JSON.stringify({
        mcpServers: { 'avow-sandbox': { command: 'node', args: ['/x/node/mcp.js', '--dir', dir] } },
      }),
    }
    w.deps.clients.read = (file) => settings[file] ?? null
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(0)
    const target = join(agentsRoot(w.home), 'buyer')
    expect(readFileSync(join(target, 'agent.json'), 'utf8')).toBe('{"a":1}')
    expect(existsSync(join(target, 'workers', 'abc', 'worker.json'))).toBe(true)
    expect(existsSync(join(dir, '.avow'))).toBe(false)
    if (process.platform !== 'win32') expect(mode(target)).toBe(0o700)
    expect(w.text()).toContain('npx avow-sandbox agent use buyer claude-code')
    expect(w.text()).toContain('npx avow-sandbox --agent buyer <command>')
  })

  it('copies to another disk, sets the folder aside, and names every file the copy still holds', async () => {
    const dir = project({ 'agent.json': '{"a":1}', 'workers/abc/worker.json': '{}' })
    const w = world({ cwd: dir, otherDisk: true })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(0)
    const target = join(agentsRoot(w.home), 'buyer')
    const aside = join(dir, '.avow-moved-to-buyer')
    expect(readFileSync(join(target, 'agent.json'), 'utf8')).toBe('{"a":1}')
    expect(existsSync(join(dir, '.avow'))).toBe(false)
    expect(readFileSync(join(aside, 'agent.json'), 'utf8')).toBe('{"a":1}')
    const text = w.text()
    expect(text).toContain(`renamed to ${aside}`)
    expect(text).toContain("the agent's key among them")
    for (const file of ['agent.json', join('workers', 'abc', 'worker.json')]) {
      expect(w.printed).toContain(`  ${file}`)
    }
  })

  it('refuses a name already taken, and moves nothing', async () => {
    const dir = project()
    const w = world({ cwd: dir, installed: ['codex'] })
    await initCommand(['--name', 'buyer'], w.deps)
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(existsSync(join(dir, '.avow', 'agent.json'))).toBe(true)
    expect(w.text()).toContain('You already have an agent named buyer')
  })

  it("leaves a folder that keeps the business's sealed key", async () => {
    const dir = project({ 'agent.json': '{}', 'business.json': '{}' })
    const w = world({ cwd: dir })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(existsSync(join(dir, '.avow', 'business.json'))).toBe(true)
    expect(existsSync(join(agentsRoot(w.home), 'buyer'))).toBe(false)
  })

  it('leaves a folder a listener or an order is using', async () => {
    const dir = project({ 'agent.json': '{}', 'listen.lock': '{}' })
    const w = world({ cwd: dir })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(existsSync(join(dir, '.avow', 'agent.json'))).toBe(true)
  })

  it("leaves a folder that keeps sell-loop's test buyer, a business with its own root key", async () => {
    const dir = project({ 'agent.json': '{}', 'sell-loop-buyer/test-buyer.json': '{}' })
    const w = world({ cwd: dir })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(w.text()).toContain("keeps sell-loop's test buyer")
    expect(existsSync(join(dir, '.avow', 'sell-loop-buyer', 'test-buyer.json'))).toBe(true)
    expect(existsSync(join(agentsRoot(w.home), 'buyer'))).toBe(false)
  })

  it('leaves a folder whose workers signer may still be served', async () => {
    const dir = project({ 'agent.json': '{}', 'workers/signer.sock': '' })
    const w = world({ cwd: dir })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(w.text()).toContain('signer.sock')
    expect(existsSync(join(dir, '.avow', 'agent.json'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('leaves a .avow that is a link', async () => {
    const real = project()
    const dir = tempFolder('avow-linked-')
    symlinkSync(join(real, '.avow'), join(dir, '.avow'))
    const w = world({ cwd: dir })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
    expect(w.text()).toContain('is a link')
    expect(existsSync(join(real, '.avow', 'agent.json'))).toBe(true)
  })

  it('refuses a folder with no agent', async () => {
    const w = world({ cwd: tempFolder('avow-empty-') })
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(1)
  })

  it("moves an agent kept in the home folder's own .avow, leaving the named agents where they are", async () => {
    const w = world({ installed: ['codex'] })
    await initCommand(['--name', 'seller'], w.deps)
    writeFileSync(join(w.home, '.avow', 'agent.json'), '{"home":1}')
    expect(folderHoldsAgent(w.home, w.home)).toBe(true)
    expect(await agentCommand(['adopt', 'buyer'], w.deps)).toBe(0)
    expect(readFileSync(join(agentsRoot(w.home), 'buyer', 'agent.json'), 'utf8')).toBe('{"home":1}')
    expect(existsSync(join(agentsRoot(w.home), 'seller'))).toBe(true)
    expect(folderHoldsAgent(w.home, w.home)).toBe(false)
  })
})

describe('the command line', () => {
  const CLI = join(DIST, 'cli.js')
  /** Runs the built command with a home folder of its own and the PATH given. */
  const run = (args: string[], o: { home: string; cwd: string; path?: string }) =>
    spawnSync(process.execPath, [CLI, ...args], {
      cwd: o.cwd,
      env: {
        ...process.env,
        HOME: o.home,
        USERPROFILE: o.home,
        PATH: o.path ?? process.env.PATH,
        AVOW_AGENT: '',
        CLAUDE_CONFIG_DIR: '',
      },
      encoding: 'utf8',
    })

  it.skipIf(process.platform === 'win32')(
    'init gives the one installed client the named agent and ends with what to say',
    () => {
      const bin = tempFolder('avow-bin-')
      const log = join(bin, 'calls')
      writeFileSync(join(bin, 'claude'), `#!/bin/sh\necho "$@" >> "${log}"\n`)
      chmodSync(join(bin, 'claude'), 0o755)
      const home = tempHome()
      const done = run(['init'], { home, cwd: home, path: `${bin}:/usr/bin:/bin` })
      expect(done.status, done.stderr).toBe(0)
      expect(readFileSync(log, 'utf8')).toMatch(
        /mcp add --scope user avow-sandbox -- .+ --agent agent\n$/,
      )
      expect(done.stdout.trim().split('\n').at(-1)).toBe(sayNext(false))
      expect(existsSync(join(home, '.avow', 'agents', 'agent', '.gitignore'))).toBe(true)
    },
  )

  it('refuses a bad --agent name and a named agent for the runner', () => {
    const home = tempHome()
    const bad = run(['--agent', 'Bad Name', 'top-up'], { home, cwd: home })
    expect(bad.status).toBe(1)
    expect(bad.stderr).toContain("can't name an agent")
    mkdirSync(join(home, '.avow', 'agents', 'agent'), { recursive: true })
    const runner = run(['--agent', 'agent', 'start'], { home, cwd: home })
    expect(runner.status).toBe(1)
    expect(runner.stderr).toContain('takes no named agent')
  })

  it('refuses a name no agent was made under, and makes nothing', () => {
    const home = tempHome()
    const typo = run(['--agent', 'agnet', 'top-up'], { home, cwd: home })
    expect(typo.status).toBe(1)
    expect(typo.stderr).toContain(
      "There's no agent called agnet. Run npx avow-sandbox init --name agnet or npx avow-sandbox agent create agnet to make it.",
    )
    expect(existsSync(join(home, '.avow'))).toBe(false)
  })

  it('refuses --agent anywhere but before the command', () => {
    const home = tempHome()
    const late = run(['top-up', '--agent', 'agent'], { home, cwd: home })
    expect(late.status).toBe(1)
    expect(late.stderr).toContain('--agent goes before the command')
  })

  it('names the --dir folder in each command line a folder agent prints', () => {
    const home = tempHome()
    const folder = tempFolder('avow-folder-')
    const done = spawnSync(
      process.execPath,
      [CLI, '--dir', folder, 'order', '--supplier', 'biz_x'],
      {
        cwd: home,
        env: { ...process.env, HOME: home, USERPROFILE: home, AVOW_AGENT: '' },
        encoding: 'utf8',
      },
    )
    expect(done.status).toBe(1)
    expect(done.stderr).toContain(`Run npx avow-sandbox --dir ${folder} connect first.`)
  })

  it('acts on the agent in the folder --dir names, whatever AVOW_AGENT says', () => {
    const home = tempHome()
    const folder = tempFolder('avow-folder-')
    const done = spawnSync(process.execPath, [CLI, '--dir', folder, 'sales'], {
      cwd: home,
      env: { ...process.env, HOME: home, USERPROFILE: home, AVOW_AGENT: 'nobody' },
      encoding: 'utf8',
    })
    expect(done.status, done.stderr).toBe(0)
    expect(done.stdout).toContain(`From ${join(folder, '.avow')}.`)
  })

  it('never moves the home folder .avow aside with fresh', () => {
    const home = tempHome()
    mkdirSync(join(home, '.avow', 'agents', 'agent'), { recursive: true })
    writeFileSync(join(home, 'business.ts'), 'export default {}')
    writeFileSync(join(home, 'agent.ts'), '')
    const fresh = run(['fresh'], { home, cwd: home })
    expect(fresh.status).toBe(1)
    expect(fresh.stderr).toContain('holds your named agents')
    expect(existsSync(join(home, '.avow', 'agents', 'agent'))).toBe(true)
  })

  it('serves MCP for a named agent, found in the home folder from any working folder', () => {
    const home = tempHome()
    mkdirSync(join(home, '.avow', 'agents', 'buyer'), { recursive: true })
    const elsewhere = tempFolder('avow-cwd-')
    const served = spawnSync(process.execPath, [join(DIST, 'mcp.js'), '--agent', 'buyer'], {
      cwd: elsewhere,
      env: { ...process.env, HOME: home, USERPROFILE: home, AVOW_AGENT: '' },
      input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`,
      encoding: 'utf8',
    })
    const first = JSON.parse(served.stdout.split('\n')[0] as string)
    expect(first.result.instructions).toContain(
      `the agent named buyer, kept in ${join(home, '.avow', 'agents', 'buyer')}`,
    )
    expect(existsSync(join(elsewhere, '.avow'))).toBe(false)
  })
})
