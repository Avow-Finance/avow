import { zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { approvalTermsHash, parseApprovalRequest } from './approval-request.js'
import type { GpuReservationTerms } from './gpu-reservation.js'
import { gpuGoods, purchaseAskJson, purchaseTextKey, setupPurchaseAsk } from './purchase.js'
import {
  type SetupRequest,
  setupApprovalDigest,
  setupApprovalJson,
  setupBookingApprovalDigest,
} from './setup-approval.js'
import { type SetupBooking, setupBookingApprovalOf } from './setup-booking.js'
import {
  joinBuysBeside,
  NOTHING_BOUGHT,
  type SetupJoin,
  type SetupJoinApproved,
  setupCanJoin,
  setupJoinApprovedHash,
  setupJoinApprovedJson,
  setupJoinBookingProblem,
  setupJoinCompletionJson,
  setupJoinDigest,
  setupJoinHeard,
  setupJoinJson,
  setupJoinProblem,
} from './setup-join.js'
import { NO_SETUP_CEILINGS, SETUP_LIFETIME, type SetupTerms } from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import { DOMAIN, demoRequest, id, NOW, SALT } from './test-helpers.js'
import { toWire } from './wire.js'

const AGENT = '0x00000000000000000000000000000000000a9e17' as const
const ACCOUNT = '0x0000000000000000000000000000000000acc017' as const
const SELLER = '0x0000000000000000000000000000000000005e11' as const
const business = { businessId: 'sandbox-acme', account: ACCOUNT, legalName: 'Acme Robotics' }

const reserve = demoRequest(AGENT)
const booking: SetupBooking = {
  supplier: reserve.supplier,
  payee: reserve.payee,
  category: reserve.category,
  commitmentId: reserve.commitmentId,
  salt: SALT,
  terms: reserve.terms,
  termsHash: termsHash(reserve.terms, SALT),
  reserve: enforceableTerms(reserve.terms).reserve,
}
const buyer = {
  suppliers: [booking.supplier],
  capPerCommitment: booking.reserve,
  capOpenReserves: booking.reserve,
  pricePeriodLimit: null,
  expiry: enforceableTerms(reserve.terms).releaseDate + 86_400n,
}
const terms: SetupTerms = {
  business: {},
  label: 'Research agent',
  chainId: 42431,
  buyer,
  seller: null,
  reasons: {
    buyer: {
      suppliers: 'The task books from this seller',
      capPerCommitment: 'One booking',
      capOpenReserves: 'One booking',
      expiry: 'Until the reserve is released',
    },
    seller: null,
  },
  booking,
}
const request: SetupRequest = {
  id: 'cd'.repeat(16),
  kind: 'setup',
  businessId: null,
  agentKey: AGENT,
  terms,
  reason: 'new_business',
  basis: { mandate: null },
  requestedAt: NOW,
  expiresAt: NOW + SETUP_LIFETIME,
  status: { state: 'waiting' },
}
const approved: SetupJoinApproved = { buyer, booking, allowed: { kind: 'once' } }
const boundBooking = setupBookingApprovalOf(
  { requestId: request.id, booking, mandateHash: id('mandate') },
  NOW + 240n,
)
const join: SetupJoin = {
  requestId: `0x${request.id}`,
  agentKey: AGENT,
  account: ACCOUNT,
  businessId: business.businessId,
  legalName: business.legalName,
  proposal: approvalTermsHash(request),
  approved: setupJoinApprovedHash(approved),
  buyerMandate: id('mandate'),
  bookingApproval: setupBookingApprovalDigest(boundBooking, DOMAIN),
  supplier: SELLER,
  supplierChanges: 1n,
  restoresSupplier: false,
  boughtBefore: NOTHING_BOUGHT,
  session: id('session'),
  expiry: NOW + 240n,
}
const at = { business, now: NOW, ceilings: NO_SETUP_CEILINGS }
const problem = (change: Partial<SetupJoin>) =>
  setupJoinProblem(request, { ...join, ...change }, approved, at)

describe('a join', () => {
  it('allows the one booking a setup proposed, for the business that signed it', () => {
    expect(setupJoinProblem(request, join, approved, at)).toBeNull()
  })

  it.each([
    ['another request', { requestId: `0x${'ef'.repeat(16)}` as const }],
    ["another agent's key", { agentKey: SELLER }],
    ['another account', { account: SELLER }],
    ['another business', { businessId: 'sandbox-other' }],
    ['another name for the business', { legalName: 'Acme' }],
    ['a proposal refreshed since', { proposal: id('earlier') }],
    ['other limits', { approved: id('other') }],
  ])('is refused when it names %s', (_, change) => {
    expect(problem(change)?.code).toBe('setup.approval_mismatch')
  })

  it('is refused for a booking the agent never proposed', () => {
    const other = { ...approved, booking: { ...booking, commitmentId: id('other') } }
    const named = { ...join, approved: setupJoinApprovedHash(other) }
    expect(setupJoinProblem(request, named, other, at)?.code).toBe('setup.approval_mismatch')
  })

  it('is refused for a mandate wider than the booking', () => {
    const wider = { ...approved, buyer: { ...buyer, capOpenReserves: booking.reserve * 2n } }
    const named = { ...join, approved: setupJoinApprovedHash(wider) }
    expect(setupJoinProblem(request, named, wider, at)?.code).toBe('setup.terms_invalid')
  })

  it('is refused for a price to ask above, which one allowed booking has no use for', () => {
    const asks = { ...approved, buyer: { ...buyer, approvalAbovePrice: 1n } }
    const named = { ...join, approved: setupJoinApprovedHash(asks) }
    const reads = { ...request, terms: { ...terms, readsMandateVersions: ['5'] } }
    const proposal = approvalTermsHash(reads)
    for (const [asked, m] of [
      [request, named],
      [reads, { ...named, proposal }],
    ] as const) {
      expect(setupJoinProblem(asked, m, asks, at)).not.toBeNull()
    }
  })

  it('never books a business with itself', () => {
    const self = { ...business, businessId: booking.supplier }
    const named = { ...join, businessId: booking.supplier }
    expect(setupJoinProblem(request, named, approved, { ...at, business: self })?.detail).toMatch(
      /itself/,
    )
  })

  it('is only for a setup that books and sells nothing', () => {
    const { booking: _, ...plain } = terms
    expect(setupCanJoin(request)).toBe(true)
    expect(setupCanJoin({ terms: plain })).toBe(false)
    expect(setupJoinProblem({ ...request, terms: plain }, join, approved, at)).not.toBeNull()
  })

  it('has no place for a budget', () => {
    const budget = { kind: 'budget', amount: '1', weeklyTotal: '3' }
    const read = (allowed: unknown) =>
      setupJoinApprovedJson.safeParse({ ...(toWire(approved) as object), allowed }).success
    expect(read({ kind: 'once' })).toBe(true)
    expect(read(budget)).toBe(false)
  })

  it("names each hash, so none can stand for a mandate or a booking that isn't there", () => {
    const read = (change: object) =>
      setupJoinJson.safeParse({ ...(toWire(join) as object), ...change }).success
    expect(read({})).toBe(true)
    for (const field of ['buyerMandate', 'bookingApproval', 'session']) {
      expect(read({ [field]: zeroHash })).toBe(false)
    }
  })
})

describe("a join's digest", () => {
  it('stays where it is, so no later change moves what a passkey signed', () => {
    const fixed = { ...join, proposal: id('proposal'), approved: id('approved') }
    expect(
      setupJoinDigest({ ...fixed, bookingApproval: id('booking approval') }, DOMAIN),
    ).toMatchInlineSnapshot(`"0x2fb490ff982b2702f2cccb2d2cf16fa0906f39783b2999cd60ea5d1b9b504242"`)
  })

  it('moves with every field it names', () => {
    const changes: { [K in keyof SetupJoin]: SetupJoin[K] } = {
      requestId: `0x${'ef'.repeat(16)}`,
      agentKey: SELLER,
      account: SELLER,
      businessId: 'sandbox-other',
      legalName: 'Other',
      proposal: id('x'),
      approved: id('x'),
      buyerMandate: id('x'),
      bookingApproval: id('x'),
      supplier: ACCOUNT,
      supplierChanges: 2n,
      restoresSupplier: true,
      boughtBefore: `0x${'ab'.repeat(16)}`,
      session: id('x'),
      expiry: NOW + 241n,
    }
    const digests = Object.entries(changes).map(([field, value]) =>
      setupJoinDigest({ ...join, [field]: value }, DOMAIN),
    )
    expect(new Set([setupJoinDigest(join, DOMAIN), ...digests]).size).toBe(digests.length + 1)
  })

  it("is never a new business's approval, and neither reads as the other", () => {
    const setup = {
      requestId: join.requestId,
      agentKey: AGENT,
      account: ACCOUNT,
      legalName: join.legalName,
      country: 'JP',
      proposal: join.proposal,
      basis: id('basis'),
      approved: join.approved,
      buyerMandate: join.buyerMandate,
      sellerMandate: zeroHash,
      challenge: id('challenge'),
      session: join.session,
      expiry: join.expiry,
      bookingApproval: join.bookingApproval,
    }
    expect(setupApprovalDigest(setup, DOMAIN)).not.toBe(setupJoinDigest(join, DOMAIN))
    expect(setupApprovalJson.safeParse(toWire(join)).success).toBe(false)
    expect(setupJoinJson.safeParse(toWire(setup)).success).toBe(false)
  })
})

describe("a join's booking approval", () => {
  const c = { join, approved, boundBooking }
  const where = { requestId: request.id, domain: DOMAIN, now: NOW }

  it('is the one the join binds, until it expires', () => {
    expect(setupJoinBookingProblem(c, where)).toBeNull()
    expect(setupJoinBookingProblem(c, { ...where, now: NOW + 240n })).not.toBeNull()
  })

  it('is refused when the join binds another, or it names another mandate', () => {
    const unbound = { ...c, join: { ...join, bookingApproval: id('other') } }
    expect(setupJoinBookingProblem(unbound, where)?.detail).toMatch(/binds another/)
    const mandate = { ...c, join: { ...join, buyerMandate: id('other') } }
    expect(setupJoinBookingProblem(mandate, where)).not.toBeNull()
  })
})

describe("a join's completion", () => {
  it('takes the transaction as its proof and never a signature alone', () => {
    const proof = setupJoinCompletionJson.shape.proof
    expect(proof.safeParse({ kind: 'transaction', transaction: '0x76' }).success).toBe(true)
    expect(proof.safeParse({ kind: 'signature', signature: '0x76' }).success).toBe(false)
  })
})

describe('a setup that joined', () => {
  it('says so only once it is active', () => {
    const active = {
      ...request,
      businessId: business.businessId,
      status: { state: 'active', at: NOW, transaction: id('transaction') },
      joined: true,
    }
    expect(parseApprovalRequest(toWire(active)).ok).toBe(true)
    expect(parseApprovalRequest(toWire({ ...request, joined: true })).ok).toBe(false)
  })

  it('is told only to an SDK that asks to hear it', () => {
    expect(setupJoinHeard('booking')).toBe(true)
    expect(setupJoinHeard(undefined)).toBe(false)
  })
})

describe("the person's answers in a join", () => {
  const digest = (change: Partial<SetupJoin>) => setupJoinDigest({ ...join, ...change }, DOMAIN)
  const purchase = `0x${'ab'.repeat(16)}` as const

  it('are signed, so another answer is another approval', () => {
    const said = [{}, { restoresSupplier: true }, { boughtBefore: purchase }].map(digest)
    expect(new Set(said).size).toBe(3)
  })

  it('name the purchase to buy another beside, or none', () => {
    expect(joinBuysBeside(join)).toBeNull()
    expect(joinBuysBeside({ boughtBefore: purchase })).toBe('ab'.repeat(16))
  })

  it('are never left out', () => {
    for (const field of ['restoresSupplier', 'boughtBefore']) {
      const { [field]: _, ...rest } = toWire(join) as Record<string, unknown>
      expect(setupJoinJson.safeParse(rest).success).toBe(false)
    }
  })
})

describe('what a setup booking buys', () => {
  it('is its goods with the words it was asked in, as the agent opens its purchase', () => {
    const { subject } = reserve.terms as GpuReservationTerms
    const asked = { what: 'H100 hours', words: 'Eight H100s tonight' }
    const ask = setupPurchaseAsk(booking, asked)
    expect(ask).toEqual({
      ...gpuGoods(booking.supplier, reserve.terms as GpuReservationTerms),
      words: 'H100 hours',
      asked: purchaseTextKey('Eight H100s tonight'),
      startsAt: subject.windowStart,
      place: null,
    })
    expect(purchaseAskJson.safeParse(toWire(ask)).success).toBe(true)
    expect(setupPurchaseAsk(booking, undefined)).toMatchObject({ words: null, asked: null })
  })
})
