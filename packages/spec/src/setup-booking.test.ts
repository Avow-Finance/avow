import { describe, expect, it } from 'vitest'
import { BOOKING_ACCEPT_MARGIN, BOOKING_APPROVAL_LASTS } from './booking-approval.js'
import { mandateHash } from './eip712.js'
import {
  type SetupApproval,
  type SetupCompletion,
  setupCompletionBookingProblem,
} from './setup-approval.js'
import {
  isSetupBookingMandate,
  BOUND_SIGNATURE,
  type SetupBooking,
  sameSetupBooking,
  setupBookingApprovalExpiry,
  setupBookingApprovalOf,
  setupBookingApprovalProblem,
  setupBookingJson,
  setupBookingLapse,
  setupBookingMandateProblem,
  setupBookingProblem,
  setupBookingReserveProblem,
} from './setup-booking.js'
import type { SetupBuyer } from './setup-proposal.js'
import {
  NO_SETUP_CEILINGS,
  type SetupCeilings,
  type SetupTerms,
  setupApprovedProblem,
  setupAskJson,
  setupKeyLimitProblem,
  setupTermsJson,
  setupTermsProblem,
} from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import {
  DOMAIN,
  demoMandate,
  demoRequest,
  id,
  NOW,
  newKey,
  OTHER_LOCK,
  SALT,
  TOKEN,
} from './test-helpers.js'
import type { Mandate } from './types.js'
import { toWire } from './wire.js'

const agent = newKey()
const account = newKey()
const request = demoRequest(agent.address)
const enforced = enforceableTerms(request.terms)
const REQUEST_ID = 'ab'.repeat(16)
const DAY = 86_400n

const booking: SetupBooking = {
  supplier: request.supplier,
  payee: request.payee,
  category: request.category,
  commitmentId: request.commitmentId,
  salt: SALT,
  terms: request.terms,
  termsHash: termsHash(request.terms, SALT),
  reserve: enforced.reserve,
}

const buyer: SetupBuyer = {
  suppliers: [booking.supplier],
  capPerCommitment: booking.reserve,
  capOpenReserves: booking.reserve,
  pricePeriodLimit: null,
  // The last second of the day the reserve is released, as a setup ends a mandate.
  expiry: (enforced.releaseDate / DAY + 1n) * DAY - 1n,
}

const mandate: Mandate = {
  ...demoMandate(account.address, agent.address),
  suppliers: [booking.supplier],
  capPerCommitment: booking.reserve,
  capOpenReserves: booking.reserve,
  approvalRule: { kind: 'always' },
  paymentLimits: [{ token: TOKEN.token, amount: booking.reserve, period: 0n }],
  expiry: buyer.expiry,
}
const MANDATE_HASH = mandateHash(mandate, DOMAIN)
const source = { requestId: REQUEST_ID, booking, mandateHash: MANDATE_HASH }
const LAPSE = enforced.acceptBy - BOOKING_ACCEPT_MARGIN
const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))

