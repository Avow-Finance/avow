import { type Address, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_EXECUTION_WINDOWS,
  APPROVAL_LIFETIMES,
  type ApprovalRequest,
  approvalBasisHash,
  approvalDecisionDigest,
  approvalDecisionTypedData,
  approvalExpiresAt,
  bookingRequestCovers,
  canApprovalMove,
  parseApprovalAsk,
  parseApprovalPolicy,
  parseApprovalRequest,
  passkeyFundedIn,
} from './approval-request.js'
import {
  BOOKING_ACCEPT_MARGIN,
  BOOKING_APPROVAL_LASTS,
  type BookingTerms,
  bookingApprovalExpiry,
  bookingApprovalLapse,
  bookingApprovalOf,
  bookingDeclineHolds,
  bookingRequestIdOf,
  bookingTermsJson,
  carriesBookingApproval,
  humanApprovalFits,
} from './booking-approval.js'
import { type CommittedInPeriod, checkMandate } from './mandate.js'
import { termsPrice } from './price.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import { toTokenUnits } from './rail.js'
import { enforceableTerms, termsHash } from './terms.js'
import { DOMAIN, demoMandate, demoRequest, NOW, newKey, SALT, TOKEN } from './test-helpers.js'
import type { PaymentLimit } from './types.js'
import {
  APPROVAL_DECISION_BOOKING_VERSION,
  isSupportedMessageVersion,
  MESSAGE_VERSIONS,
} from './version.js'
import { toWire } from './wire.js'

const MANDATE = `0x${'33'.repeat(32)}` as const
// A decision on a raise as version 1 signed it before the booking kind existed.
const RAISE_DECISION_DIGEST = '0x1e8605c4552ba548ff319233e343ca7909b70ab16cc06568f8bec1df55bf5908'
const agent = newKey()
const AGENT_KEY = agent.address.toLowerCase() as Address
const request = demoRequest(AGENT_KEY)
const enforced = enforceableTerms(request.terms)
const AGREEMENT_EXPIRY = NOW + 7_200n

const booking: BookingTerms = {
  supplier: request.supplier,
  payee: request.payee,
  category: request.category,
  commitmentId: request.commitmentId,
  salt: SALT,
  terms: request.terms,
  termsHash: termsHash(request.terms, SALT),
  reserve: enforced.reserve,
  agreementExpiry: AGREEMENT_EXPIRY,
}

const asked: ApprovalRequest = {
  id: 'b0'.repeat(16),
  kind: 'booking',
  businessId: 'biz_buyer',
  agentKey: AGENT_KEY,
  terms: booking,
  reason: 'booking_needs_person',
  basis: { mandate: MANDATE },
  requestedAt: NOW,
  expiresAt: NOW + 3_600n,
  status: { state: 'waiting' },
  humanApproval: null,
}

const wire = (value: unknown) => JSON.parse(JSON.stringify(toWire(value)))

const signed = (expiry: bigint) => ({
  type: 'HumanApproval' as const,
  schemaVersion: MESSAGE_VERSIONS.HumanApproval,
  chainId: DOMAIN.chainId,
  lock: DOMAIN.verifyingContract,
  message: bookingApprovalOf(asked, expiry),
  signature: `0x${'ab'.repeat(65)}` as const,
})

describe("a booking's terms", () => {
  it('read back as written, and only when they hash to their terms hash and take their reserve', () => {
    expect(bookingTermsJson.safeParse(wire(booking)).success).toBe(true)
    const reads = (change: object) =>
      bookingTermsJson.safeParse(wire({ ...booking, ...change })).success
    expect(reads({ termsHash: `0x${'44'.repeat(32)}` })).toBe(false)
    expect(reads({ salt: `0x${'66'.repeat(32)}` })).toBe(false)
    expect(reads({ reserve: booking.reserve + 1n })).toBe(false)
    expect(reads({ reserve: 0n })).toBe(false)
    expect(reads({ note: 'Approve this' })).toBe(false)
  })
})

