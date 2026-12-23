import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REASON_GUIDE } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The account's keychain, which shows the agent's key revoked while `chain.revoked` says so.
const chain = vi.hoisted(() => ({ revoked: true, keyReads: 0 }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) => {
      if (call.functionName !== 'getKey') return LOCK
      chain.keyReads += 1
      return { isRevoked: chain.revoked }
    },
  }),
}))

const { mcpAgent } = await import('./mcp.js')

/** An MCP agent in a folder holding an agent the business approved earlier. */
async function folderAgent() {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-revoked-'))
  const text = await made.store.read('agent')
  if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
  const asked: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    asked.push(path)
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return {
    agent: mcpAgent(dir, { fetch }),
    asked,
  }
}

const LEAD = "This folder's agent key was revoked by its business, which stopped it for good."

describe('a folder whose key its business revoked', () => {
  it('hears from connect, status and want that it is stopped for good, never connected', async () => {
    chain.revoked = true
    const { agent, asked } = await folderAgent()
    for (const [tool, args] of [
      ['connect', {}],
      ['status', {}],
      ['want', { what: 'H100', quantity: 8, deliver_by: '2027-01-01', max_total: 400 }],
    ] as const) {
      const answer = await agent.call(tool, args)
      expect(answer.isError, tool).toBe(true)
      expect(answer.structured.at, tool).toBe('revoked')
      expect(answer.text, tool).toMatch(new RegExp(`^${LEAD.replace(/[.]/g, '\\.')}`))
      expect(answer.text, tool).toContain(REASON_GUIDE['agent.revoked'].next)
      expect(answer.text, tool).not.toMatch(/Connected to/)
      expect(answer.structured.nextStep, tool).toMatchObject({ code: 'agent.revoked' })
    }
    // Nothing went to Avow, the want read no seller, and the chain was read once.
    expect(asked).toEqual([])
    expect(chain.keyReads).toBe(1)
  })

  it('stays connected while the chain shows its key live', async () => {
    chain.revoked = false
    const { agent } = await folderAgent()
    const answer = await agent.call('connect', {})
    expect(answer.isError).toBe(false)
    expect(answer.structured.at).toBe('connected')
    expect(answer.text).toMatch(/^Connected to /)
  })
})

describe("the guide's line for agent.revoked", () => {
  it('sends the person to a new folder, since the stopped key never comes back', () => {
    const { next } = REASON_GUIDE['agent.revoked']
    expect(next).toMatch(/stopped for good/)
    expect(next).toMatch(/never comes back/)
    expect(next).toMatch(/new folder/)
  })
})
