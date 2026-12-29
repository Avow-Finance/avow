import {
  API_PATHS,
  type ApprovalRule,
  bookingApprovalExpiry,
  bookingApprovalOf,
  computeOfferTerms,
  demoComputeOffers,
  digestOf,
  keychainSignatureCheck,
  MESSAGE_VERSIONS,
  parseApprovalAsk,
  parseApprovalRequest,
  SANDBOX_PATHS,
  type SameItemAsk,
  SUPPLIER_ADAPTER_PATHS,
  termsAgreementTypedData,
  termsPrice,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK, supplier } from '../test/sandbox-business.js'
import { loadAgentItem } from './store.js'
import { waitingBooking } from './waiting-bookings.js'

// What the lock holds under the agent's mandate, what its key can still move today, the mandate
// its key carries on the chain, and the mandates Avow serves, which a test changes.
const chain = vi.hoisted(() => ({
  open: 0n,
  leftToday: 1_000_000_000n,
  witness: null as `0x${string}` | null,
  served: null as unknown,
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => chain.open,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [chain.leftToday, 0n] : LOCK,
  }),
}))
// The account's signature as the chain checks it, with no admin keys, so only the root key signs.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => keychainSignatureCheck(() => false),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () => ({ active: true, expiry: null, witness: chain.witness }),
}))

const { sandboxAgent, AwaitingAdministrator } = await import('./agent.js')

const NOW = BigInt(Math.floor(Date.now() / 1000))
const START = NOW + 86_400n
const REQUEST = 'c0'.repeat(16)

/** Terms for four GPUs from the demo's first offer, which reserve within every limit. */
const terms = computeOfferTerms(
  {
    ...demoComputeOffers({ startsAt: START, deliverBy: START + 3n * 3600n, listedAt: NOW })
      .offers[0],
    supplier: supplier.id,
    expiry: START,
  } as never,
  4,
  deployment,
)

/**
 * Avow's API and the supplier's adapter. The supplier signs every agreement, Avow keeps each ask
 * it's sent and answers with the request as it stands, and any reserve request is counted.
 */
