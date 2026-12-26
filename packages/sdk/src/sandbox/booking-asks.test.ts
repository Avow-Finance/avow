import {
  API_PATHS,
  bookingApprovalExpiry,
  bookingApprovalOf,
  digestOf,
  dollars,
  isKeySignature,
  keychainSignatureCheck,
  MESSAGE_VERSIONS,
  parseApprovalAsk,
  parseApprovalRequest,
  parseServiceOrder,
  parseSignedAgreement,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  termsAgreementTypedData,
  toWire,
} from '@avow-finance/spec'
import { type Hex, zeroHash } from 'viem'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK } from '../test/sandbox-business.js'
import type { AskedChange } from './requests.js'
import { loadAgentItem } from './store.js'
import { loadSupplierItem } from './supplier-key.js'

/**
 * An order from a seller's agent that the buyer's mandate hands to a person. The mandate check, the
 * signatures and the ask are the SDK's own. Avow and the chain are stood in for, and Avow's reserve
 * check answers as though the reserve landed, so a test reads what was asked of it.
 */
const chain = vi.hoisted(() => ({
  witness: null as `0x${string}` | null,
  onLock: null as { state: string } | null,
  profile: null as unknown,
}))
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

const { sandboxServices } = await import('./services.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const HOUR = 3600n
const REQUEST = 'c0'.repeat(16)

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
} as const

/** Two units at $50, whose $50 reserve is above the $40 the buyer's agent may reserve by itself. */
async function quotedOrder(caps?: { perCommitment: bigint; atOnce: bigint }) {
  const buyer = await folderWithAgent(BUYER, {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
    approvalRule: { kind: 'above', amount: dollars(40) },
    ...(caps ? { caps } : {}),
  })
  const seller = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  const item = await loadAgentItem(buyer.store)
  if (!item) throw new Error('no agent')
  chain.witness = item.mandateHash
  chain.profile = (await loadSupplierItem(seller.store))?.profile

  const seen = { asks: [] as unknown[], reserves: [] as Record<string, unknown>[] }
  /** What Avow holds as the basis of an ask, and why it refuses one, when it does. */
  const avow = { mandate: item.mandateHash as Hex, refuses: null as string | null }
  let request: Record<string, unknown> = {}
  let quote: unknown = null
  let status = 'requested'
  let asked: Record<string, unknown> | null = null
  const order = () => ({
    ...request,
    buyer: {
      businessId: BUYER,
      account: item.business.account,
      lock: LOCK,
      chainId: deployment.chainId,
      mandateHash: item.mandateHash,
    },
    requestedAt: '1800000000',
    status,
    ...(status === 'requested' ? {} : { quote }),
    ...(status === 'accepted'
      ? {
          reserve: { fundedIn: null, amount: String(dollars(50)), acceptBy: '1900000000' },
          acceptedIn: zeroHash.replace('00', 'bb'),
        }
      : {}),
  })
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    const raw = init?.body
    const body = raw
      ? JSON.parse(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as Uint8Array))
      : {}
    if (path === SANDBOX_PATHS.serviceOrders) {
      request = body
      return json(order())
    }
    if (path.endsWith('/quote')) {
      quote = body
      status = 'quoted'
      return json(order())
    }
    if (path === API_PATHS.reserveApprovals) {
      seen.reserves.push(body)
      chain.onLock = { state: 'reserved' }
      return json({ ok: false, decisionId: 'dec_1', reason: 'message.replayed' })
    }
    if (path.endsWith('/reserved')) {
      status = 'accepted'
      return json(order())
    }
    if (path === SANDBOX_PATHS.approvalRequests) {
      seen.asks.push(body)
      if (avow.refuses) return json({ error: { reason: avow.refuses, message: 'No' } }, 403)
      const now = BigInt(Math.floor(Date.now() / 1000))
      asked = {
        id: REQUEST,
        kind: 'booking',
        businessId: BUYER,
        agentKey: Account.fromSecp256k1(item.agentKey, { access: item.business.account })
          .accessKeyAddress,
        terms: body.terms,
        reason: body.reason,
        basis: { mandate: avow.mandate },
        requestedAt: now.toString(),
        expiresAt: (now + 100n).toString(),
        status: { state: 'waiting' },
        humanApproval: null,
      }
      return json(asked, 201)
    }
    if (path === SANDBOX_PATHS.approvalRequest(REQUEST) && asked) return json(asked)
    if (path === SANDBOX_PATHS.agentMandates || path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    if (path.startsWith(SANDBOX_PATHS.serviceOrders)) return json(order())
    return json({ error: { reason: 'request.invalid', message: `No route ${path}` } }, 404)
  }) as typeof globalThis.fetch

  const buying = await sandboxServices({ store: buyer.store, fetch })
  const selling = await sandboxServices({ store: seller.store, fetch })
  const { version } = await selling.publish(draft)
  const placed = await buying.order({ offer: version, quantity: 2 })
  const waiting = parseServiceOrder(order())
  if (!waiting) throw new Error("the mailbox's order didn't parse")
  await selling.sell(waiting)

  return {
    buying,
    orderId: placed.orderId,
    commitmentId: placed.commitmentId,
    item,
    seen,
    avow,
    /** The administrator's answer, as Avow then holds it on the request. */
    decide(state: 'approved' | 'declined') {
      const read = parseApprovalRequest(asked)
      if (!read.ok || read.value.kind !== 'booking') throw new Error('nothing to decide')
      const at = BigInt(Math.floor(Date.now() / 1000))
      asked = { ...asked, status: { state, at: at.toString() } }
      if (state === 'declined') return
      const message = bookingApprovalOf(read.value, bookingApprovalExpiry(read.value, at))
      asked.humanApproval = toWire({
        type: 'HumanApproval',
        schemaVersion: MESSAGE_VERSIONS.HumanApproval,
        chainId: domain.chainId,
        lock: domain.verifyingContract,
        message,
        signature: `0x${'ab'.repeat(65)}`,
      })
    },
  }
}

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
