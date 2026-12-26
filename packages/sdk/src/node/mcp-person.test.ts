import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keychainSignatureCheck } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type AskedChain, quotedOrder, REQUEST } from '../test/asked-order.js'
import { LOCK } from '../test/sandbox-business.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/** The MCP server's words and steps for an order the mandate hands to a person. */
const chain = vi.hoisted((): AskedChain => ({ witness: null, onLock: null, profile: null }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ chain: { id: 42431 }, readContract: async () => LOCK }),
}))
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => keychainSignatureCheck(() => false),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () => ({ active: true, expiry: null, witness: chain.witness }),
}))
vi.mock('../sandbox/mailbox-context.js', async (original) => {
  const real = await original<typeof import('../sandbox/mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => chain.onLock,
      supplierProfile: async () => chain.profile,
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')

/** The server on a folder that holds the agent and its quoted order. */
async function serverAsking() {
  const w = await quotedOrder(chain)
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-person-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  for (const item of ['agent', 'services', 'purchases'] as const) {
    const text = await w.store.read(item)
    if (text !== null) await store.write(item, text)
  }
  return { ...w, server: mcpAgent(dir, { fetch: w.fetch, pollEvery: 1, orderWait: 5_000 }) }
}

beforeEach(() => {
  chain.onLock = null
})

describe('an order a person decides, through the MCP server', () => {
  it('answers with the link at once, then books by itself once they approve', async () => {
    const w = await serverAsking()
    const told = await w.server.call('order', { order: w.orderId })
    expect(told.isError).toBe(false)
    // The person reads the link before anything else, and nothing says it's booked.
    expect(told.text).toMatch(
      /^Send your person this link, where they approve with their passkey: /,
    )
    expect(told.text).toContain('Nothing is booked yet.')
    expect(told.text).toContain('Your agent books it by itself once they approve')
    expect(told.text).not.toMatch(/confirm_booking|verified|—/)
    expect(told.structured).toMatchObject({
      seeingThrough: true,
      ended: null,
      approval: { request: REQUEST, state: 'waiting', opened: false },
    })
    expect(w.seen.reserves).toEqual([])

    w.decide('approved')
    // No tool confirms it. The server funds what they approved, and the next read says so.
    await vi.waitFor(() => expect(w.seen.reserves).toHaveLength(1))
    const after = await w.server.call('order', { order: w.orderId })
    expect(after.structured).toMatchObject({ ended: 'accepted' })
    expect(after.structured).not.toHaveProperty('approval')
    expect(w.seen.asks).toHaveLength(1)
  })

  it('says nothing was reserved when they decline, with no reason code to act on', async () => {
    const w = await serverAsking()
    await w.server.call('order', { order: w.orderId })
    w.decide('declined')
    const after = await w.server.call('order', { order: w.orderId })
    expect(after.text).toContain('Your person declined this booking, so nothing was reserved.')
    expect(after.text).not.toContain('approval.human_required')
    expect(w.seen.reserves).toEqual([])
  })

  it('carries the order on from confirm_booking with the request, for a server that restarted', async () => {
    const w = await serverAsking()
    const told = await w.server.call('confirm_booking', { request: REQUEST }).catch((e) => e)
    // Nobody was asked yet, so there's no request to carry on.
    expect(told.isError).toBe(true)
    await w.server.call('order', { order: w.orderId })
    w.decide('approved')
    const after = await w.server.call('confirm_booking', { request: REQUEST })
    expect(after.structured).toMatchObject({ order: w.orderId, ended: 'accepted' })
    expect(w.seen.reserves).toHaveLength(1)
  })
})