function world() {
  const supplierKey = privateKeyToAccount(generatePrivateKey())
  const seen = {
    asks: [] as unknown[],
    purchases: [] as unknown[],
    reserves: [] as Record<string, unknown>[],
    /** The mandate the agent holds, which Avow names as the basis of each ask. */
    mandate: `0x${'33'.repeat(32)}` as Hex,
  }
  /** The commitments Avow counts toward the week, or null where it serves no count. */
  /** Why Avow says the same item asks, or undefined where it serves no such route. */
  const same = { asks: undefined as SameItemAsk | null | undefined, reads: 0 }
  /** Why Avow refuses each reserve. */
  const refuses = { reason: 'approval.human_invalid' }
  const counts = { held: null as string[] | null, asked: [] as (string | undefined)[] }
  let kept: Record<string, unknown> | null = null as Record<string, unknown> | null
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const raw = init?.body
    const text =
      typeof raw === 'string' ? raw : raw ? new TextDecoder().decode(raw as Uint8Array) : ''
    const body = text ? JSON.parse(text) : null
    if (url.pathname === '/config.json') return json(wire(deployment))
    if (url.pathname === SANDBOX_PATHS.agentMandates) {
      return chain.served
        ? json(chain.served)
        : json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    if (url.pathname === SANDBOX_PATHS.sameItem && same.asks !== undefined) {
      same.reads++
      return json(toWire({ mandateHash: seen.mandate, asks: same.asks }))
    }
    if (url.pathname === SANDBOX_PATHS.agentCount && counts.held) {
      counts.asked.push(body.excluding)
      const held = counts.held.filter((id) => id !== body.excluding)
      return json({
        mandateHash: seen.mandate,
        committedInPeriod: (termsPrice(terms) * BigInt(held.length)).toString(),
        approvedWithin: [
          { period: '86400', units: (terms.backing.amount * BigInt(held.length)).toString() },
        ],
      })
    }
    if (url.origin === supplier.url && url.pathname === SUPPLIER_ADAPTER_PATHS.profile) {
      return json(
        toWire({
          businessId: supplier.id,
          account: supplierKey.address,
          signingKey: supplierKey.address,
          payee: supplierKey.address,
        }),
      )
    }
    if (url.origin === supplier.url && url.pathname === SUPPLIER_ADAPTER_PATHS.agreements) {
      const a = body.agreement
      const agreement = { ...a, nonce: BigInt(a.nonce), expiry: BigInt(a.expiry) }
      const digest = digestOf(termsAgreementTypedData(agreement, domain))
      return json({ signature: await supplierKey.sign({ hash: digest }) })
    }
    if (url.pathname === API_PATHS.reserveApprovals) {
      seen.reserves.push(body)
      return json({ ok: false, decisionId: 'dec_1', reason: refuses.reason })
    }
    if (url.pathname === SANDBOX_PATHS.approvalRequests) {
      seen.asks.push(body)
      const ask = body as { terms: unknown; reason: string }
      kept = {
        id: REQUEST,
        kind: 'booking',
        businessId: 'sandbox-buyer',
        agentKey: url.searchParams.get('signer') ?? `0x${'11'.repeat(20)}`,
        terms: ask.terms,
        reason: ask.reason,
        basis: { mandate: seen.mandate },
        requestedAt: NOW.toString(),
        expiresAt: (NOW + 600n).toString(),
        status: { state: 'waiting' },
        humanApproval: null,
      }
      return json(kept, 201)
    }
    if (url.pathname === SANDBOX_PATHS.purchases) seen.purchases.push(body)
    if (url.pathname === SANDBOX_PATHS.approvalRequest(REQUEST) && kept) return json(kept)
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  /** The administrator approves the request, and Avow keeps their signed approval on it. */
  const approve = () => {
    const read = parseApprovalRequest(kept)
    if (!read.ok || read.value.kind !== 'booking') throw new Error('nothing to approve')
    const message = bookingApprovalOf(read.value, bookingApprovalExpiry(read.value, NOW))
    kept = {
      ...kept,
      status: { state: 'approved', at: NOW.toString() },
      humanApproval: toWire({
        type: 'HumanApproval',
        schemaVersion: MESSAGE_VERSIONS.HumanApproval,
        chainId: domain.chainId,
        lock: domain.verifyingContract,
        message,
        signature: `0x${'ab'.repeat(65)}`,
      }),
    }
  }
  return { fetch, seen, approve, counts, same, refuses }
}

async function agentAsking(
  fetch: typeof globalThis.fetch,
  period?: { amount: bigint; period: bigint },
  approvalRule: ApprovalRule = { kind: 'always' },
) {
  const { store, root } = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
    approvalRule,
    ...(period ? { period } : {}),
  })
  const item = await loadAgentItem(store)
  if (!item) throw new Error('no agent')
  chain.witness = item.mandateHash
  chain.served = null
  return { store, root, item, agent: await sandboxAgent({ store, fetch }) }
}

beforeEach(() => {
  chain.open = 0n
  chain.leftToday = 1_000_000_000n
})

