import { spawnSync } from 'node:child_process'
import {
  accessSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { type AgentName, type AgentPlace, agentNameOf, agentWords, isFolder } from './agent-home.js'
import { inFolder, shellLine, windowsLine } from './shell-words.js'

/** The MCP clients `avow-sandbox mcp add` sets up itself. Any other takes `mcp config`. */
export const MCP_CLIENTS = ['claude-code', 'claude-desktop', 'cursor', 'vscode', 'codex'] as const
export type McpClient = (typeof MCP_CLIENTS)[number]

/** Each client as a person reads its name, in every sentence that names one. */
export const CLIENT_NAMES: Record<McpClient, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  vscode: 'VS Code',
  codex: 'Codex',
}

export const isMcpClient = (name: string | undefined): name is McpClient =>
  (MCP_CLIENTS as readonly string[]).includes(name ?? '')

/** How a client starts the server: one stdio command against one agent. */
export interface ServerLaunch {
  name: string
  command: string
  args: readonly string[]
}

/** What adding the server needs from the machine, which a test replaces. */
export interface ClientDeps {
  /**
   * Runs a client's own command and says whether it succeeded. Its output reaches the terminal
   * unless `quiet`, for a step whose failure is expected and says nothing the person needs. `cwd`
   * runs it in another folder, for a client whose command acts on the folder it runs in.
   */
  run(command: string, args: readonly string[], opts?: { quiet?: boolean; cwd?: string }): boolean
  read(file: string): string | null
  write(file: string, text: string): void
  backup(file: string): void
  isDir(path: string): boolean
  /** The names in a folder, or none where it isn't there or can't be read. */
  list(folder: string): string[]
  /** Where a path leads once every link in it is followed, or null where nothing's there. */
  real(path: string): string | null
  home: string
  platform: NodeJS.Platform
  appData: string | undefined
  /** Where Claude Code keeps its settings when the person moved them, from `CLAUDE_CONFIG_DIR`. */
  claudeConfigDir: string | undefined
  /** Where Codex keeps its settings when the person moved them, from `CODEX_HOME`. */
  codexHome: string | undefined
  /** Whether a command of this name is on the `PATH`, which says a client is installed. */
  onPath(command: string): boolean
}

/** Whether a command is on the `PATH`, with Windows' own endings for a runnable file. */
function onPath(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const endings = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : ['']
  for (const folder of (env.PATH ?? '').split(delimiter)) {
    if (folder === '') continue
    for (const ending of endings) {
      try {
        accessSync(join(folder, command + ending), constants.X_OK)
        return true
      } catch {
        // Not here, so the next folder.
      }
    }
  }
  return false
}

/**
 * How a client's own command is started. It's often a .cmd file on Windows, which only the shell
 * runs there, and Node hands that shell the words with no quotes, so a path with a space would
 * come apart.
 */
export function clientStart(
  platform: NodeJS.Platform,
  command: string,
  args: readonly string[],
): { command: string; args: string[]; shell: boolean } {
  return platform === 'win32'
    ? { command: windowsLine([command, ...args]), args: [], shell: true }
    : { command, args: [...args], shell: false }
}

export const machine: ClientDeps = {
  run(command, args, { quiet = false, cwd }: { quiet?: boolean; cwd?: string } = {}) {
    const start = clientStart(process.platform, command, args)
    const result = spawnSync(start.command, start.args, {
      stdio: quiet ? 'ignore' : 'inherit',
      shell: start.shell,
      cwd,
    })
    return !result.error && result.status === 0
  },
  read: (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null),
  write(file, text) {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  },
  backup: (file) => copyFileSync(file, `${file}.bak`),
  isDir: isFolder,
  list(folder) {
    try {
      return readdirSync(folder)
    } catch {
      return []
    }
  },
  real(path) {
    try {
      return realpathSync(path)
    } catch {
      return null
    }
  },
  home: homedir(),
  platform: process.platform,
  appData: process.env.APPDATA,
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
  codexHome: process.env.CODEX_HOME,
  onPath: (command) => onPath(command),
}

