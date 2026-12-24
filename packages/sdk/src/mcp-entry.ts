/**
 * Avow's MCP tools for a server of your own, `@avow-finance/sdk/mcp`, such as one that takes them
 * over HTTP. It holds an agent's side alone: nothing here opens a business's key or signs a mandate,
 * and nothing falls back to a folder on the machine, so each agent has to come with its own store.
 */
export type { McpHost, McpWords, McpWorkers } from './node/mcp-host.js'
export { mcpServed } from './node/mcp-served.js'
export { MCP_SERVER } from './node/mcp-version.js'
export { type PlaceWords, placeWords } from './node/mcp-words.js'
export type { SandboxStore, SandboxStoreItem } from './sandbox/store.js'
