import {
  digestOf,
  dollars,
  isKeySignature,
  keychainSignatureCheck,
  parseApprovalAsk,
  parseSignedAgreement,
  SERVICE_CATEGORY,
  termsAgreementTypedData,
} from '@avow-finance/spec'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { type AskedChain, quotedOrder as orderOn, REQUEST, SELLER } from '../test/asked-order.js'
import { domain, LOCK } from '../test/sandbox-business.js'
import type { AskedChange } from './requests.js'

/**
 * An order from a seller's agent that the buyer's mandate hands to a person. The mandate check, the
 * signatures and the ask are the SDK's own. Avow and the chain are stood in for, and Avow's reserve
 * check answers as though the reserve landed, so a test reads what was asked of it.
 */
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
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => chain.onLock,
      supplierProfile: async () => chain.profile,
    }),
  }
})

const quotedOrder = (caps?: Parameters<typeof orderOn>[1], askAbove?: bigint) =>
  orderOn(chain, caps, askAbove)

beforeEach(() => {
  chain.onLock = null
})

describe('an order the mandate hands to a person', () => {
  it('asks about exactly the quoted booking, waits, and funds it once they approve', async () => {
    const w = await quotedOrder()
    const steps: string[] = []
    const links: string[] = []
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        steps.push(s.step)
        if (s.step !== 'asked') return
        links.push(s.asked.link)
        // Avow is asked for no reserve until the person decided.
        expect(w.seen.reserves).toEqual([])
        w.decide('approved')
      },
    })
    expect(outcome.ok).toBe(true)
    expect(steps).toEqual(['ordered', 'quoted', 'asked', 'reserved', 'accepted'])
    expect(links).toEqual([expect.stringContaining(REQUEST)])

    expect(w.seen.asks).toHaveLength(1)
    const ask = parseApprovalAsk(w.seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking') throw new Error('no booking ask')
    expect(ask.value.terms).toMatchObject({
      supplier: SELLER,
      commitmentId: w.commitmentId,
      category: SERVICE_CATEGORY,
      reserve: dollars(50),
    })
    // Both sides signed the agreement it carries, the buyer with its agent's own key.
    const signed = parseSignedAgreement(ask.value.agreement, {
      chainId: domain.chainId,
      lock: LOCK,
    })
    if (!signed.ok) throw new Error(signed.reason)
    const digest = digestOf(termsAgreementTypedData(signed.value.message, domain))
    const key = Account.fromSecp256k1(w.item.agentKey, { access: w.item.business.account })
    expect(isKeySignature(digest, signed.value.buyerSignature, key.accessKeyAddress)).toBe(true)

    // The reserve goes to Avow once, with the approval of this one request.
    expect(w.seen.reserves).toHaveLength(1)
    const sent = w.seen.reserves[0] as { humanApproval?: { message: { nonce: string } } }
    expect(BigInt(sent.humanApproval?.message.nonce ?? '0')).toBe(BigInt(`0x${REQUEST}`))
  })

  it('asks above a price, and books by itself at exactly that price', async () => {
    // The order is priced at $100 and reserves $50.
    const asks = await quotedOrder(undefined, dollars(100) - 1n)
    const asked = await asks.buying.buy({
      resume: asks.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && asks.decide('approved'),
    })
    expect(asked.ok).toBe(true)
    expect(asks.seen.asks).toHaveLength(1)
    expect(asks.seen.reserves[0]).toHaveProperty('humanApproval')

    chain.onLock = null
    const alone = await quotedOrder(undefined, dollars(100))
    expect((await alone.buying.buy({ resume: alone.orderId, pollEvery: 1 })).ok).toBe(true)
    expect(alone.seen.asks).toEqual([])
    expect(alone.seen.reserves[0]).not.toHaveProperty('humanApproval')
  })

  it('reserves nothing when they decline, and ends the order', async () => {
    const w = await quotedOrder()
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('declined'),
    })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'approval.human_required',
      asked: { request: { status: { state: 'declined' } } },
    })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
  })

  it('keeps the order when it stops waiting, and carries the same ask on afterwards', async () => {
    const w = await quotedOrder()
    const stop = new AbortController()
    const stopped = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      signal: stop.signal,
      onStep: (s) => s.step === 'asked' && stop.abort(new Error('Stopped')),
    })
    await expect(stopped).rejects.toThrow('Stopped')
    expect((await w.buying.unfinished()).map((r) => r.orderId)).toEqual([w.orderId])

    // They approve while nothing runs, and the next run funds it without asking again.
    w.decide('approved')
    const again: AskedChange[] = []
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && again.push(s.asked),
    })
    expect(outcome.ok).toBe(true)
    expect(again).toEqual([])
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('asks nobody about a booking past a limit, which no approval lifts', async () => {
    const w = await quotedOrder({ perCommitment: dollars(45), atOnce: dollars(45) })
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'mandate.over_commitment_cap' })
    expect(outcome).not.toHaveProperty('asked')
    expect(w.seen.asks).toEqual([])
    expect(w.seen.reserves).toEqual([])
  })

  it('funds nothing on an approval given under another mandate than the one it holds', async () => {
    const w = await quotedOrder()
    w.avow.mandate = `0x${'77'.repeat(32)}`
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('approved'),
    })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval.human_required' })
    expect(w.seen.reserves).toEqual([])
  })

  it("ends with Avow's own reason when the business lets its agents ask about no booking", async () => {
    const w = await quotedOrder()
    w.avow.refuses = 'approval_request.kind_not_allowed'
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval_request.kind_not_allowed' })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
  })
})