describe('when an approval of one booking lapses', () => {
  it("lapses at the agreement's expiry, the acceptance deadline less a margin, or an hour on", () => {
    const beforeAccept = enforced.acceptBy - BOOKING_ACCEPT_MARGIN
    expect(BOOKING_APPROVAL_LASTS).toBe(3_600n)
    expect(bookingApprovalLapse(booking)).toBe(
      AGREEMENT_EXPIRY < beforeAccept ? AGREEMENT_EXPIRY : beforeAccept,
    )
    // The agreement ends first.
    const early = { ...booking, agreementExpiry: NOW + 600n }
    expect(bookingApprovalExpiry({ terms: early }, NOW)).toBe(NOW + 600n)
    // An hour is the most it lasts.
    const late = { ...booking, agreementExpiry: enforced.acceptBy }
    expect(bookingApprovalExpiry({ terms: late }, NOW)).toBe(
      NOW + 3_600n < beforeAccept ? NOW + 3_600n : beforeAccept,
    )
    // The acceptance deadline less the margin ends first.
    const atAccept = enforced.acceptBy - BOOKING_ACCEPT_MARGIN - 60n
    expect(bookingApprovalExpiry({ terms: late }, atAccept)).toBe(beforeAccept)
  })

  it('waits for a person no longer than an approval could still be used', () => {
    expect(APPROVAL_LIFETIMES.booking).toBe(3_600n)
    expect(APPROVAL_EXECUTION_WINDOWS.booking).toBe(BOOKING_APPROVAL_LASTS)
    const ask = {
      kind: 'booking' as const,
      terms: booking,
      reason: 'booking_needs_person' as const,
    }
    const early = { ...ask, terms: { ...booking, agreementExpiry: NOW + 600n } }
    expect(approvalExpiresAt(early as never, NOW)).toBe(NOW + 600n)
    expect(approvalExpiresAt({ kind: 'raise_limit' } as never, NOW)).toBe(NOW + 86_400n)
  })
})

describe('the approval of one booking', () => {
  const expiry = bookingApprovalExpiry(asked, NOW)

  it('names the mandate, the commitment, its terms hash, supplier, payee and reserve, and the request', () => {
    expect(bookingApprovalOf(asked, expiry)).toEqual({
      mandateHash: MANDATE,
      commitmentId: booking.commitmentId,
      termsHash: booking.termsHash,
      supplier: booking.supplier,
      payee: booking.payee,
      amount: booking.reserve,
      nonce: BigInt(`0x${asked.id}`),
      expiry,
    })
  })

  it('names its request by its nonce, which reads back to the request id', () => {
    expect(bookingRequestIdOf(bookingApprovalOf(asked, expiry))).toBe(asked.id)
    expect(bookingRequestIdOf({ nonce: 1n })).toBe(`${'0'.repeat(31)}1`)
    expect(bookingRequestIdOf({ nonce: 1n << 128n })).toBe(null)
    expect(bookingRequestIdOf({ nonce: -1n })).toBe(null)
  })

  it("can't outlast the booking's agreement or its acceptance", () => {
    const lapse = bookingApprovalLapse(booking)
    expect(() => bookingApprovalOf(asked, lapse)).not.toThrow()
    expect(() => bookingApprovalOf(asked, lapse + 1n)).toThrow(RangeError)
  })

  it('is carried only when it is exactly the one built for the request, within its hour', () => {
    const built = bookingApprovalOf(asked, expiry)
    expect(carriesBookingApproval(asked, built, NOW)).toBe(true)
    for (const change of [
      { mandateHash: `0x${'44'.repeat(32)}` as const },
      { commitmentId: `0x${'44'.repeat(32)}` as const },
      { termsHash: `0x${'44'.repeat(32)}` as const },
      { supplier: 'biz_other' },
      { payee: `0x${'99'.repeat(20)}` as const },
      { amount: built.amount + 1n },
      { nonce: built.nonce + 1n },
      { expiry: bookingApprovalLapse(booking) + 1n },
    ]) {
      expect(carriesBookingApproval(asked, { ...built, ...change }, NOW)).toBe(false)
    }
    // Read once it has expired, it approves nothing.
    expect(carriesBookingApproval(asked, built, built.expiry)).toBe(false)
  })

  it('fits a booking only when it names that booking and has an hour at most left', () => {
    const built = bookingApprovalOf(asked, expiry)
    const { nonce: _n, expiry: _e, ...named } = built
    expect(humanApprovalFits(built, named, NOW)).toBe(true)
    // The payee is an address however its letters are cased, and any other address is another.
    expect(humanApprovalFits(built, { ...named, payee: getAddress(named.payee) }, NOW)).toBe(true)
    expect(humanApprovalFits(built, { ...named, payee: `0x${'99'.repeat(20)}` }, NOW)).toBe(false)
    expect(humanApprovalFits(built, { ...named, amount: named.amount - 1n }, NOW)).toBe(false)
    expect(humanApprovalFits(built, { ...named, supplier: 'biz_other' }, NOW)).toBe(false)
    // An approval signed to last longer than an hour is refused, whoever built it.
    const long = { ...built, expiry: NOW + BOOKING_APPROVAL_LASTS + 1n }
    expect(humanApprovalFits(long, named, NOW)).toBe(false)
    expect(humanApprovalFits({ ...built, expiry: NOW }, named, NOW)).toBe(false)
  })
})