/** The command and the server's file every line starts with, as `keepServer` gives them. */
export interface ServerStart {
  /** The script that finds Node, or Node itself on Windows. */
  command: string
  script: string
}

/** The server's name in every client. */
export const SERVER_NAME = 'avow-sandbox'

/**
 * How a client starts the server for one agent: `--agent <name>` for a named agent, which it finds
 * in the home folder from wherever the client starts it, and `--dir <folder>` for a folder agent.
 */
export function serverLaunch(
  place: AgentPlace,
  toolSets: readonly string[] | null,
  start: ServerStart,
): ServerLaunch {
  const agent = place.kind === 'home' ? ['--agent', place.name] : ['--dir', place.folder]
  return {
    name: SERVER_NAME,
    command: start.command,
    args: [start.script, ...agent, ...(toolSets ? ['--tools', toolSets.join(',')] : [])],
  }
}

/** The file where Claude Code keeps its user-scope servers and each folder's local-scope ones. */
export function claudeCodeConfig(deps: Pick<ClientDeps, 'home' | 'claudeConfigDir'>) {
  return join(deps.claudeConfigDir ?? deps.home, '.claude.json')
}

/** A stdio server as Claude Code keeps it in its settings file. */
export interface ClaudeCodeServer {
  command: string
  args: string[]
  env: Record<string, string>
}

/** One entry, read as a stdio server where it is one, and left as `other` where it isn't. */
export type ClaudeCodeEntry = { kind: 'stdio'; server: ClaudeCodeServer } | { kind: 'other' }

/** What Claude Code's settings file holds under one server name. */
export interface ClaudeCodeEntries {
  /** The user-scope entry, or null for none. */
  user: ClaudeCodeEntry | null
  /** Each folder's local-scope entry, sorted by folder. */
  local: { folder: string; entry: ClaudeCodeEntry }[]
}

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === 'string')

function entryOf(value: unknown): ClaudeCodeEntry {
  if (typeof value !== 'object' || value === null) return { kind: 'other' }
  const e = value as Record<'type' | 'command' | 'args' | 'env' | 'envFile', unknown>
  if (e.type !== undefined && e.type !== 'stdio') return { kind: 'other' }
  if (typeof e.command !== 'string') return { kind: 'other' }
  const args = e.args ?? []
  const env = e.env ?? {}
  if (!isStrings(args) || typeof env !== 'object' || env === null) return { kind: 'other' }
  if (!Object.values(env).every((v) => typeof v === 'string')) return { kind: 'other' }
  // A file of variables counts as setting some, whatever is in it.
  const file: Record<string, string> = e.envFile === undefined ? {} : { envFile: '' }
  const set = { ...(env as Record<string, string>), ...file }
  return { kind: 'stdio', server: { command: e.command, args, env: set } }
}

/**
 * The entries Claude Code holds under `name`, read from its settings file: the user-scope one and
 * every folder's local-scope one. Claude Code reads a folder's local entry ahead of the user-scope
 * one. A file that isn't JSON names none.
 */
export function claudeCodeEntries(text: string, name: string): ClaudeCodeEntries {
  let config: unknown
  try {
    config = JSON.parse(text)
  } catch {
    return { user: null, local: [] }
  }
  const named = (holder: unknown): { value: unknown } | null => {
    const servers = (holder as { mcpServers?: unknown } | null)?.mcpServers
    return typeof servers === 'object' && servers !== null && Object.hasOwn(servers, name)
      ? { value: (servers as Record<string, unknown>)[name] }
      : null
  }
  const top = named(config)
  const projects = (config as { projects?: unknown } | null)?.projects
  const local =
    typeof projects === 'object' && projects !== null
      ? Object.entries(projects as Record<string, unknown>).flatMap(([folder, project]) => {
          const held = named(project)
          return held ? [{ folder, entry: entryOf(held.value) }] : []
        })
      : []
  return {
    user: top ? entryOf(top.value) : null,
    local: local.sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0)),
  }
}

