import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import {
  readSetupStanding,
  type SetupStanding,
  savedSetup,
  setupMoved,
} from '../sandbox/setup-request.js'
import { type SandboxStore, storeItemFile } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import { personOffset } from '../sandbox/want-setup.js'
import {
  type AgentName,
  type AgentPlace,
  agentNameOf,
  agentNameProblem,
  agentsRoot,
  DEFAULT_AGENT,
  folderHoldsAgent,
  HOME_STATE_OWN,
  homeAgent,
  homeAgentNames,
  isAgentFolder,
  isHomeFolder,
  SANDBOX_DIR,
} from './agent-home.js'
import { type ClientAgent, clientAgents, installedClients } from './client-agents.js'
import { BUYING_LOCK, LISTEN_LOCK } from './listen-lock.js'
import {
  addToClient,
  CLIENT_NAMES,
  type ClientDeps,
  isMcpClient,
  listed,
  MCP_CLIENTS,
  type McpClient,
  machine,
  mcpServersJson,
  type ServerLaunch,
  serverLaunch,
  WANT_EXAMPLE,
} from './mcp-clients.js'
import { fromNpxCache } from './npx-cache.js'
import { fileStore, keepOutOfGit, makeAgentFolder, TEST_BUYER_FOLDER } from './platform.js'
import { shellLine } from './shell-words.js'
import { readToolSets, TOOL_SETS_SENTENCE } from './tool-sets.js'
import { workerSocketPath } from './worker-socket.js'

/**
 * `avow-sandbox init`, `agent list`, `agent use` and `agent adopt`: the commands that make a named
 * agent, say which agent each MCP client starts, switch a client to another agent and move a
 * folder's agent under a name. None of them prints or sends an agent's key. They make and move
 * folders, and write the clients' own settings, which name an agent and hold no key. `init` signs one
 * read with it, of where a setup that agent started stands.
 */

/** What the commands use beyond their own logic, which a test replaces. */
export interface AgentCommandDeps {
  clients: ClientDeps
  /** The home folder, where named agents live under `.avow/agents`. */
  home: string
  cwd: string
  print(line: string): void
  /** Renames a file or folder, which fails with EXDEV between disks. */
  rename(from: string, to: string): void
  /** Asks one question at a terminal, or null where nobody can type. */
  ask: ((question: string) => Promise<string | null>) | null
  /** Where the setup an agent's folder started stands with Avow, or null when it started none. */
  setupStanding(store: SandboxStore): Promise<SetupStanding | null>
  /** How a client starts the server for one agent. */
  launch(place: AgentPlace, toolSets: readonly string[] | null): ServerLaunch
}

/** This machine, with the terminal's question when one is open. */
export function machineDeps(ask: AgentCommandDeps['ask']): AgentCommandDeps {
  return {
    clients: machine,
    home: homedir(),
    cwd: process.cwd(),
    print: (line) => console.log(line),
    rename: renameSync,
    ask,
    setupStanding: (store) => readSetupStanding({ store }),
    launch: (place, toolSets) => serverLaunch(place, toolSets),
  }
}

/**
 * What to say to the agent once a client starts it, the last line `init` prints. This machine can't
 * tell whether the person has a business already, so the line covers both, since an agent told only
 * what to buy sets up a new one. A connected agent already acts for its business.
 */
export const sayNext = (connected: boolean): string =>
  connected
    ? `Your agent is connected to your business. Tell it what you want to buy, such as "${WANT_EXAMPLE}"`
    : `Tell your agent what you want to buy, such as "${WANT_EXAMPLE}" If you already have an Avow business, first say "Connect to my Avow business."`

/**
 * What waits for the person before anything else, or null when nothing does: a setup this agent
 * started that they can still approve, that Avow is carrying out, or that the business they already
 * have hasn't approved. When Avow can't be read, it says the folder's setup may still wait.
 */
