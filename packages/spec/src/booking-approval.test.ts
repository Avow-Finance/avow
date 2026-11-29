import { type Address, getAddress } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  APPROVAL_EXECUTION_WINDOWS,
  APPROVAL_LIFETIMES,
  type ApprovalRequest,
  approvalDecisionTypedData,
  approvalExpiresAt,
  parseApprovalAsk,
  parseApprovalPolicy,
  parseApprovalRequest,
} from './approval-request.js'
import {
  BOOKING_ACCEPT_MARGIN,
  BOOKING_APPROVAL_LASTS,
  type BookingTerms,
  bookingApprovalExpiry,
  bookingApprovalLapse,
  bookingApprovalOf,
  bookingTermsJson,
  carriesBookingApproval,
  humanApprovalFits,
} from './booking-approval.js'
import { checkMandate } from './mandate.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import { enforceableTerms, termsHash } from './terms.js'
import { DOMAIN, demoMandate, demoRequest, NOW, newKey, SALT, TOKEN } from './test-helpers.js'
import { APPROVAL_DECISION_BOOKING_VERSION, MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const MANDATE = `0x${'33'.repeat(32)}` as const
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

  it("can't outlast the booking's agreement or its acceptance", () => {
    const lapse = bookingApprovalLapse(booking)
    expect(() => bookingApprovalOf(asked, lapse)).not.toThrow()
    expect(() => bookingApprovalOf(asked, lapse + 1n)).toThrow(RangeError)
  })

  it('is carried only when it is exactly the one built for the request', () => {
    const built = bookingApprovalOf(asked, expiry)
    expect(carriesBookingApproval(asked, built)).toBe(true)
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
      expect(carriesBookingApproval(asked, { ...built, ...change })).toBe(false)
    }
  })

  it('fits a booking only when it names that mandate, commitment, terms, supplier, payee and reserve', () => {
    const built = bookingApprovalOf(asked, expiry)
    const { nonce: _n, expiry: _e, ...named } = built
    expect(humanApprovalFits(built, named)).toBe(true)
    // The payee is an address however its letters are cased, and any other address is another.
    expect(humanApprovalFits(built, { ...named, payee: getAddress(named.payee) })).toBe(true)
    expect(humanApprovalFits(built, { ...named, payee: `0x${'99'.repeat(20)}` })).toBe(false)
    expect(humanApprovalFits(built, { ...named, amount: named.amount - 1n })).toBe(false)
    expect(humanApprovalFits(built, { ...named, supplier: 'biz_other' })).toBe(false)
  })

  it('lifts no limit, since the mandate check refuses a booking over a cap whatever a person approved', () => {
    const mandate = { ...demoMandate(newKey().address, AGENT_KEY) }
    const input = {
      mandate: { ...mandate, approvalRule: { kind: 'always' as const } },
      request,
      token: TOKEN,
      openReserves: 0n,
      revoked: false,
      now: NOW,
      profile: TESTNET_DEMO_PROFILE,
    }
    expect(checkMandate(input).result).toBe('needs_human')
    // The same booking over the cap per commitment, or over what may be reserved at once, is
    // refused before the rule is read, so there's nothing for a person to approve.
    const overCap = { ...input.mandate, capPerCommitment: enforced.reserve - 1n }
    expect(checkMandate({ ...input, mandate: overCap })).toEqual({
      result: 'denied',
      reason: 'mandate.over_commitment_cap',
    })
    expect(
      checkMandate({
        ...input,
        openReserves: input.mandate.capOpenReserves - enforced.reserve + 1n,
      }),
    ).toEqual({ result: 'denied', reason: 'mandate.over_open_reserves_cap' })
  })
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
    // A booking has no change of its own to land.
    expect(reads({ status: { state: 'executing', at: NOW, transaction: null } })).toBe(false)
    expect(reads({ status: { state: 'failed', at: NOW, reason: 'message.invalid' } })).toBe(false)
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