/**
 * Whether an entry starts Avow's MCP server against one agent, in either shape it's added in: a
 * command running a `node/mcp.js`, the kept copy's or the package's own, with `--dir <folder>` or `--agent <name>` right after it, as
 * `mcp add` and `init` write it, or `avow-sandbox mcp` with either, as the registry's listing runs
 * it. Anything else under the same name is someone's own, and `mcp add` leaves it alone.
 */
export function isAvowServer(
  entry: ClaudeCodeEntry,
): entry is Extract<ClaudeCodeEntry, { kind: 'stdio' }> {
  if (entry.kind !== 'stdio') return false
  return serverAgentOf(entry.server.args) !== null
}

/**
 * The agent an Avow server's arguments name. A name is held to the rule for names as it's read, so
 * an entry naming one that breaks it starts no agent this command knows.
 */
export type ServerAgent = { kind: 'folder'; folder: string } | { kind: 'home'; name: AgentName }

/** The agent the arguments of an Avow server entry name, in either shape `isAvowServer` reads. */
export function serverAgentOf(args: readonly string[]): ServerAgent | null {
  const flag = args.findIndex((a) => a === '--dir' || a === '--agent')
  const value = args[flag + 1]
  if (flag < 0 || !value) return null
  const ownScript = flag === 1 && /[\\/]node[\\/]mcp\.js$/.test(args[0] ?? '')
  const listing = args.some(
    (a, i) => i + 1 < flag && /^avow-sandbox(@\S+)?$/.test(a) && args[i + 1] === 'mcp',
  )
  if (!ownScript && !listing) return null
  if (args[flag] === '--dir') return { kind: 'folder', folder: value }
  const name = agentNameOf(value)
  return name === null ? null : { kind: 'home', name }
}

/**
 * The line that puts an entry back as Claude Code held it, in its folder or for every folder. It
 * takes only the command and its arguments, since `mcp add` removes no entry that sets environment
 * variables, which can hold a secret no line should print. The user-scope line removes the entry
 * `mcp add` put there first, since Claude Code refuses to add over one.
 */
export function restoreLine(
  name: string,
  server: Pick<ClaudeCodeServer, 'command' | 'args'>,
  folder: string | null,
): string {
  const add = (scope: string) =>
    shellLine([
      'claude',
      'mcp',
      'add',
      '--scope',
      scope,
      name,
      '--',
      server.command,
      ...server.args,
    ])
  return folder === null
    ? `${shellLine(['claude', 'mcp', 'remove', '--scope', 'user', name])} && ${add('user')}`
    : inFolder(folder, add('local'))
}

/** The names of the environment variables an entry sets, which `mcp add` never sets itself. */
const envNames = (entry: ClaudeCodeEntry): string[] =>
  entry.kind === 'stdio' ? Object.keys(entry.server.env).sort() : []

/**
 * What a client that keeps one server for every folder says once it holds an agent: which agent it
 * now starts wherever it runs, and how to switch it to another.
 */
export function everywhereLine(
  client: McpClient,
  { place, keeping = false }: { place: AgentPlace; keeping?: boolean },
  folders = true,
): string {
  const name = CLIENT_NAMES[client]
  const where = folders ? ', whichever folder you start it in' : ''
  const switching =
    place.kind === 'home' || keeping
      ? `npx avow-sandbox agent use <name> ${client} switches ${name} to another agent`
      : `Running this command in another agent's folder switches ${name} to that agent`
  return `${name} now uses ${agentWords(place)}${where}. ${switching}, and a session already open keeps the agent it started with until you restart ${name}.`
}

/**
 * Claude Code starts a server a folder's own `.mcp.json` names, once the person approved it there,
 * ahead of the user-scope one, and this command never writes or removes one.
 */
