import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { REASON_GUIDE, SANDBOX_PATHS, toWire } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { testPing } from '../test/test-sellers.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The account's keychain, which shows the agent's key revoked while `chain.revoked` says so.
const chain = vi.hoisted(() => ({ revoked: true, keyReads: 0 }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) => {
      if (call.functionName === 'getRemainingLimitWithPeriod') return [0n, 0n]
      if (call.functionName !== 'getKey') return LOCK
      chain.keyReads += 1
      return { isRevoked: chain.revoked }
    },
  }),
}))

vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))

const { mcpAgent } = await import('./mcp.js')
const { refusedAnswer, withNextStep } = await import('./next-step.js')
const { outcomeSentence } = await import('./services.js')
const { threadOutcomeSentence } = await import('./thread-tools.js')

/** An MCP agent in a folder holding an agent the business approved earlier. */
async function folderAgent(avowKnows = false) {
  const made = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id, testPing.supplier],
    categories: ['compute', 'service'],
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-revoked-'))
  const text = await made.store.read('agent')
  if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
  const asked: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    asked.push(path)
    // A supplier's profile is public, so a stopped agent reads it as anyone does.
    if (avowKnows && path === SANDBOX_PATHS.supplier(testPing.supplier)) {
      const profile = {
        businessId: testPing.supplier,
        account: LOCK,
        payee: LOCK,
        signingKey: LOCK,
      }
      return json(profile)
    }
    if (avowKnows) {
      const message = "The agent's key is revoked"
      return json({ error: { reason: 'agent.revoked', message } }, 403)
    }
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

describe('an agent its person stopped, asked to act', () => {
  const offer = toWire(testPing)
  const gpu = { gpu: 'H100', count: 1, hours: 1, supplier: supplier.id }

  it.each([
    ['check', { ...gpu, reserve: 10 }],
    ['check', { offer, quantity: 1 }],
    ['book', { ...gpu, reserve: 10 }],
    ['order', { offer, quantity: 1 }],
    ['negotiate', { offer, quantity: 1 }],
    // Reading an order, which may hold money, books nothing and says nothing of whether it does.
    ['order', { order: 'ab'.repeat(16) }],
    ['negotiate', { order: 'ab'.repeat(16) }],
    ['search_offers', { query: 'ping', budget: 5 }],
    ['top_up', {}],
    ['request_change', { kind: 'raise_limit', limit: 'open_reserves', to: 2000 }],
    [
      'post_tender',
      {
        item: 'Test ping',
        quantity: 1,
        deliver_by: new Date(Date.now() + 48 * 3600_000).toISOString(),
        invite: [testPing.supplier],
      },
    ],
  ] as const)('hears from %s that it was stopped, never to try again', async (tool, args) => {
    chain.revoked = true
    const { agent } = await folderAgent(true)
    const answer = await agent.call(tool, args)
    expect(answer.text).toMatch(
      /^Your person stopped this agent, so it can't book anything new, and booking again takes a new agent connected to the business\. What it already reserved or booked keeps its terms\.\n\n/,
    )
    expect(answer.text).toContain(REASON_GUIDE['agent.revoked'].next)
    expect(answer.text).not.toMatch(
      /nothing was (?:booked|reserved)|service\.unavailable|again in a little while/,
    )
    expect(answer.structured.nextStep).toMatchObject({ code: 'agent.revoked' })
  })
})

describe('an order or a thread its person stopped the agent in the middle of', () => {
  const ended = (status: string) =>
    ({
      ok: false,
      reason: 'agent.revoked',
      turn: null,
      order: { status },
      money: status === 'reserved' ? { at: 'on_lock', state: 'reserved' } : NOTHING_HELD,
    }) as never

  it.each([
    ['order', outcomeSentence],
    ['thread', threadOutcomeSentence],
  ] as const)('keeps saying the %s was funded', (what, sentence) => {
    const { text } = refusedAnswer(
      { text: `Order ab. ${sentence(ended('reserved'))}`, structured: {}, isError: true },
      'agent.revoked',
    )
    expect(text).toMatch(
      new RegExp(
        `^Order ab\\. The ${what} stopped after it was funded, .+ Your person stopped this`,
      ),
    )
    expect(text).toContain('What it already reserved or booked keeps its terms.')
    expect(text).not.toMatch(/nothing was (?:booked|reserved)/)
    expect(text).toContain(REASON_GUIDE['agent.revoked'].next)
    // One that ended with nothing reserved hears that the agent was stopped, and no more.
    const none = withNextStep(sentence(ended('closed')), 'agent.revoked')
    expect(none).toMatch(/^Your person stopped this agent, /)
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