describe('a person can approve only a booking within every limit', () => {
  const mandate = demoMandate(newKey().address, AGENT_KEY)
  const input = {
    mandate: { ...mandate, approvalRule: { kind: 'always' as const } },
    request,
    token: TOKEN,
    openReserves: 0n,
    committedInPeriod: 'not_counted' as CommittedInPeriod,
    sameItem: 'not_read' as const,
    beganAsBudget: false,
    revoked: false,
    now: NOW,
    profile: TESTNET_DEMO_PROFILE,
  }
  type Input = typeof input
  const price = termsPrice(request.terms)
  const m = input.mandate
  const units = toTokenUnits(enforced.reserve, TOKEN.decimals)
  const TOKEN_LIMIT = m.paymentLimits[0] as PaymentLimit

  it('hands a booking within every limit to a person, under a rule of every booking', () => {
    expect(checkMandate(input)).toEqual({
      result: 'needs_human',
      reason: 'approval.human_required',
    })
  })

  // Every limit is read before the rule, so a booking over one is refused and never reaches a
  // person, and nothing a person signs can approve it.
  const overLimit: [string, (i: Input) => Input][] = [
    ['mandate.expired', (i) => ({ ...i, now: m.expiry })],
    ['mandate.revoked', (i) => ({ ...i, revoked: true })],
    [
      'agent.key_mismatch',
      (i) => ({ ...i, request: { ...i.request, agentKey: `0x${'99'.repeat(20)}` } }),
    ],
    ['mandate.action_not_permitted', (i) => ({ ...i, mandate: { ...m, actions: ['cancel'] } })],
    [
      'mandate.supplier_not_allowed',
      (i) => ({ ...i, mandate: { ...m, suppliers: ['biz_other'] } }),
    ],
    ['mandate.category_not_allowed', (i) => ({ ...i, mandate: { ...m, categories: ['storage'] } })],
    [
      'mandate.currency_not_allowed',
      (i) => ({ ...i, mandate: { ...m, currency: 'EUR' as never } }),
    ],
    ['terms.currency_mismatch', (i) => ({ ...i, token: { ...TOKEN, currency: 'EUR' as never } })],
    [
      'mandate.token_not_allowed',
      (i) => ({
        ...i,
        mandate: {
          ...m,
          paymentLimits: [{ ...TOKEN_LIMIT, token: `0x${'77'.repeat(20)}` }],
        },
      }),
    ],
    [
      'mandate.over_payment_limit',
      (i) => ({
        ...i,
        mandate: { ...m, paymentLimits: [{ ...TOKEN_LIMIT, amount: units - 1n }] },
      }),
    ],
    [
      'mandate.over_commitment_cap',
      (i) => ({ ...i, mandate: { ...m, capPerCommitment: enforced.reserve - 1n } }),
    ],
    [
      'mandate.over_open_reserves_cap',
      (i) => ({ ...i, openReserves: m.capOpenReserves - enforced.reserve + 1n }),
    ],
    [
      'mandate.over_price_limit',
      (i) => ({ ...i, mandate: { ...m, priceCapPerCommitment: price - 1n } }),
    ],
    [
      'mandate.over_price_period_limit',
      (i) => ({
        ...i,
        mandate: { ...m, pricePeriodLimit: { amount: price, period: 86_400n } },
        committedInPeriod: 1n,
        sameItem: 'not_read' as const,
        beganAsBudget: false,
      }),
    ],
    [
      'mandate.ends_before_window',
      (i) => ({ ...i, mandate: { ...m, expiry: enforced.releaseDate - 1n } }),
    ],
  ]
  for (const [reason, over] of overLimit) {
    it(`refuses a booking with ${reason}, so there's nothing for a person to approve`, () => {
      expect(checkMandate(over(input))).toEqual({ result: 'denied', reason })
    })
  }
})