describe('a setup booking', () => {
  it('reads only version 2 terms that hash to their terms hash and take the reserve named', () => {
    expect(setupBookingJson.safeParse(wire(booking)).success).toBe(true)
    const other = { ...booking, termsHash: termsHash(request.terms, id('other salt')) }
    expect(setupBookingJson.safeParse(wire(other)).success).toBe(false)
    expect(
      setupBookingJson.safeParse(wire({ ...booking, reserve: booking.reserve + 1n })).success,
    ).toBe(false)
    expect(setupBookingJson.safeParse({ ...wire(booking), agreementExpiry: '1' }).success).toBe(
      false,
    )
  })

  it('stands beside a buyer narrowed to it', () => {
    expect(setupBookingProblem(booking, { buyer, seller: null }, NOW)).toBeNull()
    expect(
      setupBookingProblem(
        booking,
        { buyer: { ...buyer, categories: ['compute'] }, seller: null },
        NOW,
      ),
    ).toBeNull()
  })

  it.each([
    ['no buyer', { buyer: null, seller: null }],
    ['a seller beside it', { buyer, seller: {} }],
    ['another supplier', { buyer: { ...buyer, suppliers: ['biz_other'] }, seller: null }],
    [
      'two suppliers',
      { buyer: { ...buyer, suppliers: [booking.supplier, 'biz_other'] }, seller: null },
    ],
    ['another category', { buyer: { ...buyer, categories: ['service'] }, seller: null }],
    ['a wider cap', { buyer: { ...buyer, capPerCommitment: booking.reserve + 1n }, seller: null }],
    [
      'a wider cap at once',
      { buyer: { ...buyer, capOpenReserves: booking.reserve * 2n }, seller: null },
    ],
    [
      'a mandate ending before release',
      { buyer: { ...buyer, expiry: enforced.releaseDate - 1n }, seller: null },
    ],
  ] as const)('refuses %s', (_, t) => {
    expect(setupBookingProblem(booking, t as never, NOW)?.code).toBe('setup.terms_invalid')
  })

  it('refuses a booking the supplier could no longer accept', () => {
    expect(setupBookingProblem(booking, { buyer, seller: null }, LAPSE - 1n)).toBeNull()
    expect(setupBookingProblem(booking, { buyer, seller: null }, LAPSE)?.detail).toBe(
      "The booking's terms can no longer be accepted",
    )
  })
})

describe('the mandate a booking setup lands', () => {
  it('passes with rule always and a one-time limit of exactly the reserve', () => {
    expect(setupBookingMandateProblem(mandate, booking, TOKEN)).toBeNull()
  })

  it.each([
    ['a rule above an amount', { approvalRule: { kind: 'above', amount: 1n } }],
    ['a rule of never', { approvalRule: { kind: 'never' } }],
    [
      'a daily limit',
      { paymentLimits: [{ token: TOKEN.token, amount: booking.reserve, period: DAY }] },
    ],
    [
      'a one-time limit with headroom',
      { paymentLimits: [{ token: TOKEN.token, amount: booking.reserve + 1n, period: 0n }] },
    ],
    [
      'a one-time limit under the reserve',
      { paymentLimits: [{ token: TOKEN.token, amount: booking.reserve - 1n, period: 0n }] },
    ],
    [
      'another token',
      { paymentLimits: [{ token: OTHER_LOCK, amount: booking.reserve, period: 0n }] },
    ],
    ['no limit', { paymentLimits: [] }],
    [
      'a second limit',
      {
        paymentLimits: [
          { token: TOKEN.token, amount: booking.reserve, period: 0n },
          { token: TOKEN.token, amount: booking.reserve, period: 0n },
        ],
      },
    ],
  ] as const)('refuses %s', (_, change) => {
    expect(
      setupBookingMandateProblem({ ...mandate, ...change } as Mandate, booking, TOKEN),
    ).not.toBeNull()
  })
})

describe('isSetupBookingMandate', () => {
  it('reads the mandate a booking setup lands as one', () => {
    expect(isSetupBookingMandate(mandate)).toBe(true)
  })

  it.each([
    ['one that replaced another', { replaces: SALT }],
    ['a rule of never', { approvalRule: { kind: 'never' } }],
    ['two suppliers', { suppliers: [...mandate.suppliers, 'sandbox-other'] }],
    ['compute', { categories: ['compute'] }],
    ['more held at once than for one', { capOpenReserves: mandate.capOpenReserves + 1n }],
    [
      'a daily limit',
      { paymentLimits: [{ token: TOKEN.token, amount: booking.reserve, period: DAY }] },
    ],
  ] as const)('reads no mandate with %s as one', (_, change) => {
    expect(isSetupBookingMandate({ ...mandate, ...change } as Mandate)).toBe(false)
  })
})

