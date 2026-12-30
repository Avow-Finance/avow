import {
  type AvowDomain,
  dollars,
  type FirmQuoteAnswerBody,
  type FirmQuoteAsk,
  type FirmQuoteAskStanding,
  firmQuoteProblem,
  formatUsd,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  type SetupCeilings,
  setupBookingJson,
  setupBookingRefreshesFit,
  setupTermsProblem,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, zeroHash } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { firmQuoteSellSentence } from '../node/listen.js'
import { firmQuoteLines, relayLines, setupFactLines } from '../node/want-setup.js'
import type { FirmQuoteAsker, FirmQuoteOutcome } from './firm-quote-buying.js'
import { firmQuotedVersion, keepFirmQuote } from './firm-quote-kept.js'
import { type FirmQuoteSellingDeps, NO_BUSINESS_YET, sellFirmQuote } from './firm-quote-selling.js'
import type { BargainPolicy } from './seller-bargain.js'
import { holdSale, SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import { memoryStore } from './store.js'
import type { SandboxTestSellers } from './test-sellers.js'
import type { Want } from './want.js'
import { bargainPrices } from './want-opening.js'
import { chooseForSetup, type WantSetupChoice, type WantSetupDeps } from './want-setup.js'

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const FACTORY: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'
const ASK_ID = 'ab'.repeat(16)

/** The demo's test H100 hour, listed at $2.20 with its price open to bargaining. */
const listed: ServiceOfferVersion = {
  supplier: TINDERBROOK,
  item: {
    name: 'Test H100 hour',
    summary:
      'A test hour of H100 time from a test business. Nothing is delivered and nothing is billed.',
  },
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

/** "192 H100 hours by Friday, no more than $400". */
const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 2n * DAY,
  maxTotal: dollars(400),
  offsetMinutes: 540,
}

const SECRET: Hex = `0x${'5e'.repeat(32)}`
/** Where the agent opens for this want, a unit and in all, under the folder's secret. */
const OPENING = bargainPrices(listed, want, SECRET).opening
const OPENED_AT = OPENING * 192n

const TESTNET: SetupCeilings = {
  capPerCommitment: dollars(3000),
  capOpenReserves: dollars(10_000),
  lifetime: 90n * DAY,
  dailyLimit: dollars(5000),
  maxOrderValue: dollars(3000),
  maxOutstanding: dollars(10_000),
  sellerLifetime: 90n * DAY,
}

const draft = { business: { legalName: 'Zushi Labs', country: 'JP' }, label: 'Research agent' }
const signing = privateKeyToAccount(generatePrivateKey())
const agent = privateKeyToAccount(generatePrivateKey())

/** The seller's mandate: the H100 hour at no less than `floor`, its price open to bargaining. */
function sellerMandate(floor = usd(1.8), change: Partial<SellerMandate> = {}): SellerMandate {
  return {
    mandateId: `0x${'51'.repeat(32)}`,
    businessId: TINDERBROOK,
    account: '0x00000000000000000000000000000000000acc01',
    signingKey: signing.address.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: 'Test H100 hour',
        minUnitPrice: floor,
        maxUnitsPerOrder: 200,
        maxUnitsPerDay: 1000,
      },
    ],
    maxOrderValue: dollars(3000),
    maxOutstanding: dollars(10_000),
    maxDeliveryHorizon: 7n * DAY,
    minLateCancellationBps: 2000,
    minNoShowBps: 2000,
    maxFreeCancelWindow: DAY,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: ['unitPrice'],
    approvalRule: { kind: 'never' },
    expiry: NOW + 30n * DAY,
    nonce: 1n,
    replaces: null,
    ...change,
  }
}

const MANDATE_HASH: Hex = `0x${'5e'.repeat(32)}`
const inForce = (m: SellerMandate): SellerStanding =>
  ({
    state: 'in_force',
    notice: '',
    chain: { current: { hash: MANDATE_HASH, signed: { message: m } } },
  }) as unknown as SellerStanding

