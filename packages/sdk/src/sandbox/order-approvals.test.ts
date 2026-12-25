import {
  type ApprovalRequest,
  bookingApprovalOf,
  serviceOfferTerms,
  termsHash,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PreparedBooking } from '../agent.js'
import { AvowApiError } from '../http.js'
import { AwaitingAdministrator } from './agent.js'
import type { AskedChange } from './requests.js'
import { memoryStore } from './store.js'

const NOW = 1_800_000_000n
const REQUEST = 'ab'.repeat(16)
const MANDATE: Hex = `0x${'3a'.repeat(32)}`
const COMMITMENT: Hex = `0x${'cd'.repeat(32)}`
const asks: unknown[] = []
let refuses: Error | null = null
let standing: Partial<ApprovalRequest> & { status: ApprovalRequest['status'] }

vi.mock('./requests.js', async (original) => ({
  ...(await original<typeof import('./requests.js')>()),
  askForChange: async (_c: unknown, ask: unknown): Promise<AskedChange> => {
    if (refuses) throw refuses
    asks.push(ask)
    return { request: { id: REQUEST, ...standing } as ApprovalRequest, link: 'https://review.test' }
  },
  readOwnRequest: async (): Promise<AskedChange> => ({
    request: { id: REQUEST, ...standing } as ApprovalRequest,
    link: 'https://review.test',
  }),
}))
const { orderApprovals } = await import('./order-approvals.js')

const offer = {
  supplier: 'sandbox-seller',
  item: { name: 'Transcript', summary: 'One hour of audio' },
  currency: 'USD',
  unitPrice: 50_000_000n,
  rules: {
    evidence: 'The transcript is delivered',
    leadTime: 86_400n,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 7_200n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 604_800n },
  },
} as const
const salt: Hex = `0x${'11'.repeat(32)}`
const terms = serviceOfferTerms(offer, 1, NOW, {
  arbiter: '0x000000000000000000000000000000000000a4b1',
  day90SupplierShareBps: 5000,
})
const prepared = {
  supplier: { businessId: 'sandbox-seller', payee: '0x000000000000000000000000000000000000beef' },
  category: 'service',
  terms,
  salt,
  agreement: {
    message: { commitmentId: COMMITMENT, termsHash: termsHash(terms, salt), expiry: NOW + 300n },
  },
} as unknown as PreparedBooking

let store = memoryStore()
const prepare = vi.fn(async () => ({ ok: true as const, prepared, needsPerson: true }))
const decide = (now = NOW) =>
  orderApprovals(store, {} as never, () => now).decide({
    commitmentId: COMMITMENT,
    mandateHash: MANDATE,
    prepare,
  })
/** The request once it holds the person's approval of exactly this booking. */
const approved = () => {
  const source = {
    id: REQUEST,
    basis: { mandate: MANDATE },
    terms: {
      supplier: 'sandbox-seller',
      payee: prepared.supplier.payee,
      category: 'service',
      commitmentId: COMMITMENT,
      salt,
      terms,
      termsHash: prepared.agreement.message.termsHash,
      reserve: terms.backing.amount,
      agreementExpiry: NOW + 300n,
    },
  }
  return {
    ...source,
    kind: 'booking',
    status: { state: 'approved', at: NOW },
    humanApproval: { message: bookingApprovalOf(source, NOW + 200n), signature: '0x01' },
  } as unknown as typeof standing
}

beforeEach(() => {
  asks.length = 0
  refuses = null
  standing = { status: { state: 'waiting' } }
  store = memoryStore()
  prepare.mockClear()
})

describe('an order the mandate hands to a person', () => {
  it('is asked about once, with its exact terms, and waits', async () => {
    await expect(decide()).rejects.toBeInstanceOf(AwaitingAdministrator)
    await expect(decide()).rejects.toBeInstanceOf(AwaitingAdministrator)
    expect(asks).toHaveLength(1)
    expect(prepare).toHaveBeenCalledTimes(1)
    expect(asks[0]).toMatchObject({
      kind: 'booking',
      reason: 'booking_needs_person',
      terms: { commitmentId: COMMITMENT, terms, reserve: terms.backing.amount },
    })
  })

  it('gives the approval back once the person approved it, and none under another mandate', async () => {
    await decide().catch(() => {})
    standing = approved()
    expect(await decide()).toMatchObject({ ok: true, humanApproval: { signature: '0x01' } })
    standing = { ...approved(), basis: { mandate: `0x${'4b'.repeat(32)}` } } as typeof standing
    expect((await decide()).ok).toBe(false)
  })

  it.each([
    [{ state: 'declined', at: NOW }, 'approval.human_required'],
    [{ state: 'expired', approvedAt: null }, 'approval_request.expired'],
    [{ state: 'stale', at: NOW }, 'approval_request.stale'],
  ] as const)('ends with nothing funded when its request ended, $1', async (status, reason) => {
    await decide().catch(() => {})
    standing = { status }
    expect(await decide()).toEqual({ ok: false, reason })
  })

  it("waits on the lock once the person's passkey sent the reserve itself", async () => {
    await decide().catch(() => {})
    standing = { status: { state: 'active', at: NOW, transaction: `0x${'f0'.repeat(32)}` } }
    await expect(decide()).rejects.toBeInstanceOf(AwaitingAdministrator)
  })

  it('says why Avow takes no ask, and throws when Avow could not be reached', async () => {
    refuses = new AvowApiError('No', {
      status: 403,
      reason: 'approval_request.kind_not_allowed',
      requestId: `0x${'01'.repeat(32)}`,
      definite: true,
    })
    expect(await decide()).toEqual({ ok: false, reason: 'approval_request.kind_not_allowed' })
    refuses = new Error('offline')
    await expect(decide()).rejects.toThrow('offline')
  })

  it('asks nobody about a quote its own checks refuse', async () => {
    prepare.mockResolvedValueOnce({ ok: false, reason: 'mandate.over_commitment_cap' } as never)
    expect(await decide()).toEqual({ ok: false, reason: 'mandate.over_commitment_cap' })
    expect(asks).toEqual([])
  })
})