describe('setupKeyLimitProblem with a booking', () => {
  const ceilings: SetupCeilings = { ...NO_SETUP_CEILINGS, dailyLimit: 1_000_000_000n }

  it('admits a one-time limit only when it is exactly the booking reserve', () => {
    const once = [{ amount: booking.reserve, period: 0n }]
    expect(setupKeyLimitProblem(once, ceilings, booking.reserve)).toBeNull()
    expect(setupKeyLimitProblem(once, ceilings)?.code).toBe('setup.terms_invalid')
    expect(setupKeyLimitProblem(once, ceilings, booking.reserve + 1n)?.code).toBe(
      'setup.terms_invalid',
    )
    expect(
      setupKeyLimitProblem(
        [{ amount: booking.reserve - 1n, period: 0n }],
        ceilings,
        booking.reserve,
      )?.code,
    ).toBe('setup.terms_invalid')
  })

  it('refuses a one-time limit with no booking even where the deployment sets no daily ceiling', () => {
    const once = [{ amount: booking.reserve, period: 0n }]
    expect(setupKeyLimitProblem(once, NO_SETUP_CEILINGS)?.code).toBe('setup.terms_invalid')
    expect(setupKeyLimitProblem(once, NO_SETUP_CEILINGS, booking.reserve + 1n)?.code).toBe(
      'setup.terms_invalid',
    )
    expect(setupKeyLimitProblem(once, NO_SETUP_CEILINGS, booking.reserve)).toBeNull()
    // Nothing else changes where no ceiling is set.
    expect(setupKeyLimitProblem([{ amount: 1n, period: 60n }], NO_SETUP_CEILINGS)).toBeNull()
    expect(setupKeyLimitProblem([{ amount: 1n, period: 86_400n }], NO_SETUP_CEILINGS)).toBeNull()
  })

  it('still refuses any other limit under a day, and a one-time limit above the daily ceiling', () => {
    expect(
      setupKeyLimitProblem([{ amount: booking.reserve, period: 60n }], ceilings, booking.reserve)
        ?.code,
    ).toBe('setup.over_ceiling')
    const high = 2_000_000_000n
    expect(setupKeyLimitProblem([{ amount: high, period: 0n }], ceilings, high)?.code).toBe(
      'setup.over_ceiling',
    )
  })
})

describe("a setup booking's approval", () => {
  const expiry = setupBookingApprovalExpiry(booking, NOW)
  const approval = setupBookingApprovalOf(source, expiry)

  it('lasts an hour at most and never past the lapse', () => {
    expect(expiry).toBe(NOW + BOOKING_APPROVAL_LASTS < LAPSE ? NOW + BOOKING_APPROVAL_LASTS : LAPSE)
    expect(setupBookingApprovalExpiry(booking, LAPSE - 10n)).toBe(LAPSE)
    expect(() => setupBookingApprovalOf(source, LAPSE + 1n)).toThrow(RangeError)
  })

  it('names the booking, the mandate and the setup as its nonce', () => {
    expect(approval).toEqual({
      mandateHash: MANDATE_HASH,
      commitmentId: booking.commitmentId,
      termsHash: booking.termsHash,
      supplier: booking.supplier,
      payee: booking.payee,
      amount: booking.reserve,
      nonce: BigInt(`0x${REQUEST_ID}`),
      expiry,
    })
    expect(setupBookingApprovalProblem(approval, source, NOW)).toBeNull()
  })

  it.each([
    ['swapped terms', { termsHash: termsHash(request.terms, id('other')) }],
    ['another commitment', { commitmentId: id('other commitment') }],
    ['another reserve', { amount: booking.reserve + 1n }],
    ['another payee', { payee: account.address }],
    ['another supplier', { supplier: 'biz_other' }],
    ["a different agent's mandate", { mandateHash: id('another mandate') }],
    ['another setup', { nonce: BigInt(`0x${'cd'.repeat(16)}`) }],
  ] as const)('refuses one with %s', (_, change) => {
    expect(setupBookingApprovalProblem({ ...approval, ...change }, source, NOW)?.code).toBe(
      'setup.approval_mismatch',
    )
  })

  it('refuses one that has expired or lasts longer than an hour', () => {
    expect(setupBookingApprovalProblem(approval, source, expiry)?.code).toBe(
      'setup.approval_mismatch',
    )
    const long = setupBookingApprovalOf(source, expiry)
    expect(
      setupBookingApprovalProblem(long, source, expiry - BOOKING_APPROVAL_LASTS - 1n)?.code,
    ).toBe('setup.approval_mismatch')
    expect(
      setupBookingApprovalProblem({ ...approval, expiry: LAPSE + 1n }, source, NOW)?.code,
    ).toBe('setup.approval_mismatch')
  })
})

