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
  const log = host.log ?? ((line: string) => console.error(line))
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
    /**
     * The answer to the body of one request, or null for one that gets none, such as a notice.
     *
     * A connected app's call is answered inside its time limit, and its work can go on behind that
     * answer. `ended` is called once, when the work of every call in the body has ended, whether it
     * failed or not, and for a body with no call too. `open` counts whatever a call began before
     * then, so a server that keeps the agent until `ended` and then reads `open` misses nothing.
     */
    async handle(body: string, ended?: () => void): Promise<string | null> {
      let answer: string | null = null
      const work: Promise<void>[] = []
      try {
        await messages.handle(
          body,
          (text) => {
            answer = text
          },
          (its) => void work.push(its),
        )
        return answer
      } finally {
        Promise.all(work)
          .then(() => ended?.())
          .catch((error: unknown) => log(`Hearing that a call ended failed: ${String(error)}`))
      }
    },
    /**
     * Sees through everything the store keeps unfinished, as a server does for the work its tools
     * start. Call it once the agent is made, and again now and then: work already followed is left
     * alone, and what stopped on an error is tried again. It buys nothing new.
     */
    carryOn: () => agent.carryOn(),
    /**
     * How many orders, bargains and asks are unfinished: the ones the store keeps, and each booking a
     * call answered about while its seller was still being asked, which the store holds nothing of
     * yet. What a call at work hasn't written isn't here until the call ends, so a server that limits
     * these counts its calls at work beside them. One that ended leaves the count once `carryOn` has
     * seen it end.
     */
    open: () => agent.open(),
    /** Stops every buy at its next wait. What the store keeps, the next one made over it picks up. */
    stop: () => agent.stop(),
  }
}
