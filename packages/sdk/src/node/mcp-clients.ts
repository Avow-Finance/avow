import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { inFolder, shellLine } from './shell-words.js'

/** The MCP clients `avow-sandbox mcp add` sets up itself. Any other takes `mcp config`. */
export const MCP_CLIENTS = ['claude-code', 'claude-desktop', 'cursor', 'vscode', 'codex'] as const
export type McpClient = (typeof MCP_CLIENTS)[number]

export const isMcpClient = (name: string | undefined): name is McpClient =>
  (MCP_CLIENTS as readonly string[]).includes(name ?? '')

/** How a client starts the server: one stdio command against one agent's folder. */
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
  home: string
  platform: NodeJS.Platform
  appData: string | undefined
  /** Where Claude Code keeps its settings when the person moved them, from `CLAUDE_CONFIG_DIR`. */
  claudeConfigDir: string | undefined
}

export const machine: ClientDeps = {
  run(command, args, { quiet = false, cwd }: { quiet?: boolean; cwd?: string } = {}) {
    const result = spawnSync(command, [...args], {
      stdio: quiet ? 'ignore' : 'inherit',
      shell: process.platform === 'win32',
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
  isDir(path) {
    try {
      return statSync(path).isDirectory()
    } catch {
      return false
    }
  },
  home: homedir(),
  platform: process.platform,
  appData: process.env.APPDATA,
  claudeConfigDir: process.env.CLAUDE_CONFIG_DIR,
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
  const e = value as { type?: unknown; command?: unknown; args?: unknown; env?: unknown }
  if (e.type !== undefined && e.type !== 'stdio') return { kind: 'other' }
  if (typeof e.command !== 'string') return { kind: 'other' }
  const args = e.args ?? []
  const env = e.env ?? {}
  if (!isStrings(args) || typeof env !== 'object' || env === null) return { kind: 'other' }
  if (!Object.values(env).every((v) => typeof v === 'string')) return { kind: 'other' }
  return { kind: 'stdio', server: { command: e.command, args, env: env as Record<string, string> } }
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
 * Whether an entry starts Avow's MCP server against an agent's folder, in either shape it's added
 * in: node running the package's `node/mcp.js` with `--dir <folder>` right after it, as `mcp add`
 * writes it, or `avow-sandbox mcp` with `--dir <folder>`, as the registry's listing runs it.
 * Anything else under the same name is someone's own, and `mcp add` leaves it alone.
 */
export function isAvowServer(
  entry: ClaudeCodeEntry,
): entry is Extract<ClaudeCodeEntry, { kind: 'stdio' }> {
  if (entry.kind !== 'stdio') return false
  const { args } = entry.server
  const dir = args.indexOf('--dir')
  if (dir < 0 || !args[dir + 1]) return false
  const ownScript = dir === 1 && /[\\/]node[\\/]mcp\.js$/.test(args[0] ?? '')
  const listing = args.some(
    (a, i) => i + 1 < dir && /^avow-sandbox(@\S+)?$/.test(a) && args[i + 1] === 'mcp',
  )
  return ownScript || listing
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
 * What a client that keeps one server for every folder says once it holds this folder's agent:
 * which agent it now starts wherever it runs, and how to switch it to another.
 */
export function everywhereLine(client: string, dir: string, folders = true): string {
  const where = folders ? ', whichever folder you start it in' : ''
  return `${client} now uses the agent in ${dir}${where}. Running this command in another agent's folder switches ${client} to that agent, and a session already open keeps the agent it started with until you restart ${client}.`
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

/**
 * Adds the server to a JSON file of `mcpServers`, keeping every other server there and a copy of
 * the file as it was. A file that isn't JSON is left alone, and the answer says so.
 */
function addToFile(file: string, launch: ServerLaunch, deps: ClientDeps): string | null {
  const before = deps.read(file)
  let config: { mcpServers?: Record<string, unknown> } = {}
  if (before !== null) {
    try {
      config = JSON.parse(before) as typeof config
    } catch {
      return `${file} isn't JSON, so it was left as it is. Add this to it yourself:\n\n${mcpServersJson(launch)}`
    }
    deps.backup(file)
  }
  config.mcpServers = {
    ...(config.mcpServers ?? {}),
    [launch.name]: { command: launch.command, args: [...launch.args] },
  }
  deps.write(file, `${JSON.stringify(config, null, 2)}\n`)
  return null
}

/** The sentence Start here has a newcomer say to their agent, word for word. */
export const WANT_EXAMPLE = 'I want 8 H100s for 24 hours by Friday, no more than $400.'

/**
 * What to ask the agent once the client has the server. A folder with an agent books, and says
 * so, since its answer differs from Start here's. A folder with none starts as Start here does,
 * with the want sentence, since `want` sets up a business with one link, and connecting is for a
 * developer whose business already exists.
 */
export function nextAfterAdd(hasAgent: boolean): string {
  return hasAgent
    ? 'ask it to book $200 of GPU compute. This folder already holds an Avow agent, so to start afresh as Start here does, run this command in a new empty folder instead'
    : `tell it what you want in one sentence, such as "${WANT_EXAMPLE}" It sets up your Avow business with one link for you to approve. If you already have an Avow business, ask it to connect to that business instead`
}

/**
 * What `mcp add` says when it runs in the home folder, where the agent's key would sit in `.avow`
 * beside everything else the person keeps there, or null anywhere else.
 */
export function folderNote(dir: string, home: string): string | null {
  return resolve(dir) === resolve(home)
    ? "This is your home folder, so this agent's key goes in .avow here and the agent works here. Make a new empty folder for the agent and run this command there instead."
    : null
}

/**
 * What `mcp add` prints once it has tried, the client's answer and then the note on the folder,
 * which only an add that worked carries, since a failed one has set nothing up there.
 */
export function addedLines(added: Added, dir: string, home: string): string[] {
  const note = added.ok ? folderNote(dir, home) : null
  return note ? [added.message, note] : [added.message]
}

/** What adding the server told the person, and whether it worked. */
export interface Added {
  ok: boolean
  message: string
}

/**
 * Adds the server to one MCP client, against the agent's folder that `launch` names. A client
 * with a command of its own for this gets that command, and a client whose command fails gets the
 * exact line to run. `next` is what to ask the agent once the client has the server.
 */
export function addToClient(
  client: McpClient,
  launch: ServerLaunch,
  r: { dir: string; next: string },
  deps: ClientDeps = machine,
): Added {
  const fallback = (line: readonly string[]) =>
    `didn't take it. Run this yourself:\n\n  ${line.map((a) => JSON.stringify(a)).join(' ')}\n`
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
            message: `Added. ${everywhereLine('Codex', r.dir)} Start Codex in any folder, then ${r.next}.`,
          }
        : { ok: false, message: `Codex ${fallback(line)}` }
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
            message: `Added to VS Code. ${everywhereLine('VS Code', r.dir, false)} Open Copilot Chat in agent mode and ${r.next}.`,
          }
        : { ok: false, message: `VS Code ${fallback(line)}` }
    }
    case 'cursor': {
      // The project's own file, so the server reaches this folder's agent in this project only.
      // Cursor opens one project at a time, and the person opens the agent's folder to work with
      // it, so a second agent's folder keeps its own agent there with nothing to switch.
      const file = join(r.dir, '.cursor', 'mcp.json')
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : {
            ok: true,
            message: `Added to ${file}. Cursor reads it in this folder only, so open this folder in Cursor and ${r.next}.`,
          }
    }
    case 'claude-desktop': {
      const file = claudeDesktopConfig(deps)
      const problem = addToFile(file, launch, deps)
      return problem
        ? { ok: false, message: problem }
        : {
            ok: true,
            message: `Added to ${file}. ${everywhereLine('Claude Desktop', r.dir, false)} Restart Claude Desktop and ${r.next}.`,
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
}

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
  r: { dir: string; next: string },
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
    return {
      ok: false,
      message: [
        `Claude Code already holds a user-scope server named ${launch.name} ${why}, so it was left as it is and nothing was added or removed. Run claude mcp get ${launch.name} to see it. To use this agent, remove it yourself with claude mcp remove --scope user ${launch.name} and run this command again.`,
        ...notes,
      ].join('\n\n'),
    }
  }
  const removed: Removed[] = []
  const stuck: string[] = []
  const leftAlone: string[] = []
  const withEnv: { folder: string; names: string[] }[] = []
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
    const gone = deps.run('claude', ['mcp', 'remove', '--scope', 'local', launch.name], {
      quiet: true,
      cwd: folder,
    })
    if (!gone) stuck.push(folder)
    else if (!startsThis(entry.server, launch)) {
      removed.push({ folder, restore: restoreLine(launch.name, entry.server, folder) })
    }
  }
  if (held.user !== null) {
    const was = held.user.server
    if (deps.run('claude', ['mcp', 'remove', '--scope', 'user', launch.name], { quiet: true })) {
      if (!startsThis(was, launch)) {
        removed.push({ folder: null, restore: restoreLine(launch.name, was, null) })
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
      message: [`Claude Code ${fallback(line)}`, ...notes, ...removedLines(removed)].join('\n\n'),
    }
  }
  const lines = [
    `Added. ${everywhereLine('Claude Code', r.dir)} ${PROJECT_FILE_NOTE} Start Claude Code in any folder by running claude, then ${r.next}.`,
    ...notes,
    ...removedLines(removed),
  ]
  for (const folder of stuck) {
    lines.push(
      `Claude Code still keeps an older Avow entry for ${folder}, and starts that folder's agent there in place of this one. Run ${inFolder(folder, `claude mcp remove --scope local ${launch.name}`)} to use this agent there too.`,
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
        `This command removed the older Avow entry Claude Code kept for ${where}, which it would have started in place of this agent. That agent keeps its key in its own .avow. To put the entry back, run this:`,
        `  ${removed[0]?.restore}`,
      ]
    : [
        `This command removed the older Avow entries Claude Code kept for ${where}, which it would have started in place of this agent. Each of those agents keeps its key in its own .avow. To put one back, run its line:`,
        removed.map((x) => `  ${x.restore}`).join('\n'),
      ]
}

/** Names joined the way a sentence lists them. */
function listed(names: readonly string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}
