import { dirname, join } from 'node:path'
import {
  type ClientDeps,
  claudeCodeConfig,
  claudeCodeEntries,
  claudeDesktopConfig,
  cursorGlobalConfig,
  MCP_CLIENTS,
  type McpClient,
  SERVER_NAME,
  type ServerAgent,
  serverAgentOf,
} from './mcp-clients.js'

/**
 * Which MCP clients this machine has, and which agent each starts wherever it runs. The clients'
 * own settings are the one record of that, so nothing here keeps a list of its own that could
 * drift from what a client really starts.
 */

/** Each client as a person reads its name. */
export const CLIENT_NAMES: Record<McpClient, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  vscode: 'VS Code',
  codex: 'Codex',
}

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

const codexHome = (deps: Pick<ClientDeps, 'home' | 'codexHome'>) =>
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
  | { at: 'agent'; agent: ServerAgent }
  | { at: 'other' }
  | { at: 'none' }
  | { at: 'unread'; file: string }

/** The arguments of a JSON entry, or null when it holds no list of strings. */
function argsOf(entry: unknown): string[] | null {
  const args = (entry as { args?: unknown } | null)?.args
  return Array.isArray(args) && args.every((a) => typeof a === 'string') ? args : null
}

/** What an entry found under the server's name starts. */
function startsOf(entry: unknown): ClientAgent {
  if (entry === undefined) return { at: 'none' }
  const args = argsOf(entry)
  const agent = args === null ? null : serverAgentOf(args)
  return agent === null ? { at: 'other' } : { at: 'agent', agent }
}

/** The entry a JSON settings file holds under the server's name, in the key it keeps servers in. */
function fromJson(file: string, key: string, deps: ClientDeps): ClientAgent {
  let text: string | null
  try {
    text = deps.read(file)
  } catch {
    return { at: 'unread', file }
  }
  if (text === null) return { at: 'none' }
  try {
    const servers = (JSON.parse(text) as Record<string, unknown> | null)?.[key]
    if (typeof servers !== 'object' || servers === null) return { at: 'none' }
    return startsOf(
      Object.hasOwn(servers, SERVER_NAME)
        ? (servers as Record<string, unknown>)[SERVER_NAME]
        : undefined,
    )
  } catch {
    return { at: 'unread', file }
  }
}

/**
 * The entry Codex's TOML settings hold for the server, read from its table's `args`, which Codex
 * writes as a list of quoted strings that read as JSON.
 */
export function codexAgentOf(text: string): ClientAgent {
  const lines = text.split(/\r?\n/)
  const table = lines.findIndex((l) =>
    new RegExp(`^\\s*\\[mcp_servers\\.(?:"${SERVER_NAME}"|${SERVER_NAME})\\]\\s*$`).test(l),
  )
  if (table < 0) return { at: 'none' }
  for (const line of lines.slice(table + 1)) {
    if (/^\s*\[/.test(line)) break
    const args = /^\s*args\s*=\s*(\[.*\])\s*$/.exec(line)?.[1]
    if (args === undefined) continue
    try {
      return startsOf({ args: JSON.parse(args) as unknown })
    } catch {
      return { at: 'other' }
    }
  }
  return { at: 'other' }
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
    const user = text === null ? null : claudeCodeEntries(text, SERVER_NAME).user
    if (user === null) return { at: 'none' }
    return user.kind === 'stdio' ? startsOf(user.server) : { at: 'other' }
  }
  const codex = (): ClientAgent => {
    const file = join(codexHome(deps), 'config.toml')
    try {
      const text = deps.read(file)
      return text === null ? { at: 'none' } : codexAgentOf(text)
    } catch {
      return { at: 'unread', file }
    }
  }
  return {
    'claude-code': claudeCode(),
    'claude-desktop': fromJson(claudeDesktopConfig(deps), 'mcpServers', deps),
    cursor: fromJson(cursorGlobalConfig(deps), 'mcpServers', deps),
    vscode: fromJson(vscodeUserConfig(deps), 'servers', deps),
    codex: codex(),
  }
}
