import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { parseApprovalRequest } from './approval-request.js'
import { BOOKING_ACCEPT_MARGIN } from './booking-approval.js'
import { FIRM_QUOTE_LASTS, type FirmQuote, firmQuoteTypedData } from './firm-quote.js'
import { proposedVersion } from './negotiation.js'
import { REASON_CODES } from './reasons.js'
import { SANDBOX_PATHS } from './sandbox.js'
import {
  offerVersionId,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import type { SetupBooking } from './setup-booking.js'
import {
  SETUP_BOOKING_REFRESH_HEADROOM,
  SETUP_BOOKING_REFRESH_READ,
  SETUP_BOOKING_REFRESHES_MAX,
  setupBookingRefreshesFit,
  setupBookingRefreshHeard,
  setupBookingRefreshJson,
  setupBookingRefreshProblem,
} from './setup-booking-refresh.js'
import { NO_SETUP_CEILINGS, SETUP_LIFETIME, type SetupTerms } from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import { id, newKey } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
const SELLER = `sandbox-${'7a'.repeat(20)}`
const FACTORY = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70' as Address,
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'

/** A test H100 hour listed at $2.20 that opens its price to bargaining. */
const base: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Test H100 hour', summary: 'A test hour of H100 time from a test business.' },
  currency: 'USD',
  unitPrice: usd(2.2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

const seller = newKey()
const agent = newKey()
const COMMITMENT = id('commitment')

/** The seller's quote of 192 hours at `price`, built at `builtAt` under `salt`, as a booking. */
async function quotedAt(
  builtAt: bigint,
  salt: Hex,
  o: { price?: bigint; offer?: ServiceOfferVersion; settlement?: typeof SETTLEMENT } = {},
): Promise<SetupBooking> {
  const offer = o.offer ?? base
  const unitPrice = o.price ?? usd(2)
  const terms = serviceOfferTerms(
    proposedVersion(offer, { unitPrice, leadTime: offer.rules.leadTime }),
    192,
    builtAt,
    o.settlement ?? SETTLEMENT,
  )
  const hash = termsHash(terms, salt)
  const message: FirmQuote = {
    seller: SELLER,
    signingKey: seller.address,
    baseOffer: offerVersionId(offer),
    buyerKey: agent.address,
    quantity: 192,
    unitPrice,
    leadTime: offer.rules.leadTime,
    builtAt,
    commitmentId: COMMITMENT,
    salt,
    termsHash: hash,
    sellerMandate: id('seller mandate'),
    expiry: enforceableTerms(terms).acceptBy - BOOKING_ACCEPT_MARGIN,
  }
  return {
    supplier: SELLER,
    payee: PAYEE,
    category: SERVICE_CATEGORY,
    commitmentId: COMMITMENT,
    salt,
    terms,
    termsHash: hash,
    reserve: enforceableTerms(terms).reserve,
    quote: {
      offer,
      signed: {
        type: 'FirmQuote',
        schemaVersion: MESSAGE_VERSIONS.FirmQuote,
        chainId: FACTORY.chainId,
        lock: FACTORY.verifyingContract,
        message,
        signature: await seller.signTypedData(firmQuoteTypedData(message, FACTORY)),
      },
    },
  }
}

const first = await quotedAt(NOW, id('salt 0'))
const released = enforceableTerms(first.terms).releaseDate

/** The setup `want` proposes for the first quote, its mandate ending with refresh headroom. */
const prev: Pick<SetupTerms, 'buyer' | 'seller' | 'booking' | 'asked'> = {
  buyer: {
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
    capPerCommitment: first.reserve,
    capOpenReserves: first.reserve,
    pricePeriodLimit: null,
    expiry: ((released + SETUP_BOOKING_REFRESH_HEADROOM) / DAY + 1n) * DAY - 1n,
  },
  seller: null,
  booking: first,
  asked: { what: 'H100', quantity: 192, deliverBy: NOW + 3n * HOUR, maxTotal: usd(400) },
}

/** 20 minutes on, when the first booking can't be approved any more. */
const LATER = NOW + 20n * 60n
const at = { revision: 0, agentKey: agent.address, now: LATER + 30n, ceilings: NO_SETUP_CEILINGS }

describe('setupBookingRefreshProblem', () => {
  it('takes the same booking at a later moment, under a fresh salt, while the setup stands', async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    expect(setupBookingRefreshProblem(prev, next, at)).toBeNull()
    // Once refreshed, the setup holds the new booking and refreshes again from it.
    const again = await quotedAt(LATER + 300n, id('salt 2'))
    expect(
      setupBookingRefreshProblem({ ...prev, booking: next }, again, {
        ...at,
        revision: 1,
        now: LATER + 330n,
      }),
    ).toBeNull()
  })

  it('takes at most three refreshes', async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    expect(setupBookingRefreshProblem(prev, next, { ...at, revision: 2 })).toBeNull()
    expect(
      setupBookingRefreshProblem(prev, next, { ...at, revision: SETUP_BOOKING_REFRESHES_MAX })
        ?.code,
    ).toBe('setup.refresh_limit')
  })

  it('refreshes only a booking that carries a firm quote, into one that carries a fresh one', async () => {
    const { quote: _, ...plain } = first
    expect(setupBookingRefreshProblem({ ...prev, booking: plain }, first, at)?.code).toBe(
      'setup.refresh_unavailable',
    )
    expect(setupBookingRefreshProblem({ ...prev, booking: undefined }, first, at)?.code).toBe(
      'setup.refresh_unavailable',
    )
    const { quote: __, ...unquoted } = await quotedAt(LATER, id('salt 1'))
    expect(setupBookingRefreshProblem(prev, unquoted, at)?.code).toBe('setup.refresh_mismatch')
  })

  it('refuses any other price, a lower one among them', async () => {
    const lower = await quotedAt(LATER, id('salt 1'), { price: usd(1.9) })
    expect(setupBookingRefreshProblem(prev, lower, at)?.code).toBe('setup.refresh_mismatch')
    const higher = await quotedAt(LATER, id('salt 1'), { price: usd(2.1) })
    expect(setupBookingRefreshProblem(prev, higher, at)?.code).toBe('setup.refresh_mismatch')
  })

  it('refuses another offer version, seller, payee, commitment or settlement', async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    const republished = { ...base, item: { ...base.item, summary: 'Changed since.' } }
    const other = await quotedAt(LATER, id('salt 1'), { offer: republished })
    for (const swapped of [
      other,
      { ...next, payee: '0x000000000000000000000000000000000000dead' as Address },
      { ...next, supplier: `sandbox-${'7b'.repeat(20)}` },
      { ...next, commitmentId: id('another commitment') },
      { ...next, reserve: next.reserve + 1n },
      await quotedAt(LATER, id('salt 1'), {
        settlement: { ...SETTLEMENT, day90SupplierShareBps: 4000 },
      }),
    ]) {
      expect(setupBookingRefreshProblem(prev, swapped, at)?.code).toBe('setup.refresh_mismatch')
    }
  })

  it('refuses other units, another lead time and another category', async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    const quote = next.quote
    if (!quote) throw new Error('A refresh carries a quote')
    const changed = (m: Partial<FirmQuote>): SetupBooking => ({
      ...next,
      quote: { ...quote, signed: { ...quote.signed, message: { ...quote.signed.message, ...m } } },
    })
    for (const swapped of [
      changed({ quantity: 191 }),
      changed({ leadTime: 2n * HOUR }),
      { ...next, category: 'compute' },
    ]) {
      expect(setupBookingRefreshProblem(prev, swapped, at)?.code).toBe('setup.refresh_mismatch')
    }
  })

  it('refuses the same salt and a moment no later than the last', async () => {
    const sameSalt = await quotedAt(LATER, id('salt 0'))
    expect(setupBookingRefreshProblem(prev, sameSalt, at)?.code).toBe('setup.refresh_mismatch')
    const earlier = await quotedAt(NOW, id('salt 1'))
    expect(setupBookingRefreshProblem(prev, earlier, at)?.code).toBe('setup.refresh_mismatch')
  })

  it("refuses terms the offer doesn't build at the new moment", async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    // The old moment's terms under the new quote aren't what the offer builds now.
    expect(setupBookingRefreshProblem(prev, { ...next, terms: first.terms }, at)?.code).toBe(
      'setup.refresh_mismatch',
    )
  })

  it("holds the new booking to the whole setup check, the person's deadline and the quote among it", async () => {
    // A refresh that would deliver after the person's deadline is refused as the setup would be.
    const late = await quotedAt(NOW + 2n * HOUR + 60n, id('salt 1'))
    expect(
      setupBookingRefreshProblem(prev, late, { ...at, now: NOW + 2n * HOUR + 90n })?.code,
    ).toBe('booking.delivery_late')
    // A quote for another agent's key is the quote's to refuse, and a booking past its lapse the
    // setup's.
    const next = await quotedAt(LATER, id('salt 1'))
    expect(
      setupBookingRefreshProblem(prev, next, { ...at, agentKey: newKey().address })?.code,
    ).toBe('firm_quote.mismatch')
    expect(
      setupBookingRefreshProblem(prev, next, { ...at, now: LATER + FIRM_QUOTE_LASTS })?.code,
    ).toBe('setup.terms_invalid')
  })

  it("fits within the buyer's mandate a booking setup proposes, for every refresh in the setup's window", async () => {
    // The setup was asked while the first quote stood, and lasts its lifetime from then, and a
    // quote may be built as far ahead of the clock as the skew allows, so the latest refresh builds
    // its terms no later than all three.
    const latest = NOW + FIRM_QUOTE_LASTS + SETUP_LIFETIME + SERVICE_ORDER_CLOCK_SKEW
    const moved = enforceableTerms((await quotedAt(latest, id('salt 1'))).terms).releaseDate
    expect(prev.buyer?.expiry).toBeGreaterThanOrEqual(moved)
  })
})

