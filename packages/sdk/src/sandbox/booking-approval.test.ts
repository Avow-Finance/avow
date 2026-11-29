import {
  API_PATHS,
  bookingApprovalExpiry,
  bookingApprovalOf,
  computeOfferTerms,
  demoComputeOffers,
  digestOf,
  MESSAGE_VERSIONS,
  parseApprovalAsk,
  parseApprovalRequest,
  SANDBOX_PATHS,
  SUPPLIER_ADAPTER_PATHS,
  termsAgreementTypedData,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK, supplier } from '../test/sandbox-business.js'
import { waitingBooking } from './waiting-bookings.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
  }),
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
    reserves: [] as Record<string, unknown>[],
    /** The mandate the agent holds, which Avow names as the basis of each ask. */
    mandate: `0x${'33'.repeat(32)}` as Hex,
  }
  let kept: Record<string, unknown> | null = null as Record<string, unknown> | null
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const raw = init?.body
    const text =
      typeof raw === 'string' ? raw : raw ? new TextDecoder().decode(raw as Uint8Array) : ''
    const body = text ? JSON.parse(text) : null
    if (url.pathname === '/config.json') return json(wire(deployment))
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
      return json({ ok: false, decisionId: 'dec_1', reason: 'approval.human_invalid' })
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
  return { fetch, seen, approve }
}

async function agentAsking(fetch: typeof globalThis.fetch) {
  const { store } = await folderWithAgent('sandbox-buyer', {
    suppliers: [supplier.id],
    categories: ['compute'],
    approvalRule: { kind: 'always' },
  })
  return { store, agent: await sandboxAgent({ store, fetch }) }
}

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
    const text = (await store.read('bookings')) ?? ''
    expect(text).not.toMatch(/privateKey|agentKey/i)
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
})
