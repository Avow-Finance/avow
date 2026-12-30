import { fetchAsClient } from '../http.js'
import { processFetch } from '../sandbox/deployment.js'
import { mcpAgentOn } from './mcp-agent.js'
import type { McpHost } from './mcp-host.js'
import { mcpMessages } from './mcp-messages.js'

/**
 * Avow's MCP tools for one agent, answered one request at a time, for a server that takes them over
 * HTTP. It opens no port, reads no folder and no setting, and holds nothing outside `host`, so a
 * server makes one for each agent it holds. Who may reach which agent is that server's to check
 * before it calls `handle`.
 */
export function mcpServed(
  host: Omit<McpHost, 'client'> & {
    /**
     * The name of the client the person works in, where the server knows it from signing them in.
     * Left out, it's what the client calls itself in `initialize`.
     */
    client?: () => string | null
  },
) {
  let named: string | null = null
  const client = host.client ?? (() => named)
  const label = () => {
    const name = client()
    return name === null ? 'MCP' : `MCP: ${name}`
  }
  const agent = mcpAgentOn({
    ...host,
    client,
    fetch: fetchAsClient(host.fetch ?? processFetch, label),
  })
  const messages = mcpMessages({
    agent,
    instructions: host.words.instructions,
    named(name) {
      named = name
    },
    ...(host.log ? { log: host.log } : {}),
  })
  return {
    /** The answer to the body of one request, or null for one that gets none, such as a notice. */
    async handle(body: string): Promise<string | null> {
      let answer: string | null = null
      await messages.handle(body, (text) => {
        answer = text
      })
      return answer
    },
    /**
     * Sees through everything the store keeps unfinished, as a server does for the work its tools
     * start. Call it once the agent is made, and again now and then: work already followed is left
     * alone, and what stopped on an error is tried again. It buys nothing new.
     */
    carryOn: () => agent.carryOn(),
    /**
     * How many orders, bargains and asks the store keeps unfinished, read from it alone. One that
     * ended leaves the count once `carryOn` has seen it end.
     */
    open: () => agent.open(),
    /** Stops every buy at its next wait. What the store keeps, the next one made over it picks up. */
    stop: () => agent.stop(),
  }
}