describe('a request to approve one booking', () => {
  const expiry = bookingApprovalExpiry(asked, NOW)
  const approved: ApprovalRequest = {
    ...asked,
    status: { state: 'approved', at: NOW },
    humanApproval: signed(expiry),
  }

  it('reads back as written, waiting and approved', () => {
    expect(parseApprovalRequest(wire(asked))).toEqual({ ok: true, value: asked })
    expect(parseApprovalRequest(wire(approved))).toEqual({ ok: true, value: approved })
  })

  it('carries an approval once approved or used, none before, and only the one for its booking', () => {
    const reads = (change: object) => parseApprovalRequest(wire({ ...asked, ...change })).ok
    const h = signed(expiry)
    expect(reads({ humanApproval: h })).toBe(false)
    expect(reads({ status: { state: 'approved', at: NOW } })).toBe(false)
    expect(
      reads({ status: { state: 'active', at: NOW, transaction: null }, humanApproval: h }),
    ).toBe(true)
    expect(reads({ status: { state: 'declined', at: NOW }, humanApproval: h })).toBe(false)
    expect(reads({ status: { state: 'declined', at: NOW } })).toBe(true)
    expect(reads({ status: { state: 'expired', approvedAt: null }, humanApproval: h })).toBe(false)
    expect(reads({ status: { state: 'expired', approvedAt: NOW }, humanApproval: h })).toBe(true)
    expect(reads({ status: { state: 'stale', at: NOW }, humanApproval: h })).toBe(true)
    expect(reads({ status: { state: 'stale', at: NOW } })).toBe(true)
    // An agent's own reserve is never on its way here, and one that failed used no approval.
    expect(reads({ status: { state: 'executing', at: NOW, transaction: null } })).toBe(false)
    // An approval for another booking, or under another mandate, isn't this one's.
    const other = { ...h, message: { ...h.message, amount: h.message.amount + 1n } }
    expect(reads({ status: { state: 'approved', at: NOW }, humanApproval: other })).toBe(false)
    expect(
      reads({
        status: { state: 'approved', at: NOW },
        humanApproval: h,
        basis: { mandate: `0x${'44'.repeat(32)}` },
      }),
    ).toBe(false)
  })

  it("names the transaction where the person's passkey funds it, with no approval beside it", () => {
    const transaction = `0x${'7a'.repeat(32)}` as const
    const read = (status: object, humanApproval: unknown = null) =>
      parseApprovalRequest(wire({ ...asked, status, humanApproval }))
    for (const state of ['executing', 'active']) {
      const status = { state, at: NOW, transaction }
      const funded = read(status)
      expect(funded.ok && passkeyFundedIn(funded.value)).toBe(transaction)
      // One or the other approved it, and never both or neither.
      expect(read(status, signed(expiry)).ok).toBe(false)
      expect(read({ ...status, transaction: null }).ok).toBe(false)
    }
    const failed = { state: 'failed', at: NOW, reason: 'chain.reserve_missing' }
    expect(read(failed).ok).toBe(true)
    expect(read(failed, signed(expiry)).ok).toBe(false)
    expect(passkeyFundedIn(asked)).toBeNull()
    expect(passkeyFundedIn(approved)).toBeNull()
  })

  it('keeps an approval lasting at most an hour from when it was approved', () => {
    const reads = (change: object) => parseApprovalRequest(wire({ ...approved, ...change })).ok
    const h = signed(expiry)
    const at = expiry - BOOKING_APPROVAL_LASTS
    expect(reads({ status: { state: 'approved', at }, humanApproval: h })).toBe(true)
    expect(reads({ status: { state: 'approved', at: at - 1n }, humanApproval: h })).toBe(false)
  })

  it('covers its booking only while approved, under the mandate it was asked against, in time', () => {
    expect(bookingRequestCovers(approved, MANDATE, NOW)).toBe(true)
    expect(bookingRequestCovers(approved, MANDATE, expiry)).toBe(false)
    expect(bookingRequestCovers(asked, MANDATE, NOW)).toBe(false)
  })

  it('goes stale once a mandate replaces the one it was asked against', () => {
    const replaced = `0x${'44'.repeat(32)}` as const
    // The basis Avow reads again before it applies no longer matches, so the request moves to
    // stale from waiting or approved, and covers nothing under the new mandate.
    expect(approvalBasisHash(asked)).not.toBe(approvalBasisHash({ basis: { mandate: replaced } }))
    expect(canApprovalMove('waiting', 'stale')).toBe(true)
    expect(canApprovalMove('approved', 'stale')).toBe(true)
    expect(bookingRequestCovers(approved, replaced, NOW)).toBe(false)
  })

  it('is asked with the signed agreement beside its terms, and a reason from its own list', () => {
    const ask = {
      kind: 'booking',
      terms: booking,
      reason: 'booking_needs_person',
      agreement: { type: 'TermsAgreement' },
    }
    expect(parseApprovalAsk(wire(ask)).ok).toBe(true)
    const { agreement: _, ...bare } = ask
    expect(parseApprovalAsk(wire(bare)).ok).toBe(false)
    expect(parseApprovalAsk(wire({ ...ask, reason: 'over_commitment_limit' })).ok).toBe(false)
  })

  it('is one a business may let its agents ask for', () => {
    expect(parseApprovalPolicy({ agentsMayAsk: ['booking'] }).ok).toBe(true)
  })

  it('leaves the decision on every other kind at version 1, byte for byte', () => {
    const raise: ApprovalRequest = {
      id: 'ab'.repeat(16),
      kind: 'raise_limit',
      businessId: 'sandbox-test',
      agentKey: `0x${'11'.repeat(20)}`,
      terms: { limit: 'per_commitment', from: 250_000_000n, to: 400_000_000n },
      reason: 'over_commitment_limit',
      basis: { mandate: MANDATE },
      requestedAt: 1_800_000_000n,
      expiresAt: 1_800_086_400n,
      status: { state: 'waiting' },
    }
    const decided = { businessId: 'sandbox-test', decision: 'approve' } as const
    expect(approvalDecisionTypedData(raise, decided, DOMAIN).domain.version).toBe('1')
    expect(approvalDecisionDigest(raise, decided, DOMAIN)).toBe(RAISE_DECISION_DIGEST)
  })

  it('reads a decision at versions 1, 2 and 3, and none at version 4', () => {
    expect(isSupportedMessageVersion('ApprovalDecision', '1')).toBe(true)
    expect(isSupportedMessageVersion('ApprovalDecision', APPROVAL_DECISION_BOOKING_VERSION)).toBe(
      true,
    )
    // Version 3 is a decision on a change to a buyer's mandate.
    expect(isSupportedMessageVersion('ApprovalDecision', '3')).toBe(true)
    expect(isSupportedMessageVersion('ApprovalDecision', '4')).toBe(false)
  })

  it('is declined by a decision at its own version, and approved only by its HumanApproval', () => {
    const decline = approvalDecisionTypedData(
      asked,
      { businessId: 'biz_buyer', decision: 'decline' },
      DOMAIN,
    )
    expect(decline.domain.version).toBe(APPROVAL_DECISION_BOOKING_VERSION)
    expect(APPROVAL_DECISION_BOOKING_VERSION).not.toBe(MESSAGE_VERSIONS.ApprovalDecision)
    expect(() =>
      approvalDecisionTypedData(asked, { businessId: 'biz_buyer', decision: 'approve' }, DOMAIN),
    ).toThrow(RangeError)
  })
})

