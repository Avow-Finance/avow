import { APPROVAL_CARD_MIME } from './approval-card.js'
import { INVALID_REQUEST, PARSE_ERROR, readMessage } from './json-rpc.js'

import type { mcpAgentOn } from './mcp-agent.js'
import { MCP_SERVER } from './mcp-version.js'

const PROTOCOL = '2025-06-18'

/** Takes a promise that ends when a tool call's work does, answered or not, and never fails. */
type Working = (ended: Promise<void>) => void

const written = (message: object) => JSON.stringify({ jsonrpc: '2.0', ...message })

/**
 * Answers one client's MCP messages for one agent, whatever carries them. Over stdio each message is
 * a line, and over HTTP it's a request's body.
 */
export function mcpMessages(o: {
  agent: Pick<ReturnType<typeof mcpAgentOn>, 'listed' | 'call' | 'cards'>
  /** What `initialize` tells the client about the agent and its tools. */
  instructions: string
  /** Told what the client calls itself in `initialize`, or null when it gives no name. */
  named?: (client: string | null) => void
  /**
   * Sends the client a message nobody asked for, such as that the tools listed changed. Left out,
   * where nothing can carry one, the client is told to expect none.
   */
  notify?: (text: string) => void
  /** Takes a line for whoever runs the server. Standard error by default. */
  log?: (line: string) => void
}) {
  const { agent } = o
  const log = o.log ?? ((line: string) => console.error(line))
  // The names the client was last given, so a call that changes them sends one notice.
  let listedNames: string | null = null
  const namesOf = (tools: readonly { name: string }[]) => tools.map((t) => t.name).join(',')

  /**
   * Gives `send` the answer to one message or one batch as it was received, or nothing for none.
   * `working` is given a promise for each tool call, which ends when that call's work does.
   */
  async function handle(
    text: string,
    send: (text: string) => void,
    working?: Working,
  ): Promise<void> {
    if (text.trim() === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      send(written({ id: null, error: PARSE_ERROR }))
      return
    }
    if (!Array.isArray(parsed)) return answerMessage(parsed, send, working)
    // The 2025-03-26 protocol lets a client send several messages as one array, and answers the
    // requests among them the same way. An array of notifications gets no answer, and an empty
    // one is no batch.
    if (parsed.length === 0) return answerMessage(null, send)
    const answers: string[] = []
    await Promise.all(parsed.map((m) => answerMessage(m, (text) => answers.push(text), working)))
    if (answers.length > 0) send(`[${answers.join(',')}]`)
  }
  /**
   * Gives `emit` the one answer a message gets, or none for a notification. A message that isn't
   * one and a request that fails both get an error, since a client waits on one that hears nothing.
   */
  async function answerMessage(
    value: unknown,
    emit: (text: string) => void,
    working?: Working,
  ): Promise<void> {
    const message = readMessage(value)
    if (message.kind === 'notification') return
    if (message.kind === 'invalid') {
      emit(written({ id: message.id, error: INVALID_REQUEST }))
      return
    }
    const { id, method, params } = message
    let answered = false
    const reply = (answer: object) => {
      emit(written({ id, ...answer }))
      answered = true
    }
    try {
      await respond(method, params, reply, working)
    } catch (error) {
      const why = error instanceof Error ? error.message : 'an unknown error'
      log(`Answering ${method} failed: ${why}`)
      if (!answered) {
        reply({
          error: {
            code: -32603,
            message: `This server failed to answer ${method}: ${why}. Whatever it did stands, so read where things stand before you send it again.`,
          },
        })
      }
    }
  }
  /** Answers one request through `reply`, once. */
  async function respond(
    method: string,
    params: Record<string, unknown>,
    reply: (answer: object) => void,
    working?: Working,
  ): Promise<void> {
    switch (method) {
      case 'initialize': {
        const asked = params.protocolVersion
        // The business's console shows which client the agent says it runs in, from this.
        const info = params.clientInfo as { name?: unknown } | undefined
        o.named?.(typeof info?.name === 'string' ? info.name : null)
        reply({
          result: {
            protocolVersion:
              typeof asked === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : PROTOCOL,
            capabilities: {
              tools: { listChanged: o.notify !== undefined },
              resources: { listChanged: false },
            },
            serverInfo: MCP_SERVER,
            instructions: o.instructions,
          },
        })
        return
      }
      case 'ping':
        reply({ result: {} })
        return
      case 'tools/list': {
        const tools = await agent.listed()
        listedNames = namesOf(tools)
        reply({ result: { tools } })
        return
      }
      case 'resources/list':
        reply({ result: { resources: agent.cards().map((c) => c.card) } })
        return
      case 'resources/read': {
        const served = agent.cards().find((c) => c.card.uri === params.uri)
        if (!served) {
          reply({
            error: { code: -32002, message: `Resource not found: ${String(params.uri)}` },
          })
          return
        }
        reply({
          result: {
            contents: [
              {
                uri: served.card.uri,
                mimeType: APPROVAL_CARD_MIME,
                text: served.html(),
                // The card loads nothing from anywhere and opens the link through the client.
                _meta: {
                  ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
                },
              },
            ],
          },
        })
        return
      }
      case 'tools/call': {
        const name = typeof params.name === 'string' ? params.name : ''
        const args = (params.arguments ?? {}) as Record<string, unknown>
        const answer = await agent.call(name, args, working)
        reply({
          result: {
            content: [{ type: 'text', text: answer.text }],
            structuredContent: answer.structured,
            isError: answer.isError,
          },
        })
        // A client that listed the tools hears once when a call changed what's listed, such as
        // enable_tools. One that ignores the notice lists them when it next starts.
        if (listedNames !== null && o.notify) {
          const now = namesOf(await agent.listed())
          if (now !== listedNames) {
            listedNames = now
            o.notify(written({ method: 'notifications/tools/list_changed' }))
          }
        }
        return
      }
      default:
        reply({ error: { code: -32601, message: `Method not found: ${method}` } })
    }
  }

  return { handle }
}
