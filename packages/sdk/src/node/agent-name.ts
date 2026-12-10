/**
 * The name an agent asks under when nobody gave it one, so the person reads the same name in the
 * chat and on the approval page. An MCP client a person works in goes by the name they know it by,
 * read from the client's own `initialize`, and anything else is "your agent".
 */

/** The name of an agent nobody named, in a client this doesn't know or in a terminal. */
export const UNNAMED_AGENT = 'your agent'

/**
 * The MCP clients a person works in directly, by the names they give in `initialize`, each with the
 * name a person knows it by. Only these get a browser opened for them.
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

/** The name a person knows a client by, or null for a client this doesn't know. */
export function knownClient(client: string | null): string | null {
  if (client === null) return null
  const key = client.trim().toLowerCase()
  return Object.hasOwn(KNOWN_CLIENTS, key) ? (KNOWN_CLIENTS[key] ?? null) : null
}

/** The name an agent nobody named asks under, from the client it runs in. */
export const unnamedAgentIn = (client: string | null): string =>
  knownClient(client) ?? UNNAMED_AGENT