async function setupWaits(state: string, deps: AgentCommandDeps): Promise<string | null> {
  const store = fileStore(state)
  const saved = await savedSetup(store)
  if (!saved?.requestId) return null
  let standing: SetupStanding | null
  try {
    standing = await deps.setupStanding(store)
  } catch {
    return `This agent started a setup that may still wait for your approval, and Avow couldn't be reached to check. Ask your agent, "What's my Avow status?"`
  }
  if (!standing) return null
  const { request, link, pairingCode } = standing
  if (setupMoved(request)) {
    return `This agent waits for the business you already have to approve it. Open ${link} and check it shows pairing code ${pairingCode}. The link grants nothing by itself.`
  }
  switch (request.status.state) {
    case 'waiting':
      return `A setup from this agent already waits for you. Open ${link} and check it shows pairing code ${pairingCode}. It ends at ${momentWords(request.expiresAt, await personOffset(store))}. The link grants nothing by itself.`
    case 'executing':
      return `You approved this agent's setup, and Avow is finishing it. Ask your agent, "What's my Avow status?"`
    case 'active':
      return `You approved this agent's setup. Ask your agent, "What's my Avow status?"`
    default:
      return null
  }
}

/** A command's flags and words, read with the flags each takes, or why they don't read. */
function readArgs(
  argv: readonly string[],
  flags: readonly string[],
): { flags: Record<string, string>; words: string[] } | { error: string } {
  const read: Record<string, string> = {}
  const words: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string
    if (!a.startsWith('--')) {
      words.push(a)
      continue
    }
    if (!flags.includes(a)) return { error: `${a} isn't an option here.` }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${a} takes a value.` }
    read[a] = value
    i++
  }
  return { flags: read, words }
}

/** The name given, or why it can't name an agent. */
function nameFrom(given: string): { name: AgentName } | { error: string } {
  const name = agentNameOf(given)
  return name === null
    ? { error: `${JSON.stringify(given)} can't name an agent. ${agentNameProblem(given)}` }
    : { name }
}

/** The tool sets `--tools` names, or why they don't read. */
function toolSetsFrom(words: string | undefined): { sets: string[] | null } | { error: string } {
  if (words === undefined) return { sets: null }
  const read = readToolSets(words)
  return read.unknown.length > 0
    ? { error: `There's no tool set named ${read.unknown.join(', ')}. ${TOOL_SETS_SENTENCE}` }
    : { sets: read.sets }
}

const CLIENT_CHOICES = `${MCP_CLIENTS.join(', ')} or config`

/**
 * The client a command sets up: the one named, the only one installed, or the one the person picks
 * at the terminal when several are. Where nobody can type, it says how to name one.
 */
async function pickClient(
  given: string | undefined,
  again: string,
  deps: AgentCommandDeps,
): Promise<{ client: McpClient | 'config' } | { error: string }> {
  if (given !== undefined) {
    return given === 'config' || isMcpClient(given)
      ? { client: given }
      : { error: `There's no client named ${given}. Name one of ${CLIENT_CHOICES}.` }
  }
  const found = installedClients(deps.clients)
  if (found.length === 1) return { client: found[0] as McpClient }
  if (found.length === 0) {
    return {
      error: `This machine has none of the MCP clients this command sets up. Run ${again} <client> with one of ${CLIENT_CHOICES}, where config prints the block any other client reads.`,
    }
  }
  const listed = found.map((c, i) => `  ${i + 1}. ${CLIENT_NAMES[c]} (${c})`)
  if (deps.ask === null) {
    return {
      error: [
        `This machine has ${found.length} MCP clients, so name the one to set up: ${again} <client>.`,
        ...listed,
      ].join('\n'),
    }
  }
  deps.print('Which client should start this agent?')
  for (const line of listed) deps.print(line)
  const answer = ((await deps.ask(`Type a number from 1 to ${found.length}: `)) ?? '').trim()
  const picked = found[Number(answer) - 1] ?? found.find((c) => c === answer)
  return picked
    ? { client: picked }
    : { error: `${answer || 'Nothing'} isn't one of the choices, so nothing was set up.` }
}

/**
 * Gives one client the agent at `place`, where the client keeps servers for every folder, and says
 * how it went. `config` prints the block any other client reads. A server started from npx's cache
 * stops starting once npx clears it, so it then says which line sets it up again.
 */
function register(
  client: McpClient | 'config',
  place: Extract<AgentPlace, { kind: 'home' }>,
  toolSets: readonly string[] | null,
  deps: AgentCommandDeps,
): boolean {
  const launch = deps.launch(place, toolSets)
  const cached = cacheWarning(launch, client, place, toolSets)
  if (client === 'config') {
    deps.print(mcpServersJson(launch).trimEnd())
    if (cached !== null) deps.print(`${cached} and paste the new block.`)
    return true
  }
  const added = addToClient(
    client,
    launch,
    { place, next: 'talk to your agent there' },
    deps.clients,
  )
  deps.print(added.message)
  if (added.ok && cached !== null) deps.print(`${cached}.`)
  return added.ok
}

