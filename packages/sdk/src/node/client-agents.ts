import { dirname, join } from 'node:path'
import type { AgentPlace } from './agent-home.js'
import {
  type ClientDeps,
  claudeCodeConfig,
  claudeCodeEntries,
  claudeDesktopConfig,
  cursorGlobalConfig,
  cursorProjectConfig,
  listed,
  MCP_CLIENTS,
  type McpClient,
  SERVER_NAME,
  type ServerAgent,
  serverAgentOf,
} from './mcp-clients.js'
import { readToolSets, type ToolSet } from './tool-sets.js'

/**
 * Which MCP clients this machine has, and which agent each starts wherever it runs. The clients'
 * own settings are the one record of that, so nothing here keeps a list of its own that could
 * drift from what a client really starts.
 */

/**
 * The clients that look installed: a command of their own on the `PATH`, or the folder their app
 * keeps its settings in.
 */
export function installedClients(deps: ClientDeps): McpClient[] {
  const found: Record<McpClient, boolean> = {
    'claude-code': deps.onPath('claude'),
    'claude-desktop': deps.isDir(dirname(claudeDesktopConfig(deps))),
    cursor: deps.onPath('cursor') || deps.isDir(join(deps.home, '.cursor')),
    vscode: deps.onPath('code'),
    codex: deps.onPath('codex') || deps.isDir(codexHome(deps)),
  }
  return MCP_CLIENTS.filter((c) => found[c])
}

export const codexHome = (deps: Pick<ClientDeps, 'home' | 'codexHome'>) =>
  deps.codexHome ?? join(deps.home, '.codex')

/** Where VS Code keeps the servers of the person's own profile on this platform. */
export function vscodeUserConfig(deps: Pick<ClientDeps, 'home' | 'platform' | 'appData'>) {
  if (deps.platform === 'darwin') {
    return join(deps.home, 'Library', 'Application Support', 'Code', 'User', 'mcp.json')
  }
  if (deps.platform === 'win32') {
    return join(deps.appData ?? join(deps.home, 'AppData', 'Roaming'), 'Code', 'User', 'mcp.json')
  }
  return join(deps.home, '.config', 'Code', 'User', 'mcp.json')
}

/**
 * What one client starts under Avow's server name in every folder: an agent, something else under
 * that name, nothing, or a file that didn't read.
 */
export type ClientAgent =
  | {
      at: 'agent'
      agent: ServerAgent
      args: readonly string[]
      /** The names of the environment variables it sets, which no command here ever sets. */
      env: readonly string[]
    }
  | { at: 'other' }
  | { at: 'none' }
  | { at: 'unread'; file: string }

/** The arguments of a JSON entry, or null when it holds no list of strings. */
function argsOf(entry: unknown): string[] | null {
  const args = (entry as { args?: unknown } | null)?.args
  return Array.isArray(args) && args.every((a) => typeof a === 'string') ? args : null
}

/** The names of the environment variables a JSON entry sets, and `envFile` for a file of them. */
export function envOf(entry: unknown): string[] {
  const { env, envFile } = (entry ?? {}) as { env?: unknown; envFile?: unknown }
  const names = typeof env === 'object' && env !== null ? Object.keys(env).sort() : []
  return envFile === undefined ? names : [...names, 'envFile']
}

/** What an entry found under the server's name starts. */
function startsOf(entry: unknown): ClientAgent {
  if (entry === undefined) return { at: 'none' }
  const args = argsOf(entry)
  const agent = args === null ? null : serverAgentOf(args)
  return args === null || agent === null
    ? { at: 'other' }
    : { at: 'agent', agent, args, env: envOf(entry) }
}

/** A string, a comment, or a comma nothing follows but the end of its list. */
const COMMENTS =
  /"(?:[^"\\\n]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/|,(?=(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[}\]])/g

/** Reads JSON as VS Code keeps its settings, with comments and trailing commas. */
export const readWithComments = (text: string): unknown =>
  JSON.parse(text.replace(COMMENTS, (found) => (found.startsWith('"') ? found : ' ')))

/** The entry a JSON settings file holds under the server's name, in the key it keeps servers in. */
function fromJson(
  file: string,
  key: string,
  deps: ClientDeps,
  parse: (text: string) => unknown = JSON.parse,
): ClientAgent {
  let text: string | null
  try {
    text = deps.read(file)
  } catch {
    return { at: 'unread', file }
  }
  if (text === null) return { at: 'none' }
  let config: unknown
  try {
    config = parse(text)
  } catch {
    return { at: 'unread', file }
  }
  // A file or a list of servers that isn't a plain object is one this command can't read.
  const plain = (v: unknown): v is Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v)
  if (!plain(config)) return { at: 'unread', file }
  const servers = config[key]
  if (servers === undefined) return { at: 'none' }
  if (!plain(servers)) return { at: 'unread', file }
  return startsOf(Object.hasOwn(servers, SERVER_NAME) ? servers[SERVER_NAME] : undefined)
}

/**
 * The words of a TOML list of strings, from just after its `[` up to its `]`, across lines, with
 * basic strings in double quotes and literal strings in single quotes, or null for anything else.
 */