/** The seller's side, answering with the real rule and the real mandate check. */
function seller(o: { standing?: SellerStanding; now?: bigint; offer?: ServiceOfferVersion } = {}) {
  const answers: FirmQuoteAnswerBody[] = []
  const store = memoryStore()
  const deps: FirmQuoteSellingDeps = {
    businessId: TINDERBROOK,
    published: async () => [o.offer ?? listed],
    sellerStanding: async () => o.standing ?? inForce(sellerMandate()),
    signing,
    settlement: SETTLEMENT,
    factory: FACTORY,
    checkSale: async (standing, sale) =>
      holdSale(
        standing,
        {
          terms: sale.terms,
          offer: sale.offer,
          buyer: sale.buyer,
          signingKey: signing.address,
          ledger: { unitsToday: 0, outstanding: 0n },
        },
        o.now ?? NOW,
      ),
    answer: async (_id, body) => {
      answers.push(body)
    },
    keep: (quote, offer) => keepFirmQuote(store, quote, offer, o.now ?? NOW),
    now: () => o.now ?? NOW,
  }
  return { deps, answers, store }
}

const askOf = (ask: FirmQuoteAsk): FirmQuoteAskStanding => ({
  id: ASK_ID,
  buyerKey: agent.address,
  seller: TINDERBROOK,
  ask,
  expiresAt: NOW + 120n,
  answer: { kind: 'waiting' },
})

/**
 * The seller's policy: it answers firm quote asks, at a $2.00 accept-at price its developer set,
 * since the default accept-at price is drawn from the mandate's own id.
 */
const QUOTING: BargainPolicy = { firmQuotes: true, acceptAt: usd(2) }

/** A transport that hands the ask to the seller's side, as Avow will, and reads its one answer. */
function through(
  side: ReturnType<typeof seller>,
  policy: BargainPolicy = QUOTING,
  tamper: (o: FirmQuoteOutcome) => FirmQuoteOutcome = (o) => o,
): FirmQuoteAsker & { asked: FirmQuoteAsk[] } {
  const asked: FirmQuoteAsk[] = []
  return {
    asked,
    buyerKey: agent.address,
    factory: FACTORY,
    async ask(ask) {
      asked.push(ask)
      await sellFirmQuote(side.deps, askOf(ask), policy)
      const body = side.answers.at(-1)
      if (!body) return tamper({ kind: 'no_answer' })
      return tamper(
        'quote' in body
          ? { kind: 'quoted', quote: body.quote }
          : { kind: 'declined', reason: body.decline },
      )
    },
  }
}

function deps(
  asker: FirmQuoteAsker | null,
  o: { clock?: bigint; key?: Address; offer?: ServiceOfferVersion } = {},
) {
  const listedSellers: SandboxTestSellers = {
    listed: true,
    sellers: [
      {
        businessId: TINDERBROOK,
        name: 'Tinderbrook Compute (test business)',
        offers: [o.offer ?? listed],
      },
    ],
  }
  let n = 0
  return {
    clock: () => o.clock ?? NOW,
    testSellers: async () => listedSellers,
    ceilings: async () => TESTNET,
    settlement: async () => SETTLEMENT,
    payeeOf: async () => PAYEE,
    signingKeyOf: async () => o.key ?? signing.address,
    random: () => `0x${(++n).toString(16).padStart(2, '0').repeat(32)}` as Hex,
    bargainSecret: async () => SECRET,
    ...(asker ? { firmQuote: async () => asker } : {}),
  } satisfies WantSetupDeps
}

const proposed = (c: WantSetupChoice) => {
  if (c.kind !== 'propose') throw new Error(`expected a proposal, got ${c.kind}`)
  return c
}

const SETUP = {
  link: 'https://example.test/#setup-ab',
  pairingCode: 'ABCD-EFGH',
  businessName: 'Zushi Labs',
  bookingRefreshes: false,
  budget: null,
  now: NOW,
}

