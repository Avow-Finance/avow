import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { approvalExpiresAt, parseApprovalAsk } from './approval-request.js'
import { BOOKING_ACCEPT_MARGIN, bookingApprovalExpiry } from './booking-approval.js'
import { canonicalJson } from './canonical.js'
import type { AvowDomain, Signed } from './eip712.js'
import {
  FIRM_QUOTE_TYPES,
  type FirmQuote,
  firmQuoteDigest,
  firmQuoteSignatureProblem,
  firmQuoteTypedData,
  quotedBookingJson,
} from './firm-quote.js'
import {
  firmQuoteAskProblem,
  firmQuoteAskStandingJson,
  readsFirmQuoteBuyer,
} from './firm-quote-ask.js'
import { proposedVersion } from './negotiation.js'
import { REASON_CODES } from './reasons.js'
import {
  offerVersionId,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  serviceOfferTerms,
} from './service.js'
import { firmQuoteProblem, type SetupBooking, setupBookingJson } from './setup-booking.js'
import { NO_SETUP_CEILINGS, setupTermsProblem } from './setup-request.js'
import { enforceableTerms, termsHash } from './terms.js'
import { id, newKey } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
const SELLER = `sandbox-${'7a'.repeat(20)}`
const FACTORY: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'

/** A test H100 hour listed at $2.20 that opens its price to bargaining, as the demo's seller lists. */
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
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

const seller = newKey()
const agent = newKey()
const SALT = id('salt')
const COMMITMENT = id('commitment')

/** The demo's quote, $2.00 for each of 192 hours, built at `NOW`, and the booking it fixes. */
function quoted(o: { price?: bigint; offer?: ServiceOfferVersion } = {}) {
  const offer = o.offer ?? base
  const unitPrice = o.price ?? usd(2)
  const terms = serviceOfferTerms(
    proposedVersion(offer, { unitPrice, leadTime: offer.rules.leadTime }),
    192,
    NOW,
    SETTLEMENT,
  )
  const hash = termsHash(terms, SALT)
  const lapse = enforceableTerms(terms).acceptBy - BOOKING_ACCEPT_MARGIN
  const message: FirmQuote = {
    seller: SELLER,
    signingKey: seller.address,
    baseOffer: offerVersionId(offer),
    buyerKey: agent.address,
    quantity: 192,
    unitPrice,
    leadTime: offer.rules.leadTime,
    builtAt: NOW,
    commitmentId: COMMITMENT,
    salt: SALT,
    termsHash: hash,
    sellerMandate: id('seller mandate'),
    expiry: lapse,
  }
  const booking: Omit<SetupBooking, 'quote'> = {
    supplier: SELLER,
    payee: PAYEE,
    category: SERVICE_CATEGORY,
    commitmentId: COMMITMENT,
    salt: SALT,
    terms,
    termsHash: hash,
    reserve: enforceableTerms(terms).reserve,
  }
  return { message, booking, offer, lapse }
}

async function signed(message: FirmQuote, d: AvowDomain = FACTORY): Promise<Signed<FirmQuote>> {
  return {
    type: 'FirmQuote',
    schemaVersion: MESSAGE_VERSIONS.FirmQuote,
    chainId: d.chainId,
    lock: d.verifyingContract,
    message,
    signature: await seller.signTypedData(firmQuoteTypedData(message, d)),
  }
}

async function quotedBooking(
  o: Parameters<typeof quoted>[0] & { change?: Partial<FirmQuote> } = {},
): Promise<SetupBooking> {
  const q = quoted(o)
  return {
    ...q.booking,
    quote: { offer: q.offer, signed: await signed({ ...q.message, ...o.change }) },
  }
}

const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))
const at = { buyerKey: agent.address, now: NOW + 60n }