describe('setupBookingRefreshesFit', () => {
  it('holds for the mandate want proposes, and not for one cut back to the first release', async () => {
    // Asked while the first quote stood, as a setup is.
    const asked = { terms: prev, requestedAt: NOW + 60n }
    expect(setupBookingRefreshesFit(asked)).toBe(true)
    // It reads the same for a refreshed booking, since every time moved together.
    const next = await quotedAt(LATER, id('salt 1'))
    expect(setupBookingRefreshesFit({ ...asked, terms: { ...prev, booking: next } })).toBe(true)
    const cut = { ...prev, buyer: prev.buyer && { ...prev.buyer, expiry: released } }
    expect(setupBookingRefreshesFit({ ...asked, terms: cut })).toBe(false)
    const { quote: _, ...plain } = first
    expect(setupBookingRefreshesFit({ ...asked, terms: { ...prev, booking: plain } })).toBe(false)
  })
})

describe('a booking refresh on the wire', () => {
  it('names the revision it replaces and the booking whole', async () => {
    const next = await quotedAt(LATER, id('salt 1'))
    const body = JSON.parse(JSON.stringify(toWire({ revision: 0, booking: next })))
    expect(setupBookingRefreshJson.safeParse(body).success).toBe(true)
    expect(setupBookingRefreshJson.safeParse({ ...body, revision: 4 }).success).toBe(false)
    expect(setupBookingRefreshJson.safeParse({ ...body, extra: 1 }).success).toBe(false)
  })

  it('goes to a route of its own under the setup', () => {
    const rid = 'ab'.repeat(16)
    expect(SANDBOX_PATHS.setupBookingRefresh(rid)).toBe(
      `/v1/sandbox/setup-requests/${rid}/booking-refresh`,
    )
  })

  it('is heard only by a read that asks for it', () => {
    expect(setupBookingRefreshHeard(SETUP_BOOKING_REFRESH_READ)).toBe(true)
    expect(setupBookingRefreshHeard(undefined)).toBe(false)
    expect(setupBookingRefreshHeard('reason')).toBe(false)
  })

  it('names every refusal in the reason list', () => {
    for (const code of [
      'setup.proposal_refreshed',
      'setup.refresh_limit',
      'setup.refresh_mismatch',
      'setup.refresh_unavailable',
      'setup.refresh_stale',
    ]) {
      expect(REASON_CODES).toHaveProperty(code)
    }
  })

  it('rides a setup that approves a booking, and no other', async () => {
    const record = {
      id: 'ab'.repeat(16),
      agentKey: agent.address,
      requestedAt: NOW,
      expiresAt: NOW + SETUP_LIFETIME,
      status: { state: 'waiting' },
      kind: 'setup',
      businessId: null,
      terms: {
        business: { legalName: 'Acme Research', country: 'AU' },
        label: 'Research agent',
        chainId: FACTORY.chainId,
        buyer: prev.buyer,
        seller: null,
        reasons: {
          buyer: {
            suppliers: 'The seller of the booking.',
            categories: 'Services alone.',
            capPerCommitment: 'The booking.',
            capOpenReserves: 'The booking.',
            expiry: 'Until the reserve comes back.',
          },
          seller: null,
        },
        booking: first,
      },
      reason: 'new_business',
      basis: { mandate: null },
    }
    const wire = (r: unknown) => JSON.parse(JSON.stringify(toWire(r)))
    const plain = parseApprovalRequest(wire(record))
    expect(plain.ok && plain.value.kind).toBe('setup')
    const standing = { revision: 1, wanted: true }
    expect(parseApprovalRequest(wire({ ...record, bookingRefresh: standing })).ok).toBe(true)
    const { booking: _, ...noBooking } = record.terms
    expect(
      parseApprovalRequest(wire({ ...record, terms: noBooking, bookingRefresh: standing })).ok,
    ).toBe(false)
    expect(
      parseApprovalRequest(wire({ ...record, bookingRefresh: { revision: 9, wanted: true } })).ok,
    ).toBe(false)
  })
})