describe('a firm quote before the passkey', () => {
  it('shows no seller the budget, however far over it the listing is', async () => {
    // A listing over 1.25 times the budget once had the ask open at the budget itself.
    for (const unitPrice of [usd(2.2), usd(2.8), usd(9)]) {
      const asker = through(seller())
      await chooseForSetup(deps(asker, { offer: { ...listed, unitPrice } }), want, draft)
      expect(asker.asked.map((a) => a.unitPrice)).toEqual([OPENING])
      expect(OPENING * 192n).toBeLessThanOrEqual((want.maxTotal * 8n) / 10n)
    }
  })

  it('runs the demo: $2.20 listed, an opening under the budget, $2.00 quoted, $384, and one booking at those terms', async () => {
    const side = seller()
    const asker = through(side)
    const choice = proposed(await chooseForSetup(deps(asker), want, draft))

    // The agent opened at 75% to 80% of the budget's $2.08 an hour, and never at the budget.
    expect(OPENING).toBeGreaterThanOrEqual(usd(1.55))
    expect(OPENING).toBeLessThanOrEqual(usd(1.66))
    expect(asker.asked).toHaveLength(1)
    expect(asker.asked[0]?.unitPrice).toBe(OPENING)
    expect(asker.asked[0]?.quantity).toBe(192)
    // The seller's rule countered halfway, held at its accept-at price, $2.00.
    const answered = side.answers[0]
    if (!answered || !('quote' in answered)) throw new Error('expected a quote')
    expect(answered.quote.message.unitPrice).toBe(usd(2))
    expect(answered.quote.message.sellerMandate).toBe(MANDATE_HASH)
    expect(answered.quote.message.buyerKey).toBe(agent.address)

    expect(choice.firmQuote).toEqual({
      outcome: 'agreed',
      opening: OPENED_AT,
      agreed: dollars(384),
      unitPrice: usd(2),
    })
    const booked = choice.booked
    if (!booked) throw new Error('expected a booking')
    const { booking } = booked
    expect(booking.reserve).toBe(usd(76.8))
    expect(booking.quote?.signed.message.termsHash).toBe(booking.termsHash)
    expect(choice.proposal.booking).toBe(booking)
    // The setup is the single booking's: that seller alone, its reserve, and the quote checks.
    expect(choice.proposal.buyer.suppliers).toEqual([TINDERBROOK])
    expect(choice.proposal.buyer.capPerCommitment).toBe(usd(76.8))
    expect(choice.proposal.buyer.capOpenReserves).toBe(usd(76.8))
    expect(
      setupTermsProblem(
        { buyer: choice.proposal.buyer, seller: null, booking },
        { agentKey: agent.address, now: NOW, ceilings: TESTNET },
      ),
    ).toBeNull()
    expect(firmQuoteProblem(booking, { buyerKey: agent.address, now: NOW })).toBeNull()
    // It travels to Avow and back whole.
    expect(setupBookingJson.safeParse(JSON.parse(JSON.stringify(toWire(booking)))).success).toBe(
      true,
    )
    expect(choice.proposal.reasons.buyer?.suppliers).toBe(
      'Tinderbrook Compute (test business) quoted $384 for 192 H100 hours, down from its $422.40 listing',
    )

    // The person hears the agreed price beside the listing and what's held, on one line.
    const relay = relayLines(choice, want, SETUP)
    expect(relay[0]).toMatch(
      /^Tinderbrook Compute \(test business\), \$384 \(listed \$422\.40\), delivered by .+, \$76\.80 held\.$/,
    )
    const facts = setupFactLines(choice, want, SETUP).join(' ')
    expect(facts).toContain('for $384, agreed down from $422.40')
    expect(facts).toContain('so it makes this one booking and no other')
    expect(relay.join(' ')).not.toContain('verified')
    // Where no fresh quote can come, the person hears when the booking lapses. Elsewhere the page
    // refreshes it, so the line isn't needed.
    expect(relay.join(' ')).toContain('this agent has to ask again')
    const refreshing = relayLines(choice, want, { ...SETUP, bookingRefreshes: true }).join(' ')
    expect(refreshing).not.toMatch(/fresh quote|has to ask again|lapses/)
    // The mandate covers every refresh the setup could take, asked for at once.
    expect(
      setupBookingRefreshesFit({
        terms: { buyer: choice.proposal.buyer, booking },
        requestedAt: NOW,
      }),
    ).toBe(true)
  })

  it('keeps the quote, which quotes only the order of exactly that booking while it stands', async () => {
    const side = seller()
    const choice = proposed(await chooseForSetup(deps(through(side)), want, draft))
    const booked = choice.booked
    if (!booked) throw new Error('expected a booking')
    const order = {
      offer: booked.offer,
      quantity: booked.quantity,
      builtAt: booked.builtAt,
      commitmentId: booked.booking.commitmentId,
      salt: booked.booking.salt,
    }
    const at = { published: [listed], signingKey: signing.address, now: NOW, standing: true }
    const lapse = booked.booking.quote?.signed.message.expiry ?? 0n
    const found = { version: booked.offer, expiry: lapse }
    expect(await firmQuotedVersion(side.store, order, at)).toEqual(found)
    expect(await firmQuotedVersion(side.store, { ...order, salt: zeroHash }, at)).toBeNull()
    expect(await firmQuotedVersion(side.store, { ...order, quantity: 191 }, at)).toBeNull()
    const { salt: _, ...unsalted } = order
    expect(await firmQuotedVersion(side.store, unsalted, at)).toBeNull()
    expect(await firmQuotedVersion(side.store, order, { ...at, published: [] })).toBeNull()
    expect(await firmQuotedVersion(side.store, order, { ...at, now: lapse })).toBeNull()
    // A funded order already quoted on it is still accepted once the quote stops standing.
    expect(
      await firmQuotedVersion(side.store, order, { ...at, now: lapse, standing: false }),
    ).toEqual(found)
  })

  it("asks nothing when it has no way to ask, and proposes today's ongoing authority", async () => {
    const choice = proposed(await chooseForSetup(deps(null), want, draft))
    expect(choice.firmQuote).toBeNull()
    expect(choice.booked).toBeNull()
    expect(choice.proposal.booking).toBeUndefined()
  })

  it('falls back and says so when the seller has not opted in', async () => {
    const side = seller()
    const answer = vi.spyOn(side.deps, 'answer')
    const choice = proposed(await chooseForSetup(deps(through(side, {})), want, draft))
    expect(answer).not.toHaveBeenCalled()
    expect(choice.firmQuote).toEqual({ outcome: 'no_answer', opening: OPENED_AT })
    expect(choice.booked).toBeNull()
    expect(choice.proposal.booking).toBeUndefined()
    const relay = relayLines(choice, want, SETUP)
    expect(relay[0]).toBe(
      `This agent asked Tinderbrook Compute (test business) for a firm price, opening at ${formatUsd(OPENED_AT)}, and had no answer in time, so nothing is agreed yet and this setup approves no booking.`,
    )
    expect(relay.join(' ')).not.toContain('agreed $')
  })

  it('answers nothing for a seller that never opted in', async () => {
    const side = seller()
    const ask = {
      offer: listed,
      quantity: 192,
      unitPrice: OPENING,
      leadTime: HOUR,
      builtAt: NOW,
      commitmentId: `0x${'01'.repeat(32)}` as Hex,
      salt: `0x${'02'.repeat(32)}` as Hex,
    }
    expect(await sellFirmQuote(side.deps, askOf(ask))).toEqual({
      step: 'skipped',
      why: 'not_opted_in',
    })
    expect(await sellFirmQuote(side.deps, askOf(ask), { firmQuotes: false })).toEqual({
      step: 'skipped',
      why: 'not_opted_in',
    })
    expect(side.answers).toEqual([])
  })

  it("stops before it signs or sends anything when Avow holds no seller's mandate for its key", async () => {
    const side = seller({ standing: { state: 'missing', notice: '' } })
    const asker = through(side)
    await expect(chooseForSetup(deps(asker), want, draft)).rejects.toBeInstanceOf(
      SellerMandateRefusal,
    )
    expect(side.answers).toEqual([])
  })

  it('falls back when the seller declines, and says the decline plainly', async () => {
    // A mandate that names its buyers can't name a buyer with no business yet.
    const side = seller({ standing: inForce(sellerMandate(usd(1.8), { buyers: ['biz_known'] })) })
    const choice = proposed(await chooseForSetup(deps(through(side)), want, draft))
    expect(side.answers).toEqual([{ decline: 'counterparty.not_eligible' }])
    expect(choice.firmQuote).toEqual({
      outcome: 'declined',
      opening: OPENED_AT,
      reason: 'counterparty.not_eligible',
    })
    expect(choice.booked).toBeNull()
    expect(relayLines(choice, want, SETUP)[0]).toContain('its agent declined')
  })

  it('reads a buyer with no business yet as one no mandate list names', async () => {
    const side = seller({
      standing: inForce(sellerMandate(usd(1.8), { requiresBusinessCheck: true })),
    })
    await chooseForSetup(deps(through(side)), want, draft)
    expect(side.answers).toEqual([{ decline: 'counterparty.not_eligible' }])
    expect(NO_BUSINESS_YET).not.toMatch(/^sandbox-/)
  })

  it('falls back when the quote is over the budget', async () => {
    // A floor of $2.10 and an accept-at price of $2.15 put the quote at $412.80.
    const side = seller({ standing: inForce(sellerMandate(usd(2.1))) })
    const policy = { firmQuotes: true, acceptAt: usd(2.15) }
    const choice = proposed(await chooseForSetup(deps(through(side, policy)), want, draft))
    expect(choice.firmQuote).toEqual({
      outcome: 'over_budget',
      opening: OPENED_AT,
      quoted: usd(412.8),
    })
    expect(choice.booked).toBeNull()
    expect(relayLines(choice, want, SETUP)[0]).toContain(
      'quoted $412.80, over your $400 budget, so nothing is agreed yet',
    )
  })

  it('falls back when Avow carries no firm quote asks', async () => {
    const asker: FirmQuoteAsker = {
      buyerKey: agent.address,
      factory: FACTORY,
      ask: async () => ({ kind: 'unavailable' }),
    }
    const choice = proposed(await chooseForSetup(deps(asker), want, draft))
    expect(choice.firmQuote).toEqual({ outcome: 'unavailable', opening: OPENED_AT })
    expect(choice.booked).toBeNull()
  })

  it("falls back and says the seller doesn't answer when Avow keeps no opt-in for it", async () => {
    const asker: FirmQuoteAsker = {
      buyerKey: agent.address,
      factory: FACTORY,
      ask: async () => ({ kind: 'not_answering' }),
    }
    const choice = proposed(await chooseForSetup(deps(asker), want, draft))
    expect(choice.firmQuote).toEqual({ outcome: 'not_answering', opening: OPENED_AT })
    expect(choice.booked).toBeNull()
    expect(relayLines(choice, want, SETUP)[0]).toContain("doesn't answer firm price asks")
  })

  it('says plainly that Avow refused the ask, with its reason, and never that no answer came', async () => {
    const asker: FirmQuoteAsker = {
      buyerKey: agent.address,
      factory: FACTORY,
      ask: async () => ({ kind: 'refused', reason: 'offer.unknown' }),
    }
    const choice = proposed(await chooseForSetup(deps(asker), want, draft))
    expect(choice.firmQuote).toEqual({
      outcome: 'ask_refused',
      opening: OPENED_AT,
      reason: 'offer.unknown',
    })
    expect(choice.booked).toBeNull()
    expect(choice.proposal.booking).toBeUndefined()
    const relay = relayLines(choice, want, SETUP)
    expect(relay[0]).toBe(
      `This agent asked Tinderbrook Compute (test business) for a firm price, opening at ${formatUsd(OPENED_AT)}, and Avow refused the ask before Tinderbrook Compute (test business) saw it, with offer.unknown (Avow holds no listing of that offer version for this business), so nothing is agreed yet and this setup approves no booking.`,
    )
    expect(relay.join(' ')).not.toContain('no answer')
  })

  it("says an answer from Avow it can't use didn't check, and approves no booking", async () => {
    const asker: FirmQuoteAsker = {
      buyerKey: agent.address,
      factory: FACTORY,
      ask: async () => ({ kind: 'unusable', reason: 'firm_quote.mismatch' }),
    }
    const choice = proposed(await chooseForSetup(deps(asker), want, draft))
    expect(choice.firmQuote).toEqual({
      outcome: 'refused',
      opening: OPENED_AT,
      reason: 'firm_quote.mismatch',
    })
    expect(choice.booked).toBeNull()
    expect(relayLines(choice, want, SETUP)[0]).toContain("its answer didn't check")
  })

  it('refuses a tampered quote and says no price was agreed', async () => {
    const side = seller()
    const tampered = through(side, QUOTING, (o) =>
      o.kind === 'quoted'
        ? { ...o, quote: { ...o.quote, message: { ...o.quote.message, unitPrice: usd(1.8) } } }
        : o,
    )
    const choice = proposed(await chooseForSetup(deps(tampered), want, draft))
    expect(choice.firmQuote).toEqual({
      outcome: 'refused',
      opening: OPENED_AT,
      reason: 'firm_quote.signature_invalid',
    })
    expect(choice.booked).toBeNull()
    expect(firmQuoteLines(choice.firmQuote, choice.candidate, want)[0]).toContain(
      "its answer didn't check",
    )
  })

  it("refuses a quote signed by a key Avow didn't register for the seller", async () => {
    const side = seller()
    const other = privateKeyToAccount(generatePrivateKey()).address
    const choice = proposed(await chooseForSetup(deps(through(side), { key: other }), want, draft))
    expect(choice.firmQuote?.outcome).toBe('refused')
    expect(choice.booked).toBeNull()
  })

  it('refuses a quote for another ask than the one sent', async () => {
    const side = seller()
    const swapped = through(side, QUOTING, (o) => o)
    const ask = swapped.ask.bind(swapped)
    swapped.ask = (a) => ask({ ...a, salt: `0x${'99'.repeat(32)}` })
    const choice = proposed(await chooseForSetup(deps(swapped), want, draft))
    expect(choice.firmQuote).toMatchObject({ outcome: 'refused', reason: 'firm_quote.mismatch' })
  })

  it("falls back to ongoing authority when the quote's booking misses the person's ask", async () => {
    // The offer opens its lead time too, and the seller agrees to the three days the ask names,
    // which delivers a day after the person needs it.
    const slow: ServiceOfferVersion = {
      ...listed,
      negotiation: { open: ['unitPrice', 'leadTime'], leadTime: { min: HOUR, max: 3n * DAY } },
    }
    const side = seller({
      offer: slow,
      standing: inForce(sellerMandate(usd(1.8), { negotiable: ['unitPrice', 'leadTime'] })),
    })
    const later = through(side)
    const ask = later.ask.bind(later)
    later.ask = (a) => ask({ ...a, leadTime: 3n * DAY })
    const choice = proposed(
      await chooseForSetup(deps(later, { offer: slow }), want, {
        ...draft,
        words: '192 H100 hours by Friday, no more than $400',
      }),
    )
    expect(side.answers).toHaveLength(1)
    expect('quote' in (side.answers[0] ?? {})).toBe(true)
    expect(choice.firmQuote).toEqual({
      outcome: 'refused',
      opening: OPENED_AT,
      reason: 'booking.delivery_late',
    })
    // No booking is approved, and the setup still carries the person's ask for its page.
    expect(choice.booked).toBeNull()
    expect(choice.proposal.booking).toBeUndefined()
    expect(choice.proposal.asked).toMatchObject({ deliverBy: want.deliverBy, quantity: 192 })
  })

  it('refuses a quote that stopped standing by the time it arrived', async () => {
    const side = seller()
    // The seller signed in time, and the agent's clock reads past the quote once the answer comes.
    let reads = 0
    const late = { ...deps(through(side)), clock: () => (reads++ === 0 ? NOW : NOW + 10n * 60n) }
    const choice = proposed(await chooseForSetup(late, want, draft))
    expect(side.answers).toHaveLength(1)
    // The quote stands exactly as long as its booking can be approved, so both end together and
    // the setup's own check of the booking refuses first.
    expect(choice.firmQuote).toEqual({
      outcome: 'refused',
      opening: OPENED_AT,
      reason: 'setup.terms_invalid',
    })
    expect(choice.booked).toBeNull()
  })

  it('declines an ask about an offer the folder no longer publishes, and says each answer in a line', async () => {
    const side = seller()
    const ask = {
      offer: { ...listed, unitPrice: usd(2.5) },
      quantity: 192,
      unitPrice: OPENING,
      leadTime: HOUR,
      builtAt: NOW,
      commitmentId: `0x${'01'.repeat(32)}` as Hex,
      salt: `0x${'02'.repeat(32)}` as Hex,
    }
    const declined = await sellFirmQuote(side.deps, askOf(ask), QUOTING)
    expect(side.answers).toEqual([{ decline: 'offer.superseded' }])
    expect(firmQuoteSellSentence(ASK_ID, declined)).toBe(
      `Firm quote ask ${ASK_ID}: declined as offer.superseded.`,
    )
    const quoted = await sellFirmQuote(side.deps, askOf({ ...ask, offer: listed }), QUOTING)
    expect(firmQuoteSellSentence(ASK_ID, quoted)).toBe(
      `Firm quote ask ${ASK_ID}: quoted $384 for 192 units to an agent with no business yet. It's no sale and holds none of today's capacity.`,
    )
    expect(firmQuoteSellSentence(ASK_ID, { step: 'skipped', why: 'not_opted_in' })).toBeNull()
  })

  it('holds the sale to the business that asks, once Avow names it, and says who it quoted', async () => {
    const side = seller()
    const buyers: string[] = []
    const checkSale: typeof side.deps.checkSale = async (_standing, sale) => {
      buyers.push(sale.buyer)
    }
    const ask: FirmQuoteAsk = {
      offer: listed,
      quantity: 192,
      unitPrice: listed.unitPrice,
      leadTime: HOUR,
      builtAt: NOW,
      commitmentId: `0x${'01'.repeat(32)}` as Hex,
      salt: `0x${'02'.repeat(32)}` as Hex,
    }
    const named = { ...askOf(ask), buyer: 'sandbox-buyer' }
    const quoted = await sellFirmQuote({ ...side.deps, checkSale }, named, QUOTING)
    expect(buyers).toEqual(['sandbox-buyer'])
    expect(firmQuoteSellSentence(ASK_ID, quoted)).toContain(
      'to sandbox business sandbox-buyer, whose person decides this one booking while the price holds.',
    )
  })
})