describe('a firm quote', () => {
  it('signs at version 1 under the factory, every field it names in its table', () => {
    const td = firmQuoteTypedData(quoted().message, FACTORY)
    expect(td.domain.version).toBe('1')
    expect(MESSAGE_VERSIONS.FirmQuote).toBe('1')
    expect(td.domain.verifyingContract).toBe(FACTORY.verifyingContract)
    expect(Object.keys(td.message).sort()).toEqual(
      FIRM_QUOTE_TYPES.FirmQuote.map((f) => f.name).sort(),
    )
  })

  it("names every reason it's refused for", () => {
    for (const code of [
      'firm_quote.mismatch',
      'firm_quote.expired',
      'firm_quote.signature_invalid',
    ]) {
      expect(code in REASON_CODES).toBe(true)
    }
  })

  it("is signed by the seller's key under this chain and factory, and by no other", async () => {
    const s = await signed(quoted().message)
    expect(await firmQuoteSignatureProblem(s, FACTORY)).toBeNull()
    const other: AvowDomain = { ...FACTORY, verifyingContract: `0x${'fa'.repeat(20)}` as Address }
    expect(await firmQuoteSignatureProblem(s, other)).toBe('message.wrong_contract')
    expect(await firmQuoteSignatureProblem(s, { ...FACTORY, chainId: 1 })).toBe(
      'message.wrong_chain',
    )
    const forged = { ...s, message: { ...s.message, unitPrice: usd(1.8) } }
    expect(await firmQuoteSignatureProblem(forged, FACTORY)).toBe('firm_quote.signature_invalid')
    const byAgent = {
      ...s,
      signature: await agent.signTypedData(firmQuoteTypedData(s.message, FACTORY)),
    }
    expect(await firmQuoteSignatureProblem(byAgent, FACTORY)).toBe('firm_quote.signature_invalid')
    expect(firmQuoteDigest(s.message, FACTORY)).not.toBe(firmQuoteDigest(s.message, other))
  })

  it('travels in a setup booking, which reads it whole and refuses a field it doesn’t know', async () => {
    const b = await quotedBooking()
    const read = setupBookingJson.safeParse(wire(b))
    expect(read.success).toBe(true)
    expect(read.data?.quote?.signed.message.unitPrice).toBe(usd(2))
    expect(quotedBookingJson.safeParse({ ...wire(b.quote), extra: true }).success).toBe(false)
    const tooNew = {
      ...wire(b),
      quote: { ...wire(b.quote), signed: { ...wire(b.quote?.signed), schemaVersion: '2' } },
    }
    expect(setupBookingJson.safeParse(tooNew).success).toBe(false)
  })

  it('leaves a booking with no quote hashing exactly as before', () => {
    const { booking } = quoted()
    const read = setupBookingJson.parse(wire(booking))
    // An absent quote adds nothing to the canonical form, so every hash over it holds.
    expect(canonicalJson(toWire(read))).toBe(canonicalJson(toWire(booking)))
    expect(canonicalJson(toWire(read))).not.toContain('quote')
  })
})