export const PROJECT_FILE_NOTE =
  'A folder whose own .mcp.json names an avow-sandbox server you approved there starts that server in place of this agent, and this command leaves .mcp.json files alone.'

/** Where Claude Desktop keeps its MCP servers on this platform. */
export function claudeDesktopConfig(deps: Pick<ClientDeps, 'home' | 'platform' | 'appData'>) {
  if (deps.platform === 'darwin') {
    return join(deps.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  }
  if (deps.platform === 'win32') {
    return join(
      deps.appData ?? join(deps.home, 'AppData', 'Roaming'),
      'Claude',
      'claude_desktop_config.json',
    )
  }
  return join(deps.home, '.config', 'Claude', 'claude_desktop_config.json')
}

/**
 * The `mcpServers` block most MCP clients read, Cursor, Claude Desktop and Windsurf among them,
 * for a client `mcp add` doesn't set up itself.
 */
export function mcpServersJson(launch: ServerLaunch): string {
  const entry = { command: launch.command, args: [...launch.args] }
  return `${JSON.stringify({ mcpServers: { [launch.name]: entry } }, null, 2)}\n`
}

/** Whether a value is a plain JSON object, never null or a list. */
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Adds the server to a JSON file of `mcpServers`, keeping every other server there and a copy of
 * the file as it was. A file that isn't a JSON object, or whose `mcpServers` isn't one, is left
 * alone, and the answer says so. So is an entry under the server's name that starts no Avow agent
 * or sets environment variables, as Claude Code's is, since replacing it would lose what it holds.
 * An entry that started another Avow agent is replaced, and `note` says which agent that was, where
 * the file as it was is kept, and how to go on using that agent.
 */
function addToFile(
  file: string,
  launch: ServerLaunch,
  client: McpClient,
  deps: ClientDeps,
): { problem: string } | { note: string } {
  const before = deps.read(file)
  const yourself = `Add this to it yourself:\n\n${mcpServersJson(launch)}`
  let config: unknown = {}
  if (before !== null) {
    try {
      config = JSON.parse(before)
    } catch {
      return { problem: `${file} isn't JSON, so it was left as it is. ${yourself}` }
    }
    if (!isPlainObject(config)) {
      return {
        problem: `${file} doesn't hold a JSON object, so it was left as it is. ${yourself}`,
      }
    }
  }
  const held = config as Record<string, unknown>
  const servers = Object.hasOwn(held, 'mcpServers') ? held.mcpServers : {}
  if (!isPlainObject(servers)) {
    return {
      problem: `mcpServers in ${file} isn't a JSON object, so the file was left as it is. ${yourself}`,
    }
  }
  let note = ''
  if (Object.hasOwn(servers, launch.name)) {
    const entry = entryOf(servers[launch.name])
    const was = entry.kind === 'stdio' ? serverAgentOf(entry.server.args) : null
    if (!isAvowServer(entry) || envNames(entry).length > 0) {
      const why = !isAvowServer(entry)
        ? "that doesn't start an Avow agent"
        : `that sets environment variables (${envNames(entry).join(', ')}), which this command never sets`
      return {
        problem: `${file} already holds a server named ${launch.name} ${why}, so it was left as it is and nothing was added. ${ownEntryWords(was, launch, client)}`,
      }
    }
    note = replacedNote(file, client, was, serverAgentOf(launch.args))
  }
  if (before !== null) deps.backup(file)
  const next = {
    ...held,
    mcpServers: { ...servers, [launch.name]: { command: launch.command, args: [...launch.args] } },
  }
  deps.write(file, `${JSON.stringify(next, null, 2)}\n`)
  return { note }
}

/**
 * What an add says about the entry it replaced in a JSON file, or nothing where that entry already
 * started this agent. The agent it started keeps its key, so the line that goes on using it comes
 * with it: `agent adopt` for one kept in a folder, and `agent use` for one kept under a name.
 */
function replacedNote(
  file: string,
  client: McpClient,
  was: ServerAgent | null,
  now: ServerAgent | null,
): string {
  if (was === null || JSON.stringify(was) === JSON.stringify(now)) return ''
  const { which, goOn } = replacedAgentWords(was, client)
  return ` This replaced the Avow entry there, which started ${which}, and the file as it was is kept in ${file}.bak. That agent keeps its key where it was, which this command leaves alone. ${goOn}`
}

/** An agent a client no longer starts, in words, and how to have the client start it again. */
export function replacedAgentWords(
  was: ServerAgent,
  client: McpClient,
): { which: string; goOn: string } {
  return was.kind === 'folder'
    ? {
        which: `the agent in ${was.folder}`,
        goOn: `To use that agent by name here instead, run ${inFolder(was.folder, 'npx avow-sandbox agent adopt <name>')}, then npx avow-sandbox agent use <name> ${client}.`,
      }
    : {
        which: `your agent named ${was.name}`,
        goOn: `To switch back to it, run npx avow-sandbox agent use ${was.name} ${client}.`,
      }
}

/**
 * What to do about an entry left as it is, since it's someone's own or sets variables. Where it
 * starts an Avow agent, the line that goes on with that one names it, since a plain `init` run once
 * the entry is gone would find a client with no agent and make a new one.
 */
export function ownEntryWords(
  was: ServerAgent | null,
  launch: ServerLaunch,
  client: McpClient,
): string {
  const again = 'Remove that entry yourself and run this command again to use this agent.'
  if (was === null) return again
  const keep =
    was.kind === 'folder'
      ? inFolder(was.folder, `npx avow-sandbox@latest mcp add ${client}`)
      : `npx avow-sandbox@latest init --name ${was.name} ${client}`
  return JSON.stringify(was) === JSON.stringify(serverAgentOf(launch.args))
    ? `Remove that entry yourself, then run ${keep}, which goes on with the same agent and sets no variables.`
    : `${again} To go on with the agent that entry starts, run ${keep} instead once it's removed.`
}

/** The sentence Start here has a newcomer say to their agent, word for word. */
export const WANT_EXAMPLE = 'I want 8 H100s for 24 hours by Friday, no more than $400.'

/**
 * What to tell the agent once `client` has the server, the want sentence either way. An agent that
 * is connected already books within its limits, and the answer says how to make a new one with
 * `init`. One that isn't starts as Start here does, since `want` sets up a business with one link,
 * and connecting is for a developer whose business already exists.
 */
export function nextAfterAdd(hasAgent: boolean, client: McpClient): string {
  return hasAgent
    ? `tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It's connected already, so it books within the limits you approved. To start afresh with a new agent, run npx avow-sandbox init --name <name> ${client} instead`
    : `tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead`
}

/**
 * What `mcp add` says when it runs in the home folder, where the agent's key would sit in `.avow`
 * beside everything else the person keeps there, or null anywhere else. The client starts this
 * folder's agent by then, and a plain `init` would keep it, so the line gives a name.
 */
export function folderNote(client: McpClient, dir: string, home: string): string | null {
  return resolve(dir) === resolve(home)
    ? `This is your home folder, so this agent's key goes in .avow here and the agent works here. Run npx avow-sandbox init --name <name> ${client} instead, which keeps a named agent apart in .avow/agents, or make a new empty folder for the agent and run this command there.`
    : null
}

/**
 * What `mcp add` prints once it has tried, the client's answer and then the note on the folder,
 * which only an add that worked carries, since a failed one has set nothing up there.
 */
export function addedLines(added: Added, client: McpClient, dir: string, home: string): string[] {
  const note = added.ok ? folderNote(client, dir, home) : null
  return note ? [added.message, note] : [added.message]
}

/** What adding the server told the person, and whether it worked. */
export interface Added {
  ok: boolean
  message: string
}

/** Where Cursor keeps the servers it starts in every project. */
export const cursorGlobalConfig = (deps: Pick<ClientDeps, 'home'>) =>
  join(deps.home, '.cursor', 'mcp.json')

/** Where Cursor keeps the servers it starts in one project. */
export const cursorProjectConfig = (folder: string) => join(folder, '.cursor', 'mcp.json')

/**
 * Adds the server to one MCP client, against the agent that `launch` names, which `r.place` says
 * where to find. A client with a command of its own for this gets that command, and a client whose
 * command fails gets the exact line to run. `next` is what to ask the agent once the client has the
 * server. A named agent goes where the client keeps servers for every folder, Cursor's own global
 * file among them, and a folder agent goes where `mcp add` always put it. `keeping` is for an agent
 * nobody named, which the client starts already: it stays where the client keeps servers for every
 * folder, and an entry Claude Code keeps for one folder's other agent stays too.
 */
export function addToClient(
  client: McpClient,
  launch: ServerLaunch,
  r: { place: AgentPlace; next: string; keeping?: boolean },
  deps: ClientDeps = machine,
): Added {
  const fallback = (line: readonly string[]) => {
    const yourself = `\n\n  ${line.map((a) => JSON.stringify(a)).join(' ')}\n`
    const command = line[0] as string
    return deps.onPath(command)
      ? `${CLIENT_NAMES[client]} didn't take it. Run this yourself:${yourself}`
      : `Nothing was added, since ${CLIENT_NAMES[client]} isn't installed here, or its ${command} command isn't on your PATH.${client === 'vscode' ? " In VS Code, Shell Command: Install 'code' command in PATH puts it there." : ''} Once it is, run this:${yourself}`
  }
  switch (client) {
    case 'claude-code':
      return addToClaudeCode(launch, r, deps, fallback)
    case 'codex': {
      // Codex keeps one list of servers for every folder, so this replaces the entry any agent's
      // folder added before.
      deps.run('codex', ['mcp', 'remove', launch.name], { quiet: true })
      const line = ['codex', 'mcp', 'add', launch.name, '--', launch.command, ...launch.args]
      return deps.run(line[0] as string, line.slice(1))
        ? {
            ok: true,
            message: `Added. ${everywhereLine('codex', r)} Start Codex in any folder, then ${r.next}.`,
          }
        : { ok: false, message: fallback(line) }
    }
    case 'vscode': {
      const spec = JSON.stringify({
        name: launch.name,
        type: 'stdio',
        command: launch.command,
        args: [...launch.args],
      })
      const line = ['code', '--add-mcp', spec]
      return deps.run(line[0] as string, line.slice(1))
        ? {
            ok: true,
            message: `Added to VS Code. ${everywhereLine('vscode', r, false)} Open Copilot Chat in agent mode and ${r.next}.`,
          }
        : { ok: false, message: fallback(line) }
    }
    case 'cursor': {
      if (r.place.kind === 'home' || r.keeping) {
        const file = cursorGlobalConfig(deps)
        const added = addToFile(file, launch, client, deps)
        return 'problem' in added
          ? { ok: false, message: added.problem }
          : {
              ok: true,
              message: `Added to ${file}.${added.note} ${everywhereLine('cursor', r)} A project whose own .cursor/mcp.json names an avow-sandbox server starts that one there instead. Restart Cursor and ${r.next}.`,
            }
      }
      // The project's own file, so the server reaches this folder's agent in this project only.
      // Cursor opens one project at a time, and the person opens the agent's folder to work with
      // it, so a second agent's folder keeps its own agent there with nothing to switch.
      const file = cursorProjectConfig(r.place.folder)
      const added = addToFile(file, launch, client, deps)
      return 'problem' in added
        ? { ok: false, message: added.problem }
        : {
            ok: true,
            message: `Added to ${file}.${added.note} Cursor reads it in this folder only, so open this folder in Cursor and ${r.next}.`,
          }
    }
    case 'claude-desktop': {
      const file = claudeDesktopConfig(deps)
      const added = addToFile(file, launch, client, deps)
      return 'problem' in added
        ? { ok: false, message: added.problem }
        : {
            ok: true,
            message: `Added to ${file}.${added.note} ${everywhereLine('claude-desktop', r, false)} Restart Claude Desktop and ${r.next}.`,
          }
    }
  }
}

/** What reading Claude Code's settings file found: its text, none, or why it couldn't be read. */
function readClaudeCodeSettings(
  file: string,
  deps: ClientDeps,
): { text: string | null } | { failed: string } {
  try {
    return { text: deps.read(file) }
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    return { failed: typeof code === 'string' ? code : String(error) }
  }
}

/**
 * Whether an entry starts exactly the server this command adds, so removing it loses nothing and
 * needs no line to put it back.
 */
const startsThis = (server: ClaudeCodeServer, launch: ServerLaunch): boolean =>
  server.command === launch.command && shellLine(server.args) === shellLine(launch.args)

/** An entry this command removed, and the line that puts it back. */
interface Removed {
  /** The folder whose local entry it was, or null for the user-scope one. */
  folder: string | null
  restore: string
  /** Whether it started the agent this command adds, so the new entry takes its place in full. */
  sameAgent: boolean
}

const sameAgent = (a: readonly string[], b: readonly string[]): boolean =>
  JSON.stringify(serverAgentOf(a)) === JSON.stringify(serverAgentOf(b))

/**
 * Adds the server at Claude Code's user scope, so Claude Code starts this folder's agent in every
 * folder. Claude Code reads a folder's local-scope entry ahead of the user-scope one, so each local
 * `avow-sandbox` entry that starts an Avow server goes first, removed by Claude Code's own command
 * run in its folder, and the answer gives the line that puts each back. An entry under the name
 * that starts something else is left alone and named. A removal that finds nothing would read as
 * a failure, so it runs silenced.
 */
function addToClaudeCode(
  launch: ServerLaunch,
  r: { place: AgentPlace; next: string; keeping?: boolean },
  deps: ClientDeps,
  fallback: (line: readonly string[]) => string,
): Added {
  const file = claudeCodeConfig(deps)
  const read = readClaudeCodeSettings(file, deps)
  const held =
    'text' in read && read.text !== null
      ? claudeCodeEntries(read.text, launch.name)
      : { user: null, local: [] }
  const notes: string[] = []
  if ('failed' in read) {
    notes.push(
      `Claude Code's settings at ${file} couldn't be read (${read.failed}), so this command found no older Avow entries to remove. An older entry Claude Code keeps for one folder still starts that folder's agent there.`,
    )
  }
  if (held.user !== null && (!isAvowServer(held.user) || envNames(held.user).length > 0)) {
    const why = !isAvowServer(held.user)
      ? "that doesn't start an Avow agent"
      : `that sets environment variables (${envNames(held.user).join(', ')}), which this command never sets`
    const was = held.user.kind === 'stdio' ? serverAgentOf(held.user.server.args) : null
    return {
      ok: false,
      message: [
        `Claude Code already holds a user-scope server named ${launch.name} ${why}, so it was left as it is and nothing was added or removed. Run claude mcp get ${launch.name} to see it, and claude mcp remove --scope user ${launch.name} to remove it. ${ownEntryWords(was, launch, 'claude-code')}`,
        ...notes,
      ].join('\n\n'),
    }
  }
  const removed: Removed[] = []
  const stuck: string[] = []
  const leftAlone: string[] = []
  const withEnv: { folder: string; names: string[] }[] = []
  const otherAgents: string[] = []
  for (const { folder, entry } of held.local) {
    if (!isAvowServer(entry)) {
      leftAlone.push(folder)
      continue
    }
    // An entry that sets environment variables was set up by hand, and they can hold a secret
    // that removing the entry would lose, so it stays.
    if (envNames(entry).length > 0) {
      withEnv.push({ folder, names: envNames(entry) })
      continue
    }
    if (!deps.isDir(folder)) continue
    if (r.keeping && !sameAgent(entry.server.args, launch.args)) {
      otherAgents.push(folder)
      continue
    }
    const gone = deps.run('claude', ['mcp', 'remove', '--scope', 'local', launch.name], {
      quiet: true,
      cwd: folder,
    })
    if (!gone) stuck.push(folder)
    else if (!startsThis(entry.server, launch)) {
      removed.push({
        folder,
        restore: restoreLine(launch.name, entry.server, folder),
        sameAgent: sameAgent(entry.server.args, launch.args),
      })
    }
  }
  if (held.user !== null) {
    const was = held.user.server
    if (deps.run('claude', ['mcp', 'remove', '--scope', 'user', launch.name], { quiet: true })) {
      if (!startsThis(was, launch)) {
        removed.push({
          folder: null,
          restore: restoreLine(launch.name, was, null),
          sameAgent: sameAgent(was.args, launch.args),
        })
      }
    }
  }
  const line = [
    'claude',
    'mcp',
    'add',
    '--scope',
    'user',
    launch.name,
    '--',
    launch.command,
    ...launch.args,
  ]
  if (!deps.run(line[0] as string, line.slice(1))) {
    return {
      ok: false,
      message: [fallback(line), ...notes, ...removedLines(removed)].join('\n\n'),
    }
  }
  const lines = [
    `Added. ${everywhereLine('claude-code', r)} ${PROJECT_FILE_NOTE} Start Claude Code in any folder by running claude, then ${r.next}.`,
    ...notes,
    // An older line for this same agent is one this command repaired, with nothing to put back.
    ...removedLines(removed.filter((x) => !x.sameAgent)),
  ]
  for (const folder of stuck) {
    lines.push(
      `Claude Code still keeps an older Avow entry for ${folder}, and starts that folder's agent there in place of this one. Run ${inFolder(folder, `claude mcp remove --scope local ${launch.name}`)} to use this agent there too.`,
    )
  }
  for (const folder of otherAgents) {
    lines.push(
      `Claude Code still starts another agent in ${folder}, from the entry it keeps for that folder, which this command left as it is.`,
    )
  }
  for (const { folder, names } of withEnv) {
    lines.push(
      `Claude Code keeps an Avow entry for ${folder} that sets environment variables (${names.join(', ')}), which this command never sets, so it was left as it is in case it holds something you set on purpose, and Claude Code starts that one in ${folder} in place of this agent. Run ${inFolder(folder, `claude mcp get ${launch.name}`)} to see it, and ${inFolder(folder, `claude mcp remove --scope local ${launch.name}`)} to use this agent there.`,
    )
  }
  for (const folder of leftAlone) {
    lines.push(
      `Claude Code keeps an entry named ${launch.name} for ${folder} that doesn't start an Avow agent, so it was left as it is, and Claude Code starts that one in ${folder} in place of this agent.`,
    )
  }
  return { ok: true, message: lines.join('\n\n') }
}

/** What `mcp add` says about the entries it removed, with the line that puts each back. */
function removedLines(removed: readonly Removed[]): string[] {
  if (removed.length === 0) return []
  const where = listed(removed.map((x) => x.folder ?? 'every folder'))
  return removed.length === 1
    ? [
        `This command removed the older Avow entry Claude Code kept for ${where}, which it would have started in place of this agent. That agent keeps its key where it was, which this command leaves alone. To put the entry back, run this:`,
        `  ${removed[0]?.restore}`,
      ]
    : [
        `This command removed the older Avow entries Claude Code kept for ${where}, which it would have started in place of this agent. Each of those agents keeps its key where it was, which this command leaves alone. To put one back, run its line:`,
        removed.map((x) => `  ${x.restore}`).join('\n'),
      ]
}

/** Names joined the way a sentence lists them. */
export function listed(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