export function tomlStrings(text: string): string[] | null {
  const words: string[] = []
  let i = 0
  const skip = () => {
    for (;;) {
      while (i < text.length && /[\s,]/.test(text[i] as string)) i++
      if (text[i] !== '#') return
      while (i < text.length && text[i] !== '\n') i++
    }
  }
  for (;;) {
    skip()
    const c = text[i]
    if (c === ']') return words
    if (c === "'") {
      const end = text.indexOf("'", i + 1)
      if (end < 0 || text.slice(i + 1, end).includes('\n')) return null
      words.push(text.slice(i + 1, end))
      i = end + 1
    } else if (c === '"') {
      let end = i + 1
      while (end < text.length && text[end] !== '"' && text[end] !== '\n') {
        end += text[end] === '\\' ? 2 : 1
      }
      if (text[end] !== '"') return null
      try {
        words.push(JSON.parse(text.slice(i, end + 1)) as string)
      } catch {
        return null
      }
      i = end + 1
    } else {
      return null
    }
  }
}

/**
 * Whether a server in Codex's settings sets environment variables or passes any on: `env` and
 * `env_vars` in its own table's `body`, `env` key by key there, or a table of its own in `text`.
 */
export function codexSetsEnv(name: string, body: string, text: string): boolean {
  const quoted = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    /^[ \t]*["']?env(?:_vars)?["']?[ \t]*[=.]/m.test(body) ||
    new RegExp(`^[ \\t]*\\[mcp_servers\\.["']?${quoted}["']?\\.["']?env["']?[.\\]]`, 'm').test(text)
  )
}

/**
 * What Codex's TOML settings start under the server's name, read from its table's `args`: a list of
 * strings on one line or several, quoted either way TOML allows. A form this doesn't read, such as
 * the server written as an inline table, answers `unread` with the file named, never a guess.
 */
export function codexAgentOf(text: string, file: string): ClientAgent {
  const header = new RegExp(
    `^\\s*\\[mcp_servers\\.(?:"${SERVER_NAME}"|'${SERVER_NAME}'|${SERVER_NAME})\\]\\s*(#.*)?$`,
  )
  const lines = text.split(/\r?\n/)
  const table = lines.findIndex((l) => header.test(l))
  if (table < 0) return text.includes(SERVER_NAME) ? { at: 'unread', file } : { at: 'none' }
  const end = lines.findIndex((l, n) => n > table && /^\s*\[/.test(l))
  const body = lines.slice(table + 1, end < 0 ? undefined : end).join('\n')
  const args = /^\s*args\s*=\s*\[/m.exec(body)
  if (args === null) return { at: 'other' }
  const words = tomlStrings(body.slice(args.index + args[0].length))
  if (words === null) return { at: 'unread', file }
  // Which variables they are isn't read.
  return startsOf({ args: words, env: codexSetsEnv(SERVER_NAME, body, text) ? { env: '' } : {} })
}

/** What each client starts under Avow's server name in every folder. */
export function clientAgents(deps: ClientDeps): Record<McpClient, ClientAgent> {
  const claudeCode = (): ClientAgent => {
    const file = claudeCodeConfig(deps)
    let text: string | null
    try {
      text = deps.read(file)
    } catch {
      return { at: 'unread', file }
    }
    try {
      JSON.parse(text ?? '{}')
    } catch {
      return { at: 'unread', file }
    }
    const user = text === null ? null : claudeCodeEntries(text, SERVER_NAME).user
    if (user === null) return { at: 'none' }
    return user.kind === 'stdio' ? startsOf(user.server) : { at: 'other' }
  }
  const codex = (): ClientAgent => {
    const file = join(codexHome(deps), 'config.toml')
    try {
      const text = deps.read(file)
      return text === null ? { at: 'none' } : codexAgentOf(text, file)
    } catch {
      return { at: 'unread', file }
    }
  }
  return {
    'claude-code': claudeCode(),
    'claude-desktop': fromJson(claudeDesktopConfig(deps), 'mcpServers', deps),
    cursor: fromJson(cursorGlobalConfig(deps), 'mcpServers', deps),
    vscode: fromJson(vscodeUserConfig(deps), 'servers', deps, readWithComments),
    codex: codex(),
  }
}

/** The tool sets a server's line names after `--tools`, or null where it names none. */
export function toolSetsOf(args: readonly string[]): ToolSet[] | null {
  const words = args[args.indexOf('--tools') + 1]
  return args.includes('--tools') && words !== undefined ? readToolSets(words).sets : null
}

/**
 * The tool sets a client's line for this agent names now, which a line that takes its place keeps,
 * or null where the client starts another agent or its line names none. Cursor keeps a folder
 * agent in the folder's own file.
 */
export function toolSetsHeld(
  client: McpClient,
  place: AgentPlace,
  deps: ClientDeps,
): ToolSet[] | null {
  const held =
    client === 'cursor' && place.kind === 'folder'
      ? fromJson(cursorProjectConfig(place.folder), 'mcpServers', deps)
      : clientAgents(deps)[client]
  if (held.at !== 'agent') return null
  const same =
    held.agent.kind === 'home'
      ? place.kind === 'home' && held.agent.name === place.name
      : place.kind === 'folder' && held.agent.folder === place.folder
  return same ? toolSetsOf(held.args) : null
}

/** What a command says when the line it wrote kept the tool sets the one before it named. */
export const keptToolSetsLine = (sets: readonly ToolSet[]): string =>
  `It still lists the tool sets ${listed(sets)}, as before. Add --tools buying to list the buying tools alone.`