describe('firmQuoteProblem', () => {
  it("passes the demo's quote, $2.00 an hour for 192 hours, $384 in all", async () => {
    const b = await quotedBooking()
    expect(firmQuoteProblem(b, at)).toBeNull()
    expect(b.quote?.signed.message.unitPrice).toBe(usd(2))
    expect(b.reserve).toBe(enforceableTerms(b.terms).reserve)
  })

  it('passes a booking that carries no quote, which has nothing to read', () => {
    expect(firmQuoteProblem(quoted().booking, at)).toBeNull()
  })

  it("refuses a quote for another agent's key", async () => {
    const b = await quotedBooking()
    expect(firmQuoteProblem(b, { ...at, buyerKey: newKey().address })).toBe('firm_quote.mismatch')
  })

  it('refuses a quote whose commitment, salt, terms hash, seller or offer differs', async () => {
    const changes: Partial<FirmQuote>[] = [
      { commitmentId: id('other commitment') },
      { salt: id('other salt') },
      { termsHash: id('other terms') },
      { seller: `sandbox-${'7b'.repeat(20)}` },
      { baseOffer: id('other offer') },
    ]
    for (const change of changes) {
      expect(firmQuoteProblem(await quotedBooking({ change }), at)).toBe('firm_quote.mismatch')
    }
  })

  it('refuses a quote whose price, units or moment builds other terms than the booking', async () => {
    const changes: Partial<FirmQuote>[] = [
      { unitPrice: usd(1.8) },
      { quantity: 191 },
      { builtAt: NOW - 1n },
    ]
    for (const change of changes) {
      expect(firmQuoteProblem(await quotedBooking({ change }), at)).toBe('firm_quote.mismatch')
    }
  })

  it('refuses a booking changed anywhere but its quote', async () => {
    const b = await quotedBooking()
    const listed = quoted({ price: base.unitPrice }).booking
    // Terms at the listed price, with the quote still at $2.00.
    expect(firmQuoteProblem({ ...listed, quote: b.quote }, at)).toBe('firm_quote.mismatch')
    expect(firmQuoteProblem({ ...b, salt: id('swapped') }, at)).toBe('firm_quote.mismatch')
    expect(firmQuoteProblem({ ...b, category: 'compute' }, at)).toBe('firm_quote.mismatch')
    expect(firmQuoteProblem({ ...b, supplier: `sandbox-${'7b'.repeat(20)}` }, at)).toBe(
      'firm_quote.mismatch',
    )
  })

  it("refuses a price over the listing, or a term the offer doesn't open", async () => {
    expect(firmQuoteProblem(await quotedBooking({ price: usd(2.3) }), at)).toBe(
      'terms.not_negotiable',
    )
    const fixed: ServiceOfferVersion = { ...base, negotiation: undefined }
    expect(firmQuoteProblem(await quotedBooking({ offer: fixed }), at)).toBe('terms.not_negotiable')
    // A quote at the fixed offer's own price moves nothing.
    expect(
      firmQuoteProblem(await quotedBooking({ offer: fixed, price: fixed.unitPrice }), at),
    ).toBeNull()
    const longer = await quotedBooking({ change: { leadTime: 2n * HOUR } })
    expect(firmQuoteProblem(longer, at)).toBe('terms.not_negotiable')
  })

  it('refuses a quote that stopped standing, or outlasts the booking it’s for', async () => {
    const q = quoted()
    const b = await quotedBooking()
    expect(firmQuoteProblem(b, { ...at, now: q.lapse })).toBe('firm_quote.expired')
    const longer = await quotedBooking({ change: { expiry: q.lapse + 1n } })
    expect(firmQuoteProblem(longer, at)).toBe('firm_quote.expired')
    const ending = await quotedBooking({ change: { expiry: NOW + 120n } })
    expect(firmQuoteProblem(ending, at)).toBeNull()
    expect(firmQuoteProblem(ending, { ...at, now: NOW + 120n })).toBe('firm_quote.expired')
  })

  it('refuses a quote built ahead of the clock', async () => {
    const b = await quotedBooking()
    expect(firmQuoteProblem(b, { ...at, now: NOW - 3_600n })).toBe('firm_quote.mismatch')
  })

  it("holds a setup's terms to its quote, for the agent's key", async () => {
    const b = await quotedBooking()
    const terms = enforceableTerms(b.terms)
    const buyer = {
      suppliers: [SELLER],
      categories: [SERVICE_CATEGORY],
      capPerCommitment: b.reserve,
      capOpenReserves: b.reserve,
      pricePeriodLimit: null,
      expiry: (terms.releaseDate / DAY + 1n) * DAY - 1n,
    }
    const c = { agentKey: agent.address, now: NOW + 60n, ceilings: NO_SETUP_CEILINGS }
    expect(setupTermsProblem({ buyer, seller: null, booking: b }, c)).toBeNull()
    const tampered = await quotedBooking({ change: { buyerKey: newKey().address as Hex } })
    expect(setupTermsProblem({ buyer, seller: null, booking: tampered }, c)?.code).toBe(
      'firm_quote.mismatch',
    )
    expect(
      setupTermsProblem({ buyer, seller: null, booking: b }, { ...c, agentKey: newKey().address })
        ?.code,
    ).toBe('firm_quote.mismatch')
  })
})