/**
 * The warning a server that runs from npx's cache carries, up to the line that sets it up again,
 * or null for one installed anywhere else.
 */
function cacheWarning(
  launch: ServerLaunch,
  client: McpClient | 'config',
  place: Extract<AgentPlace, { kind: 'home' }>,
  toolSets: readonly string[] | null,
): string | null {
  if (!launch.args.some(fromNpxCache)) return null
  const again = shellLine([
    'init',
    ...(place.name === DEFAULT_AGENT ? [] : ['--name', place.name]),
    ...(toolSets === null ? [] : ['--tools', toolSets.join(',')]),
    client,
  ])
  return `The server runs from npx's cache, which npx can clear. If it stops starting, run npx avow-sandbox@latest ${again}`
}

/**
 * `avow-sandbox init [--name <name>] [--tools <sets>] [<client>]`. It makes the named agent in the
 * home folder, or picks it when it's there, then gives the client that agent as `mcp add` does,
 * where the client keeps servers for every folder, and ends with what to say to the agent.
 */
export async function initCommand(
  argv: readonly string[],
  deps: AgentCommandDeps,
): Promise<number> {
  const read = readArgs(argv, ['--name', '--tools'])
  if ('error' in read) return fail(deps, read.error)
  if (read.words.length > 1) return fail(deps, `init takes one client, of ${CLIENT_CHOICES}.`)
  const named = nameFrom(read.flags['--name'] ?? DEFAULT_AGENT)
  if ('error' in named) return fail(deps, named.error)
  const tools = toolSetsFrom(read.flags['--tools'])
  if ('error' in tools) return fail(deps, tools.error)
  const again = `npx avow-sandbox@latest init${named.name === DEFAULT_AGENT ? '' : ` --name ${named.name}`}`
  const client = await pickClient(read.words[0], again, deps)
  if ('error' in client) return fail(deps, client.error)
  const place = homeAgent(named.name, deps.home)
  const made = makeAgentFolder(place.state)
  deps.print(
    `${made ? 'Made' : 'Using'} your agent named ${named.name}, kept in ${place.state}. Its key is made there when it first connects, and stays there.`,
  )
  if (!register(client.client, place, tools.sets, deps)) return 1
  const connected = existsSync(join(place.state, storeItemFile('agent')))
  deps.print((connected ? null : await setupWaits(place.state, deps)) ?? sayNext(connected))
  return 0
}

/** `avow-sandbox agent list | create <name> | use <name> <client> | adopt <name>`. */
export async function agentCommand(
  argv: readonly string[],
  deps: AgentCommandDeps,
): Promise<number> {
  const [verb, ...rest] = argv
  if (verb === 'list' && rest.length === 0) return listAgents(deps)
  if (verb === 'create') return createAgent(rest, deps)
  if (verb === 'use') return useAgent(rest, deps)
  if (verb === 'adopt') return adoptAgent(rest, deps)
  return fail(
    deps,
    "agent takes list, create <name> to make a named agent, use <name> <client> to switch a client to one, or adopt <name> to move this folder's agent under a name.",
  )
}

function fail(deps: AgentCommandDeps, line: string): number {
  deps.print(line)
  return 1
}

/** Where a client's entry points that isn't one of the named agents, in a sentence. */
function elsewhere(client: McpClient, held: ClientAgent, names: readonly string[]): string | null {
  const who = CLIENT_NAMES[client]
  switch (held.at) {
    case 'none':
      return null
    case 'unread':
      return `${who}'s settings at ${held.file} didn't read, so this can't say which agent it starts.`
    case 'other':
      return `${who} keeps a server named avow-sandbox that starts no Avow agent this command knows.`
    case 'agent':
      if (held.agent.kind === 'folder') {
        return `${who} starts the agent kept in ${held.agent.folder}.`
      }
      return names.includes(held.agent.name)
        ? null
        : `${who} starts an agent named ${held.agent.name}, which this machine doesn't keep, so its server won't start until that name is made with npx avow-sandbox init --name ${held.agent.name} or npx avow-sandbox agent create ${held.agent.name}.`
  }
}