describe('a setup that approves a booking', () => {
  const business = { legalName: 'Acme Robotics', country: 'JP' }
  const terms: SetupTerms = {
    business,
    label: 'Research agent',
    chainId: 42431,
    buyer,
    seller: null,
    reasons: {
      buyer: {
        suppliers: 'It sells the booking',
        capPerCommitment: 'The booking reserves this much',
        capOpenReserves: 'This one booking is all it holds',
        expiry: 'Until the reserve comes back',
      },
      seller: null,
    },
    booking,
  }
  const checks = { agentKey: agent.address, now: NOW, ceilings: NO_SETUP_CEILINGS }

  it('reads the booking in its terms and an ask, and hashes as before without one', () => {
    expect(setupTermsJson.safeParse(wire(terms)).success).toBe(true)
    const { booking: _none, ...plain } = terms
    expect(Object.keys(wire(plain))).not.toContain('booking')
    const ask = {
      terms: { ...wire(terms), business: terms.business, label: terms.label },
      reason: 'new_business',
      signingKeyProof: null,
    }
    expect(setupAskJson.safeParse(ask).success).toBe(true)
  })

  it('holds the proposal to the booking', () => {
    expect(setupTermsProblem(terms, checks)).toBeNull()
    expect(
      setupTermsProblem(
        { ...terms, buyer: { ...buyer, capOpenReserves: booking.reserve * 4n } },
        checks,
      )?.code,
    ).toBe('setup.terms_invalid')
  })

  it('approves exactly the booking proposed', () => {
    const approved = { business, buyer, seller: null, booking }
    expect(setupApprovedProblem(terms, approved, checks)).toBeNull()
    const { booking: _dropped, ...without } = approved
    expect(setupApprovedProblem(terms, without, checks)?.code).toBe('setup.approval_mismatch')
    const swapped = {
      ...booking,
      salt: id('salt 2'),
      termsHash: termsHash(request.terms, id('salt 2')),
    }
    expect(setupApprovedProblem(terms, { ...approved, booking: swapped }, checks)?.code).toBe(
      'setup.approval_mismatch',
    )
    const { booking: _never, ...unbooked } = terms
    expect(setupApprovedProblem(unbooked, approved, checks)?.code).toBe('setup.approval_mismatch')
    expect(sameSetupBooking(booking, { ...booking })).toBe(true)
  })

  it("checks a completion's booking approval against the setup's own mandate and lock", () => {
    const approval = { buyerMandate: MANDATE_HASH } as SetupApproval
    const approved = { business: terms.business, buyer, seller: null, booking }
    const signed = {
      type: 'HumanApproval' as const,
      schemaVersion: '1',
      chainId: DOMAIN.chainId,
      lock: DOMAIN.verifyingContract,
      message: setupBookingApprovalOf(source, setupBookingApprovalExpiry(booking, NOW)),
      signature: '0x00' as const,
    }
    const at = { requestId: REQUEST_ID, domain: DOMAIN, now: NOW }
    const c = (b: typeof signed | undefined) =>
      ({ approval, approved, ...(b ? { booking: b } : {}) }) as Pick<
        SetupCompletion,
        'approval' | 'approved' | 'booking'
      >
    expect(setupCompletionBookingProblem(c(signed), at)).toBeNull()
    expect(setupCompletionBookingProblem(c(undefined), at)?.code).toBe('setup.approval_mismatch')
    expect(setupCompletionBookingProblem(c({ ...signed, lock: OTHER_LOCK }), at)?.code).toBe(
      'setup.approval_mismatch',
    )
    // A reused approval from another setup names that setup's id as its nonce.
    expect(
      setupCompletionBookingProblem(c(signed), { ...at, requestId: 'cd'.repeat(16) })?.code,
    ).toBe('setup.approval_mismatch')
    const { booking: _b, ...plain } = approved
    expect(
      setupCompletionBookingProblem({ approval, approved: plain, booking: signed } as never, at)
        ?.code,
    ).toBe('setup.approval_mismatch')
    expect(setupBookingLapse(booking)).toBe(LAPSE)
  })
})