describe('a booking the mandate hands to the administrator', () => {
  it('asks them about that one booking, keeps it in the folder, and asks Avow to fund nothing', async () => {
    const { fetch, seen } = world()
    const { store, agent } = await agentAsking(fetch)
    const booked = agent.bookTerms({ supplier: supplier.id, terms })
    await expect(booked).rejects.toBeInstanceOf(AwaitingAdministrator)
    const waiting = (await booked.catch((e: unknown) => e)) as InstanceType<
      typeof AwaitingAdministrator
    >
    expect(waiting.asked.request.id).toBe(REQUEST)
    expect(seen.reserves).toHaveLength(0)

    // The ask carries the exact terms and the agreement both sides signed, and nothing else.
    expect(seen.asks).toHaveLength(1)
    const ask = parseApprovalAsk(seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking') throw new Error('no booking ask')
    expect(ask.value.reason).toBe('booking_needs_person')
    expect(ask.value.terms.terms).toEqual(terms)
    expect(ask.value.terms.reserve).toBe(terms.backing.amount)

    // The folder keeps that booking under the request's id, with no key in it.
    const kept = await waitingBooking(store, domain, REQUEST)
    expect(kept?.agreement.message.commitmentId).toBe(ask.value.terms.commitmentId)
    expect(kept?.agreement.message.termsHash).toBe(ask.value.terms.termsHash)
    // Nothing in it is the agent's key, in any case.
    const text = ((await store.read('bookings')) ?? '').toLowerCase()
    const item = await loadAgentItem(store)
    expect(item?.agentKey).toMatch(/^0x[0-9a-f]{64}$/)
    expect(text).not.toContain(item?.agentKey.toLowerCase().slice(2))
  })

  it('asks about a GPU booking its price would let through when the same item says to', async () => {
    const big = { kind: 'above', amount: terms.backing.amount } as const
    const early = world()
    early.same.asks = { because: 'turned_down', at: NOW }
    const first = await agentAsking(early.fetch, undefined, big)
    await expect(first.agent.bookTerms({ supplier: supplier.id, terms })).rejects.toMatchObject({
      asked: { because: { because: 'turned_down', at: NOW } },
    })
    expect(early.seen.reserves).toHaveLength(0)
    expect(early.same.reads).toBe(1)

    // Avow can be the first to say it, and then nothing it refused is what they're asked about.
    const late = world()
    late.refuses.reason = 'approval.human_required'
    const second = await agentAsking(late.fetch, undefined, big)
    late.seen.mandate = second.agent.mandateHash
    const booked = second.agent.bookTerms({ supplier: supplier.id, terms })
    await expect(booked).rejects.toBeInstanceOf(AwaitingAdministrator)
    expect(late.seen.asks).toHaveLength(1)
    const { commitmentId } = (late.seen.asks[0] as { terms: { commitmentId: string } }).terms
    const refused = late.seen.reserves[0] as { request: { commitmentId: string } }
    expect(commitmentId).not.toBe(refused.request.commitmentId)
    late.approve()
    late.refuses.reason = 'approval.human_invalid'
    await expect(second.agent.confirmBooking(REQUEST)).rejects.toMatchObject({ layer: 'avow' })
    expect(late.seen.reserves).toHaveLength(2)

    // A mandate that never asks hears Avow's refusal and asks nobody.
    const never = world()
    never.refuses.reason = 'approval.human_required'
    const third = await agentAsking(never.fetch, undefined, { kind: 'never' })
    await expect(third.agent.bookTerms({ supplier: supplier.id, terms })).rejects.toMatchObject({
      code: 'approval.human_required',
    })
    expect(never.seen.asks).toHaveLength(0)
  })

  it('funds nothing while the request waits, or for a request this folder holds no booking for', async () => {
    const { fetch, seen } = world()
    const { agent } = await agentAsking(fetch)
    await agent.bookTerms({ supplier: supplier.id, terms }).catch(() => {})
    await expect(agent.confirmBooking(REQUEST)).rejects.toThrow(/is waiting/)
    await expect(agent.confirmBooking('d0'.repeat(16))).rejects.toThrow()
    expect(seen.reserves).toHaveLength(0)
  })

  it("funds the approved booking with the administrator's approval, once, and lets it go", async () => {
    const { fetch, seen, approve } = world()
    const { store, agent } = await agentAsking(fetch)
    seen.mandate = agent.mandateHash
    await agent.bookTerms({ supplier: supplier.id, terms }).catch(() => {})
    approve()
    // Avow refuses here, so nothing reaches the chain, and the request is to Avow what it'd fund.
    await expect(agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      code: 'approval.human_invalid',
      layer: 'avow',
    })
    expect(seen.reserves).toHaveLength(1)
    const sent = seen.reserves[0] as { humanApproval?: { message: { nonce: string } } }
    expect(BigInt(sent.humanApproval?.message.nonce ?? '0')).toBe(BigInt(`0x${REQUEST}`))
    // The approval is good once, so the booking it waited as is gone from the folder.
    expect(await waitingBooking(store, domain, REQUEST)).toBe(null)
    await expect(agent.confirmBooking(REQUEST)).rejects.toThrow(/holds no booking/)
    expect(seen.reserves).toHaveLength(1)
  })

  /** Asks about a booking, has the administrator approve it, and answers what each test needs. */
  async function approvedBooking(period?: { amount: bigint; period: bigint }) {
    const w = world()
    const asking = await agentAsking(w.fetch, period)
    w.seen.mandate = asking.agent.mandateHash
    await asking.agent.bookTerms({ supplier: supplier.id, terms }).catch(() => {})
    w.approve()
    return { ...w, ...asking }
  }

  it('names its purchase by the approved booking, so no machine makes it twice', async () => {
    const { agent, seen } = await approvedBooking()
    await agent.confirmBooking(REQUEST).catch(() => {})
    const { terms: asked } = seen.asks[0] as { terms: { commitmentId: string } }
    expect(seen.purchases).toEqual([
      expect.objectContaining({
        purchaseId: asked.commitmentId.slice(2, 34),
        commitmentId: asked.commitmentId,
        match: { by: 'id' },
      }),
    ])
  })

  it('refuses an approved booking once a mandate replaced the one it was asked under, and asks Avow nothing', async () => {
    const { agent, item, root, seen } = await approvedBooking()
    const first = item.mandate.message
    const replacement = {
      ...first,
      capOpenReserves: first.capOpenReserves + 1n,
      nonce: first.nonce + 1n,
      replaces: item.mandateHash,
    }
    const signer = accountSigner(root.address, root)
    const [current, earlier] = await Promise.all([
      signMandate(replacement, domain, signer),
      signMandate(first, domain, signer),
    ])
    chain.served = JSON.parse(JSON.stringify(toWire({ current, earlier: [earlier] })))
    await expect(agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      name: 'BookingNotCovered',
      state: 'approved',
    })
    expect(seen.reserves).toHaveLength(0)
  })

  it("funds an approved booking Avow already counts, by leaving that one out of Avow's count", async () => {
    // The week fits this booking alone, and Avow approved its reserve before the answer was lost.
    const w = await approvedBooking({ amount: termsPrice(terms), period: 7n * 86_400n })
    const { commitmentId } = (await waitingBooking(w.store, domain, REQUEST))?.agreement
      .message ?? { commitmentId: '' }
    w.counts.held = [commitmentId]
    await expect(w.agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      code: 'approval.human_invalid',
      layer: 'avow',
    })
    expect(w.seen.reserves).toHaveLength(1)
    // The check before anything is signed and the one just before Avow's both leave it out.
    expect(w.counts.asked.slice(0, 2)).toEqual([commitmentId, commitmentId])
    // Another booking in the same week is over the limit.
    const full = await approvedBooking({ amount: termsPrice(terms), period: 7n * 86_400n })
    full.counts.held = [`0x${'ee'.repeat(32)}`]
    await expect(full.agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      code: 'mandate.over_price_period_limit',
    })
    expect(full.seen.reserves).toHaveLength(0)
  })

  it('refuses an approved booking the lock or the key can no longer take, before Avow is asked', async () => {
    const shrank = await approvedBooking()
    // The lock now holds enough that this reserve would pass what the mandate lets it hold.
    chain.open = shrank.item.mandate.message.capOpenReserves - terms.backing.amount + 1n
    await expect(shrank.agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      code: 'mandate.over_open_reserves_cap',
    })
    expect(shrank.seen.reserves).toHaveLength(0)

    chain.open = 0n
    const spent = await approvedBooking()
    // The key has spent most of today's limit since the administrator approved.
    chain.leftToday = terms.backing.amount - 1n
    await expect(spent.agent.confirmBooking(REQUEST)).rejects.toMatchObject({
      code: 'keychain.over_daily_limit',
      layer: 'keychain',
    })
    expect(spent.seen.reserves).toHaveLength(0)
  })
})