/** `agent list`: each named agent with the clients that start it, then every other client's agent. */
function listAgents(deps: AgentCommandDeps): number {
  const names = homeAgentNames(deps.home)
  const held = clientAgents(deps.clients)
  const usedBy = (name: string) =>
    MCP_CLIENTS.filter((c) => {
      const h = held[c]
      return h.at === 'agent' && h.agent.kind === 'home' && h.agent.name === name
    }).map((c) => CLIENT_NAMES[c])
  if (names.length === 0) {
    deps.print('You have no named agents yet. npx avow-sandbox@latest init makes one.')
  } else {
    deps.print(`Your agents, kept in ${agentsRoot(deps.home)}:`)
    const width = Math.max(...names.map((n) => n.length))
    for (const name of names) {
      const by = usedBy(name)
      deps.print(
        `  ${name.padEnd(width)}  ${by.length === 0 ? 'no client starts it' : `${listed(by)} ${by.length === 1 ? 'starts' : 'start'} it`}`,
      )
    }
  }
  for (const client of MCP_CLIENTS) {
    const line = elsewhere(client, held[client], names)
    if (line !== null) deps.print(line)
  }
  deps.print(
    "Cursor reads a project's own .cursor/mcp.json ahead of these, and Claude Code a folder's own entry, so a project set up with mcp add keeps the agent it names there.",
  )
  if (folderHoldsAgent(deps.cwd, deps.home)) {
    deps.print(
      `This folder keeps an agent of its own in ${join(resolve(deps.cwd), SANDBOX_DIR)}, which commands run here act on unless they name another with --agent.`,
    )
  }
  deps.print('Switch a client to another agent with npx avow-sandbox agent use <name> <client>.')
  return 0
}

/** `agent use <name> <client>`: gives a client a named agent that already exists. */
async function useAgent(argv: readonly string[], deps: AgentCommandDeps): Promise<number> {
  const read = readArgs(argv, ['--tools'])
  if ('error' in read) return fail(deps, read.error)
  const [given, clientName, ...more] = read.words
  if (given === undefined || more.length > 0) {
    return fail(deps, `agent use takes a name and a client, such as agent use buyer claude-code.`)
  }
  const named = nameFrom(given)
  if ('error' in named) return fail(deps, named.error)
  const place = homeAgent(named.name, deps.home)
  if (!isAgentFolder(place.state)) {
    return fail(
      deps,
      `There's no agent named ${named.name}. Run npx avow-sandbox@latest init --name ${named.name} to make it.`,
    )
  }
  const tools = toolSetsFrom(read.flags['--tools'])
  if ('error' in tools) return fail(deps, tools.error)
  const client = await pickClient(clientName, `npx avow-sandbox agent use ${named.name}`, deps)
  if ('error' in client) return fail(deps, client.error)
  return register(client.client, place, tools.sets, deps) ? 0 : 1
}

/**
 * `agent create <name>`: makes a named agent's folder in the home folder, and gives no client it.
 * Its key is made there when it first connects or sets up.
 */
function createAgent(argv: readonly string[], deps: AgentCommandDeps): number {
  if (argv.length !== 1)
    return fail(deps, 'agent create takes one name, such as agent create buyer.')
  const named = nameFrom(argv[0] as string)
  if ('error' in named) return fail(deps, named.error)
  const place = homeAgent(named.name, deps.home)
  if (existsSync(place.state)) {
    return fail(deps, `You already have an agent named ${named.name}, in ${place.state}.`)
  }
  makeAgentFolder(place.state)
  deps.print(
    `Made your agent named ${named.name}, kept in ${place.state}. Name it in a command with npx avow-sandbox --agent ${named.name} <command>, and give a client it with npx avow-sandbox agent use ${named.name} <client>.`,
  )
  return 0
}

/** Files in an agent's records that say a process is using them now. */
const IN_USE = [LISTEN_LOCK, BUYING_LOCK]

/** Every file under a folder, as paths from it, sorted. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => relative(dir, join(e.parentPath, e.name)))
    .sort()
}
/**
 * `agent adopt <name>`: moves the working folder's `.avow` to a named agent in the home folder,
 * whole, so the same key and records answer to the name from any folder. It deletes nothing,
 * refuses a name already taken, and leaves a folder that also keeps a business's sealed key, which
 * the runner there reads.
 */