describe("a reserve asked with a setup's booking approval", () => {
  const expiry = setupBookingApprovalExpiry(booking, NOW)
  const signed = {
    type: 'HumanApproval' as const,
    schemaVersion: '1',
    chainId: DOMAIN.chainId,
    lock: DOMAIN.verifyingContract,
    message: setupBookingApprovalOf(source, expiry),
    signature: '0xabcdef' as const,
  }
  const kept = { booking, approval: signed }
  const asked = {
    approval: signed,
    mandateHash: MANDATE_HASH,
    commitmentId: booking.commitmentId,
    termsHash: booking.termsHash,
    supplier: booking.supplier,
    payee: booking.payee,
    reserve: booking.reserve,
  }

  it('passes exactly the booking the setup approved, with exactly the approval kept for it', () => {
    expect(setupBookingReserveProblem(kept, asked, NOW)).toBeNull()
    // Hex read in any case is the same hex.
    expect(
      setupBookingReserveProblem(
        kept,
        { ...asked, approval: { ...signed, signature: '0xABCDEF' as const } },
        NOW,
      ),
    ).toBeNull()
  })

  it('refuses a setup that approved no booking', () => {
    expect(
      setupBookingReserveProblem({ booking: undefined, approval: undefined }, asked, NOW),
    ).toBe('setup.booking_missing')
    expect(setupBookingReserveProblem({ booking, approval: undefined }, asked, NOW)).toBe(
      'setup.booking_missing',
    )
  })

  it.each([
    ['another terms hash', { termsHash: termsHash(request.terms, id('other salt')) }],
    ['another commitment', { commitmentId: id('other commitment') }],
    ['another supplier', { supplier: 'biz_other' }],
    ['another payee', { payee: newKey().address }],
    ['another reserve', { reserve: booking.reserve - 1n }],
    ['another mandate', { mandateHash: id('other mandate') }],
    ['an approval signed apart', { approval: { ...signed, signature: '0x1234' as const } }],
    ['an approval on another lock', { approval: { ...signed, lock: OTHER_LOCK } }],
    [
      'an approval with another expiry',
      { approval: { ...signed, message: { ...signed.message, expiry: expiry - 1n } } },
    ],
  ])('refuses %s', (_, change) => {
    expect(setupBookingReserveProblem(kept, { ...asked, ...change }, NOW)).toBe(
      'setup.booking_mismatch',
    )
  })

  it('refuses an approval at or past its expiry', () => {
    expect(setupBookingReserveProblem(kept, asked, expiry - 1n)).toBeNull()
    expect(setupBookingReserveProblem(kept, asked, expiry)).toBe('setup.booking_lapsed')
  })

  describe('bound by the setup approval, sent with the empty signature', () => {
    const bound = { ...signed, signature: BOUND_SIGNATURE }
    const keptBound = { booking, approval: bound }

    it('passes exactly the kept bound approval, sent back unchanged', () => {
      expect(BOUND_SIGNATURE).toBe('0x')
      expect(setupBookingReserveProblem(keptBound, { ...asked, approval: bound }, NOW)).toBeNull()
    })

    it('never stands for a signed approval, nor a signed one for it', () => {
      expect(setupBookingReserveProblem(keptBound, asked, NOW)).toBe('setup.booking_mismatch')
      expect(setupBookingReserveProblem(kept, { ...asked, approval: bound }, NOW)).toBe(
        'setup.booking_mismatch',
      )
    })

    it('refuses another message, lock or reserve, and lapses at its expiry', () => {
      const other = { ...bound, message: { ...bound.message, expiry: expiry - 1n } }
      for (const change of [
        { approval: other },
        { approval: { ...bound, lock: OTHER_LOCK } },
        { approval: bound, reserve: 1n },
      ]) {
        expect(setupBookingReserveProblem(keptBound, { ...asked, ...change }, NOW)).toBe(
          'setup.booking_mismatch',
        )
      }
      expect(setupBookingReserveProblem(keptBound, { ...asked, approval: bound }, expiry)).toBe(
        'setup.booking_lapsed',
      )
    })
  })
})