describe('a decline of one booking', () => {
  const { terms } = demoRequest(newKey().address)
  const declined = { supplier: 'biz_supplier', reserve: 250_000_000n, terms }

  it('holds back an ask about a booking with the same supplier at the same reserve or more', () => {
    expect(bookingDeclineHolds(declined, declined)).toBe(true)
    expect(bookingDeclineHolds(declined, { ...declined, reserve: declined.reserve + 1n })).toBe(
      true,
    )
  })

  it('lets through a booking one cent smaller, or with another supplier', () => {
    const cent = 10_000n
    expect(bookingDeclineHolds(declined, { ...declined, reserve: declined.reserve - cent })).toBe(
      false,
    )
    expect(bookingDeclineHolds(declined, { ...declined, supplier: 'biz_other' })).toBe(false)
  })

  it('holds back a dearer booking that reserves less, and lets a cheaper one through', () => {
    const rate = (amount: bigint) => ({
      ...terms,
      consideration: { ...terms.consideration, amount },
    })
    const less = { ...declined, reserve: declined.reserve - 10_000n }
    const { amount } = terms.consideration
    expect(bookingDeclineHolds(declined, { ...less, terms: rate(amount * 2n) })).toBe(true)
    expect(bookingDeclineHolds(declined, { ...less, terms: rate(amount / 2n) })).toBe(false)
  })
})
