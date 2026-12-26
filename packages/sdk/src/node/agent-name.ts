/**
 * The name an agent asks under when nobody gave it one, so the person reads the same name in the
 * chat and on the approval page. An MCP client a person works in goes by the name they know it by,
 * read from the client's own `initialize`, and anything else is "your agent".
 */

/** The name of an agent nobody named, in a client this doesn't know or in a terminal. */
export const UNNAMED_AGENT = 'your agent'

/**
 * The MCP clients a person works in directly, by the names they give in `initialize`, each with the
 * name a person knows it by. Only a client `knownClient` names gets a browser opened for it.
 */
const KNOWN_CLIENTS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude Desktop',
  'claude desktop': 'Claude Desktop',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
  'visual studio code': 'VS Code',
  vscode: 'VS Code',
  codex: 'Codex',
  'codex-mcp-client': 'Codex',
  windsurf: 'Windsurf',
  zed: 'Zed',
}

/**
 * How Claude Desktop names itself when it passes on a call from a chat its own window may not hold,
 * with the server's name after it. The computer is the one Claude Desktop runs on, and the person may
 * be at another device.
 */
const PASSED_ON = /^local-agent-mode-./

/** Whether a client passes on chats that may come from another device than this computer. */
export const passesOnChats = (client: string | null): boolean =>
  client !== null && PASSED_ON.test(client.trim().toLowerCase())

/**
 * The name a person knows a client by, or null for a client this doesn't know. One that passes on
 * chats goes by Claude, since the person may be on a phone or in a browser and see no Claude Desktop.
 */
export function knownClient(client: string | null): string | null {
  if (client === null) return null
  if (passesOnChats(client)) return 'Claude'
  const key = client.trim().toLowerCase()
  return Object.hasOwn(KNOWN_CLIENTS, key) ? (KNOWN_CLIENTS[key] ?? null) : null
}

/** The name an agent nobody named asks under, from the client it runs in. */
export const unnamedAgentIn = (client: string | null): string =>
  knownClient(client) ?? UNNAMED_AGENT