describe("an ask's terms, held to the listed offer as a thread's opening proposal is", () => {
  const ask = { quantity: 192, unitPrice: usd(1.76), leadTime: HOUR }

  it('takes an opening price at or under the listing on an offer that opens it', () => {
    expect(firmQuoteAskProblem(base, ask)).toBeNull()
    expect(firmQuoteAskProblem(base, { ...ask, unitPrice: base.unitPrice })).toBeNull()
  })

  it('refuses a price over the listing, a term the offer keeps shut and a lead time off its band', () => {
    expect(firmQuoteAskProblem(base, { ...ask, unitPrice: usd(2.3) })).toBe('terms.not_negotiable')
    const shut = { ...base, negotiation: undefined } as ServiceOfferVersion
    expect(firmQuoteAskProblem(shut, ask)).toBe('terms.not_negotiable')
    expect(firmQuoteAskProblem(base, { ...ask, leadTime: 2n * HOUR })).toBe('terms.not_negotiable')
  })

  it('refuses units the version can never quote', () => {
    expect(firmQuoteAskProblem(base, { ...ask, quantity: 201 })).toBe('quantity.out_of_range')
  })
})

describe('a price held while a person decides one booking', () => {
  /** The ask to approve the demo's booking at the price its seller holds. */
  async function heldAsk() {
    const { quote, ...booking } = await quotedBooking()
    if (!quote) throw new Error('the booking carries no quote')
    return {
      kind: 'booking',
      terms: { ...booking, agreementExpiry: quote.signed.message.expiry },
      reason: 'booking_needs_person',
      quote,
    }
  }

  it('is decided a minute before it ends, and an approval lasts to its end', async () => {
    const read = parseApprovalAsk(wire(await heldAsk()))
    if (!read.ok || read.value.kind !== 'booking') throw new Error('the ask reads')
    const { expiry } = quoted().message
    const by = approvalExpiresAt(read.value, NOW)
    expect(by).toBe(expiry - 60n)
    // Approved at the very last moment, it still has that minute to be ordered and funded in.
    expect(bookingApprovalExpiry(read.value, by - 1n)).toBe(expiry)
  })

  it("puts the seller's quote in the ask in place of an agreement, and never both or neither", async () => {
    const ask = await heldAsk()
    const read = parseApprovalAsk(wire(ask))
    expect(read.ok && read.value.kind === 'booking' && 'quote' in read.value).toBe(true)
    expect(parseApprovalAsk(wire({ ...ask, agreement: {} })).ok).toBe(false)
    const { quote: _, ...bare } = ask
    expect(parseApprovalAsk(wire(bare)).ok).toBe(false)
    expect(parseApprovalAsk(wire({ ...bare, agreement: {} })).ok).toBe(true)
  })

  it("names the buyer's business on an ask only where it has one", () => {
    const standing = {
      id: 'ab'.repeat(16),
      buyerKey: agent.address,
      seller: SELLER,
      ask: {
        offer: base,
        quantity: 192,
        unitPrice: base.unitPrice,
        leadTime: HOUR,
        builtAt: NOW,
        commitmentId: COMMITMENT,
        salt: SALT,
      },
      expiresAt: NOW + 120n,
      answer: { kind: 'waiting' },
    }
    expect(firmQuoteAskStandingJson.parse(wire(standing)).buyer).toBeUndefined()
    const named = firmQuoteAskStandingJson.parse(wire({ ...standing, buyer: 'sandbox-buyer' }))
    expect(named.buyer).toBe('sandbox-buyer')
    // Avow lists such an ask only for a reader that says it reads one.
    expect(readsFirmQuoteBuyer('business')).toBe(true)
    expect(readsFirmQuoteBuyer(undefined)).toBe(false)
    expect(readsFirmQuoteBuyer('yes')).toBe(false)
  })
})