function adoptAgent(argv: readonly string[], deps: AgentCommandDeps): number {
  if (argv.length !== 1) return fail(deps, 'agent adopt takes one name, such as agent adopt buyer.')
  const named = nameFrom(argv[0] as string)
  if ('error' in named) return fail(deps, named.error)
  const source = join(resolve(deps.cwd), SANDBOX_DIR)
  const inHome = isHomeFolder(deps.cwd, deps.home)
  // A link would move the link and leave the records where it points, or the reverse, so the
  // person moves the real folder.
  if (existsSync(source) && lstatSync(source).isSymbolicLink()) {
    return fail(
      deps,
      `${source} is a link to another folder, so nothing moved. Run this in the folder it points to.`,
    )
  }
  if (!folderHoldsAgent(deps.cwd, deps.home)) {
    return fail(deps, `There's no agent kept in ${source}, so there's nothing to adopt.`)
  }
  const target = homeAgent(named.name, deps.home)
  if (existsSync(target.state)) {
    return fail(
      deps,
      `You already have an agent named ${named.name}, in ${target.state}, so nothing moved. Adopt this one under another name.`,
    )
  }
  if (existsSync(join(source, 'business.json'))) {
    return fail(
      deps,
      `${source} also keeps your business's sealed key, which avow-sandbox start reads in this folder, so it stays here and nothing moved.`,
    )
  }
  // sell-loop's test buyer is a business of its own, whose root key is kept there unsealed, and
  // that key goes nowhere a named agent's records go.
  if (existsSync(join(source, TEST_BUYER_FOLDER))) {
    return fail(
      deps,
      `${join(source, TEST_BUYER_FOLDER)} keeps sell-loop's test buyer, a business of its own with its root key, so it stays here and nothing moved. Once you no longer need that test buyer, move that folder out of ${source} yourself and adopt again.`,
    )
  }
  const busy = IN_USE.filter((f) => existsSync(join(source, f)))
  if (busy.length > 0) {
    return fail(
      deps,
      `${listed(busy.map((f) => join(source, f)))} says a listener or an order may be running on this agent, so nothing moved. Stop it first, and once you're sure none runs, remove the file and adopt again.`,
    )
  }
  // The workers' signer keeps its socket while a server running this agent serves it.
  const socket = workerSocketPath(source)
  if (existsSync(socket)) {
    return fail(
      deps,
      `${socket} says an MCP server may be running this agent and serving its workers, so nothing moved. Close every client running it, and once you're sure none runs, remove the file and adopt again.`,
    )
  }
  mkdirSync(agentsRoot(deps.home), { recursive: true, mode: 0o700 })
  let copiedFrom: string | null = null
  if (inHome) {
    // The home folder's `.avow` also holds the named agents, so its other entries move one by one.
    mkdirSync(target.state, { mode: 0o700 })
    for (const entry of readdirSync(source)) {
      if (HOME_STATE_OWN.has(entry)) continue
      deps.rename(join(source, entry), join(target.state, entry))
    }
  } else {
    try {
      deps.rename(source, target.state)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      // Another disk can't take a rename, so the records are copied, and the folder's `.avow` is
      // renamed aside rather than deleted, so no command run here finds it.
      cpSync(source, target.state, {
        recursive: true,
        filter: (from) => !lstatSync(from).isSocket(),
      })
      copiedFrom = `${source}-moved-to-${named.name}`
      deps.rename(source, copiedFrom)
    }
  }
  chmodSync(target.state, 0o700)
  keepOutOfGit(target.state)
  deps.print(
    `Moved the agent kept in ${source} to your agent named ${named.name}, kept in ${target.state}. Commands run in ${resolve(deps.cwd)} no longer find it there, so name it, as in npx avow-sandbox --agent ${named.name} <command>.`,
  )
  if (copiedFrom !== null) {
    deps.print(
      `It's on another disk, so its records were copied and the folder's own were renamed to ${copiedFrom}, which still holds a copy of every one of them, the agent's key among them. Remove that folder yourself once the agent works under its name. It holds these files:`,
    )
    for (const file of filesUnder(copiedFrom)) deps.print(`  ${file}`)
  }
  const held = clientAgents(deps.clients)
  const stale = MCP_CLIENTS.filter((c) => {
    const h = held[c]
    return (
      h.at === 'agent' && h.agent.kind === 'folder' && resolve(h.agent.folder) === resolve(deps.cwd)
    )
  })
  for (const client of stale) {
    deps.print(
      `${CLIENT_NAMES[client]} still starts the agent in ${resolve(deps.cwd)}, where none is kept now, and would make a fresh one there. Run npx avow-sandbox agent use ${named.name} ${client} to switch it.`,
    )
  }
  deps.print(
    'Close and restart every client that was running this agent, since one still open writes to the old folder.',
  )
  return 0
}
