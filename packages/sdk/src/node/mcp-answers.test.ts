import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { everyTool } from '../test/every-tool.js'
import { LOCK } from '../test/sandbox-business.js'
import { sendsAsJson } from '../test/sends-as-json.js'
import { avow } from '../test/want-setup-avow.js'
import type { McpToolName } from './availability.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getCode: async () => '0x6080',
  }),
}))

const { MCP_TOOLS, mcpAgent } = await import('./mcp.js')
const { calls: CALLS, states: STATES } = everyTool(mcpAgent)

describe('what every tool answers, as a client reads it', () => {
  it.each(Object.entries(STATES))(
    'is JSON for an agent %s',
    async (_, state) => {
      const { agent, fake } = await state()
      expect(Object.keys(CALLS).sort()).toEqual(MCP_TOOLS.map((t) => t.name).sort())
      for (const [name, calls] of Object.entries(CALLS)) {
        for (const args of calls) {
          // Read before the server's own guard, so a fact it would have to drop fails here.
          sendsAsJson(await agent.answerHere(name, args))
        }
      }
      fake.end()
      await agent.stop()
    },
    60_000,
  )
})

describe('an answer JSON cannot carry', () => {
  const LINK = 'https://testnet.avow.finance/#setup-ab'
  /** The answer a client gets when a tool ends in `isError` with a fact JSON can't carry. */
  const told = async (tool: McpToolName, isError: boolean) => {
    const agent = mcpAgent(mkdtempSync(join(tmpdir(), 'avow-mcp-answers-')), {
      fetch: avow().fetch,
    })
    agent.answerHere = async () => ({
      text: `The tool's own words, with ${LINK}.`,
      structured: { budget: { amount: 400n } } as never,
      isError,
    })
    return sendsAsJson(await agent.call(tool, {}))
  }

  it.each(['want', 'book'] as const)(
    'keeps a %s that succeeded a success, with its words first, and says it went through',
    async (tool) => {
      const answer = await told(tool, false)
      expect(answer.isError).toBe(false)
      expect(answer.text).toMatch(/^The tool's own words, with https:/)
      expect(answer.text).toContain(LINK)
      expect(answer.text).toContain(
        `The ${tool} call went through, and what its text says stands, so don't call it again to repeat it.`,
      )
      expect(answer.text).not.toMatch(/fail/)
      expect(Object.keys(answer.structured)).toEqual(['notice'])
    },
  )

  it('keeps a call that failed a failure, and never says it went through', async () => {
    const answer = await told('book', true)
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain(LINK)
    expect(answer.text).not.toMatch(/went through/)
  })
})
