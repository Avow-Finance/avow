import {
  type AvowDomain,
  dollars,
  type FirmQuoteAnswerBody,
  type FirmQuoteAsk,
  formatUsd,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  type SetupCeilings,
  setupOptionGoodUntil,
  setupTermsJson,
  setupTermsProblem,
  termsPrice,
  toWire,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { relayLines, setupFactLines } from '../node/want-setup.js'
import type { FirmQuoteAsker, FirmQuoteOutcome, FirmQuoteWithdrawn } from './firm-quote-buying.js'
import { keepFirmQuote } from './firm-quote-kept.js'
import { sellFirmQuote } from './firm-quote-selling.js'
import type { BargainPolicy } from './seller-bargain.js'
import { holdSale, type SellerStanding } from './seller-mandate.js'
import { memoryStore } from './store.js'
import type { SandboxTestSellers } from './test-sellers.js'
import type { Want } from './want.js'
import { bargainPrices } from './want-opening.js'
import {
  beatsOnEveryCount,
  bestPerSeller,
  offerOptions,
  pickedWords,
  rankOptions,
  WANT_BARGAINS_MAX,
  type WantOption,
  withdrawOptions,
} from './want-options.js'
import { pickOf } from './want-pick.js'
import {
  chooseForSetup,
  keptChoice,
  loadPendingWant,
  savePendingWant,
  WANT_DIRECTORY_NEEDS_AUTHORITY,
  type WantSetupChoice,
  type WantSetupDeps,
} from './want-setup.js'

/**
 * The first end-to-end demo with the three test sellers shaped as Avow's testnet lists them: a
 * person asks for 8 H100s for 24 hours, 192 H100 hours, within $400. Tinderbrook lists its H100 hour
 * at $2.20 and accepts at $2.00, $384. Ashgrove lists its H100 SXM hour at $2.30, holds a $1.90
 * floor, accepts at $2.05 and answers the agent's opening there, $393.60. Test Seller One
 * lists its H100 PCIe hour at a fixed $2.10, $403.20, over the budget, so it never fits.
 */

const usd = (d: number) => BigInt(Math.round(d * 1_000_000))
const HOUR = 3600n
const DAY = 86_400n
const NOW = 1_800_000_000n
const FACTORY: AvowDomain = {
  chainId: 42431,
  verifyingContract: '0x00000000000000000000000000000000000fac70',
}
const SETTLEMENT = {
  arbiter: '0x000000000000000000000000000000000000a4b1' as Address,
  day90SupplierShareBps: 5000,
}
const PAYEE: Address = '0x000000000000000000000000000000000000beef'

const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`
const ASHGROVE = `sandbox-${'a5'.repeat(20)}`
const ONE = `sandbox-${'01'.repeat(20)}`
const FOURTH = `sandbox-${'0f'.repeat(20)}`

const RULES = {
  evidence: 'None. This is a test item and nothing is delivered.',
  leadTime: HOUR,
  maxPerBooking: 192,
  dailyCapacity: 3,
  freeCancelWindow: 900n,
  lateCancellationBps: 2_000,
  noShowBps: 2_000,
  payment: { route: 'invoice' as const, dueAfterDelivery: 7n * DAY },
}

interface Seller {
  id: string
  name: string
  offer: ServiceOfferVersion
  /** How its agent answers a firm quote ask, or null for a seller that bargains with no one. */
  policy: BargainPolicy | null
  floor: bigint
}

const h100 = (
  supplier: string,
  name: string,
  price: number,
  open: boolean,
): ServiceOfferVersion => ({
  supplier,
  item: {
    name,
    summary: `A test hour of one ${name.slice(5, -5)} GPU from a test business, where 8 H100s for 24 hours is 192 units.`,
  },
  currency: 'USD',
  unitPrice: usd(price),
  rules: RULES,
  ...(open ? { negotiation: { open: ['unitPrice' as const], leadTime: null } } : {}),
})

const tinderbrook: Seller = {
  id: TINDERBROOK,
  name: 'Tinderbrook Compute (test business)',
  offer: h100(TINDERBROOK, 'Test H100 hour', 2.2, true),
  policy: { firmQuotes: true, acceptAt: usd(2) },
  floor: usd(1.8),
}
const ashgrove: Seller = {
  id: ASHGROVE,
  name: 'Ashgrove Cloud (test business)',
  offer: h100(ASHGROVE, 'Test H100 SXM hour', 2.3, true),
  policy: { firmQuotes: true, acceptAt: usd(2.05) },
  floor: usd(1.9),
}
const one: Seller = {
  id: ONE,
  name: 'Test Seller One (test business)',
  offer: h100(ONE, 'Test H100 PCIe hour', 2.1, false),
  policy: null,
  floor: usd(2.1),
}
const DEMO = [tinderbrook, ashgrove, one]

/** "8 H100s for 24 hours by Friday, no more than $400". */
const want: Want = {
  what: 'H100',
  quantity: 192,
  deliverBy: NOW + 2n * DAY,
  maxTotal: dollars(400),
  offsetMinutes: 540,
  words: '192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400',
}

const SECRET: Hex = `0x${'5e'.repeat(32)}`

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

/** Each seller's mandate: its one item at no less than its floor, its price open to bargaining. */
const mandateOf = (s: Seller): SellerMandate => ({
  mandateId: `0x${'51'.repeat(32)}`,
  businessId: s.id,
  account: '0x00000000000000000000000000000000000acc01',
  signingKey: signing.address.toLowerCase() as Address,
  currency: 'USD',
  limits: [
    {
      category: SERVICE_CATEGORY,
      item: s.offer.item.name,
      minUnitPrice: s.floor,
      maxUnitsPerOrder: 192,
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
})

/**
 * Avow carrying each ask to the seller it names, whose agent answers by the real rule and the real
 * mandate check, and the buyer's withdrawals, with how many asks were waiting at once.
 */
function avow(sellers: readonly Seller[], o: { withdraws?: boolean } = {}) {
  const asked: FirmQuoteAsk[] = []
  const withdrawn: string[] = []
  let waiting = 0
  let most = 0
  let n = 0
  const asker: FirmQuoteAsker = {
    buyerKey: agent.address,
    factory: FACTORY,
    async ask(ask) {
      asked.push(ask)
      waiting += 1
      most = Math.max(most, waiting)
      // Every ask is in flight before any seller answers, as Avow carries them at once.
      await new Promise((done) => setTimeout(done, 5))
      waiting -= 1
      const s = sellers.find((x) => x.id === ask.offer.supplier)
      if (!s?.policy) return { kind: 'not_answering' }
      const answers: FirmQuoteAnswerBody[] = []
      const store = memoryStore()
      const id = (++n).toString(16).padStart(32, '0')
      await sellFirmQuote(
        {
          businessId: s.id,
          published: async () => [s.offer],
          sellerStanding: async () =>
            ({
              state: 'in_force',
              notice: '',
              chain: {
                current: { hash: `0x${'5e'.repeat(32)}`, signed: { message: mandateOf(s) } },
              },
            }) as unknown as SellerStanding,
          signing,
          settlement: SETTLEMENT,
          factory: FACTORY,
          checkSale: async (standing, sale) =>
            holdSale(
              standing,
              { ...sale, signingKey: signing.address, ledger: { unitsToday: 0, outstanding: 0n } },
              NOW,
            ),
          answer: async (_id, body) => {
            answers.push(body)
          },
          keep: (quote, offer) => keepFirmQuote(store, quote, offer, NOW),
          now: () => NOW,
        },
        {
          id,
          buyerKey: agent.address,
          seller: s.id,
          ask,
          expiresAt: NOW + 120n,
          answer: { kind: 'waiting' },
        },
        s.policy,
      )
      const body = answers.at(-1)
      if (!body) return { kind: 'no_answer' }
      return 'quote' in body
        ? { kind: 'quoted', quote: body.quote, askId: id }
        : { kind: 'declined', reason: body.decline }
    },
    ...(o.withdraws === false
      ? {}
      : {
          async withdraw(askId: string): Promise<FirmQuoteWithdrawn> {
            withdrawn.push(askId)
            return { kind: 'withdrawn' }
          },
        }),
  }
  return { asker, asked, withdrawn, most: () => most }
}

function deps(sellers: readonly Seller[], asker: FirmQuoteAsker | null): WantSetupDeps {
  const listed: SandboxTestSellers = {
    listed: true,
    sellers: sellers.map((s) => ({ businessId: s.id, name: s.name, offers: [s.offer] })),
  }
  let n = 0
  return {
    clock: () => NOW,
    testSellers: async () => listed,
    ceilings: async () => TESTNET,
    settlement: async () => SETTLEMENT,
    payeeOf: async () => PAYEE,
    signingKeyOf: async () => signing.address,
    choices: async () => ({
      budget: true,
      options: true,
      businessOptional: false,
      askAbovePrice: false,
    }),
    random: () => `0x${(++n).toString(16).padStart(2, '0').repeat(32)}` as Hex,
    bargainSecret: async () => SECRET,
    ...(asker ? { firmQuote: async () => asker } : {}),
  }
}

const proposed = (c: WantSetupChoice) => {
  if (c.kind !== 'propose' || c.booked === null)
    throw new Error(`expected a booking, got ${c.kind}`)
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

describe("the demo's want, with no business yet", () => {
  it('bargains with both sellers that open their price at once and brings both back, best first', async () => {
    const a = avow(DEMO)
    const choice = proposed(await chooseForSetup(deps(DEMO, a.asker), want, draft))
    // Test Seller One's fixed $403.20 is over the budget, so only the two that bargain were asked.
    expect(a.asked.map((x) => x.offer.supplier)).toEqual([TINDERBROOK, ASHGROVE])
    expect(a.most()).toBe(2)
    // The agent opened with both at the same share of its budget, whatever each lists.
    const { opening } = bargainPrices({ unitPrice: usd(2.2) }, want, SECRET)
    expect(opening).toBeLessThan((want.maxTotal * 8n) / 10n / 192n)
    expect(a.asked.map((x) => x.unitPrice)).toEqual([opening, opening])
    expect(choice.options.map((o) => [o.candidate.supplier.name, o.facts.total])).toEqual([
      ['Tinderbrook Compute (test business)', usd(384)],
      ['Ashgrove Cloud (test business)', usd(393.6)],
    ])
    expect(choice.picked).toBeNull()
    // Nothing is withdrawn before the person picks, since both are offered.
    expect(a.withdrawn).toEqual([])
    expect(choice.withdrawn).toEqual([])
  })

  describe('when a first quote is over the budget', () => {
    /** Lists at $3 an hour, so half way from the agent's opening is over $2.08. */
    const dear = (s: Seller, acceptAt: number): Seller => ({
      ...s,
      offer: { ...s.offer, unitPrice: usd(3) },
      policy: { firmQuotes: true, acceptAt: usd(acceptAt) },
    })
    const { opening, last } = bargainPrices({ unitPrice: usd(3) }, want, SECRET)

    /** Each ask and withdrawal in the order it went, with the wait each ask was given. */
    function logged(sellers: readonly Seller[], asker: FirmQuoteAsker) {
      const log: string[] = []
      const waits: (number | undefined)[] = []
      const nameOf = (id: string) => sellers.find((s) => s.id === id)?.name.split(' ')[0]
      const of = new Map<string, string>()
      return {
        log,
        waits,
        asker: {
          ...asker,
          async ask(ask: FirmQuoteAsk, o?: { waitMs?: number }) {
            const name = nameOf(ask.offer.supplier) ?? ''
            log.push(`ask ${name}`)
            waits.push(o?.waitMs)
            const answer = await asker.ask(ask, o)
            if (answer.kind === 'quoted') of.set(answer.askId ?? '', name)
            return answer
          },
          async withdraw(askId: string): Promise<FirmQuoteWithdrawn> {
            const done = (await asker.withdraw?.(askId)) ?? { kind: 'unavailable' as const }
            log.push(`withdrawn ${of.get(askId)}`)
            return done
          },
        } satisfies FirmQuoteAsker,
      }
    }

    it('asks each such seller once more under the budget, its first quote withdrawn, side by side', async () => {
      const sellers = [dear(tinderbrook, 1.9), dear(ashgrove, 1.9)]
      const a = avow(sellers)
      const l = logged(sellers, a.asker)
      const choice = proposed(await chooseForSetup(deps(sellers, l.asker), want, draft))
      expect(a.asked.map((x) => x.unitPrice)).toEqual([opening, opening, last, last])
      // 94% to 99% of the budget's $2.08, which neither ask names.
      expect(last).toBeGreaterThanOrEqual(usd(1.95))
      expect(last).toBeLessThan(usd(2.08))
      expect(a.most()).toBe(2)
      for (const name of ['Tinderbrook', 'Ashgrove']) {
        expect(l.log.filter((x) => x.endsWith(name))).toEqual([
          `ask ${name}`,
          `withdrawn ${name}`,
          `ask ${name}`,
        ])
      }
      expect(l.waits).toEqual([undefined, undefined, 10_000, 10_000])
      expect(new Set(a.asked.map((x) => x.commitmentId)).size).toBe(4)
      expect(new Set(a.asked.map((x) => x.salt)).size).toBe(4)
      expect(choice.options.map((o) => o.facts.total)).toEqual([last * 192n, last * 192n])
      expect(choice.firmQuote).toMatchObject({
        outcome: 'agreed',
        opening: opening * 192n,
        again: { asked: last * 192n, outcome: 'agreed' },
      })
      expect(choice.withdrawn.map((w) => w.outcome.kind)).toEqual(['withdrawn', 'withdrawn'])
    })

    it('asks no third time, and proposes no booking over the budget', async () => {
      const sellers = [dear(tinderbrook, 2.2)]
      const a = avow(sellers)
      const choice = await chooseForSetup(deps(sellers, a.asker), want, draft)
      if (choice.kind !== 'propose') throw new Error(`it was ${choice.kind}`)
      expect(a.asked.map((x) => x.unitPrice)).toEqual([opening, last])
      expect(choice.booked).toBeNull()
      expect(choice.proposal.booking).toBeUndefined()
      expect(choice.firmQuote).toMatchObject({
        outcome: 'over_budget',
        again: { asked: last * 192n, outcome: 'over_budget' },
      })
      // Both quotes went back, so none is left standing for this key.
      expect(new Set(a.withdrawn).size).toBe(2)
      expect(relayLines(choice, want, SETUP)[0]).toContain(
        `, then once more at ${formatUsd(last * 192n)}, and its agent quoted $`,
      )
    })

    it.each(['failed', 'unavailable'] as const)(
      "doesn't ask again when the first quote's withdrawal is %s",
      async (kind) => {
        const sellers = [dear(tinderbrook, 1.9)]
        const a = avow(sellers)
        const asker: FirmQuoteAsker = {
          ...a.asker,
          withdraw: async () => (kind === 'failed' ? { kind, reason: null } : { kind }),
        }
        const choice = await chooseForSetup(deps(sellers, asker), want, draft)
        expect(a.asked).toHaveLength(1)
        expect(choice).toMatchObject({ booked: null, firmQuote: { outcome: 'over_budget' } })
      },
    )

    /** A seller that quotes the first ask, and a second ask that ends as `second`. */
    async function secondEnds(second: FirmQuoteOutcome) {
      const sellers = [dear(tinderbrook, 1.9)]
      const a = avow(sellers)
      const asker: FirmQuoteAsker = {
        ...a.asker,
        ask: async (ask) => (a.asked.length === 0 ? a.asker.ask(ask) : second),
      }
      const choice = await chooseForSetup(deps(sellers, asker), want, draft)
      if (choice.kind !== 'propose') throw new Error(`it was ${choice.kind}`)
      expect(choice).toMatchObject({ booked: null, firmQuote: { outcome: 'over_budget' } })
      return { a, said: relayLines(choice, want, SETUP)[0] }
    }
    /** Half way from the opening to the listing, which the seller quoted first. */
    const quoted = /and its agent quoted \$[0-9.]+, over your \$400 budget/
    const once = `, then once more at ${formatUsd(last * 192n)}, and `
    const after = ', so nothing is agreed yet and this setup approves no booking.'

    it('withdraws a second ask nobody answered in time, and says which ask the quote answered', async () => {
      const { a, said } = await secondEnds({ kind: 'no_answer', askId: 'ab'.repeat(16) })
      expect(a.withdrawn).toHaveLength(2)
      expect(a.withdrawn[1]).toBe('ab'.repeat(16))
      expect(said).toMatch(quoted)
      expect(said).toContain(`budget${once}had no answer in time${after}`)
    })

    it('says a declined second ask as one, after the quote the first ask got', async () => {
      const { said } = await secondEnds({ kind: 'declined', reason: 'offer.withdrawn' })
      expect(said).toMatch(quoted)
      expect(said).toContain(`budget${once}its agent declined${after}`)
    })

    it('builds the second ask at the moment it goes out', async () => {
      const sellers = [dear(tinderbrook, 1.9)]
      const a = avow(sellers)
      // Each seller takes five seconds to answer.
      const clock = () => NOW + 5n * BigInt(a.asked.length)
      await chooseForSetup({ ...deps(sellers, a.asker), clock }, want, draft)
      expect(a.asked.map((x) => x.builtAt)).toEqual([NOW, NOW + 5n])
    })

    it('asks once where the budget is a single step, since the last price would name it', async () => {
      const sellers = [dear(tinderbrook, 1.9)]
      const a = avow(sellers)
      // A cent a unit, the step a $3 listing is bargained in.
      await chooseForSetup(deps(sellers, a.asker), { ...want, maxTotal: usd(1.92) }, draft)
      expect(a.asked).toHaveLength(1)
    })
  })

  it('asks the seller the person named and no other, though another costs less', async () => {
    const a = avow(DEMO)
    const named = { ...want, seller: 'Ashgrove Cloud', words: `${want.words}, from Ashgrove Cloud` }
    const choice = proposed(await chooseForSetup(deps(DEMO, a.asker), named, draft))
    expect(a.asked.map((x) => x.offer.supplier)).toEqual([ASHGROVE])
    expect(choice.options.map((o) => o.candidate.version.supplier)).toEqual([ASHGROVE])
  })

  it('asks nobody when the person named a seller a want with no business cannot see', async () => {
    const a = avow(DEMO)
    const named = {
      ...want,
      seller: 'Practice GPU Co',
      words: `${want.words}, from Practice GPU Co`,
    }
    await expect(chooseForSetup(deps(DEMO, a.asker), named, draft)).rejects.toMatchObject({
      reason: 'want.seller_unfound',
      message: expect.stringContaining(WANT_DIRECTORY_NEEDS_AUTHORITY),
    })
    expect(a.asked).toEqual([])
  })

  it('shows each option with its total, whether bargained, delivery, free cancel, what is held and until when', async () => {
    const choice = proposed(await chooseForSetup(deps(DEMO, avow(DEMO).asker), want, draft))
    for (const o of choice.options) {
      expect(o.facts.bargained).toBe(true)
      expect(o.facts.deliverBy).toBe(NOW + HOUR)
      expect(o.facts.goodUntil).toBe(setupOptionGoodUntil(o.booked.booking))
      expect(o.facts.held).toBe(o.booked.booking.reserve)
      expect(o.candidate.testBusiness).toBe(true)
    }
    expect(choice.options.map((o) => o.facts.listedTotal)).toEqual([usd(422.4), usd(441.6)])
    const lines = relayLines(choice, want, SETUP)
    expect(lines).toHaveLength(4)
    expect(lines[0]).toMatch(
      /^Tinderbrook Compute \(test business\), \$384 \(listed \$422\.40\), delivered by \d+:\d{2} [ap]m .+, \$76\.80 held\.$/,
    )
    expect(lines[1]).toMatch(
      /^Ashgrove Cloud \(test business\), \$393\.60 \(listed \$441\.60\), delivered by .+, \$78\.72 held\.$/,
    )
    expect(lines[2]).toBe(
      'Pick one at https://example.test/#setup-ab once it shows pairing code ABCD-EFGH.',
    )
    // What the lines leave out, the model hears whole.
    const facts = setupFactLines(choice, want, SETUP).join(' ')
    expect(facts).toMatch(
      /192 units of "Test H100 SXM hour" from Ashgrove Cloud \(test business\) \(\S+\) for \$393\.60, agreed down from \$441\.60, delivered by .+, free to cancel until .+, holding .+, and good until /,
    )
    expect(facts).toContain(
      "Once your person picks, this agent withdraws the other sellers' quotes.",
    )
    expect(lines.join(' ')).not.toMatch(/verified/i)
  })

  it('proposes one setup carrying both, which stands as Avow checks it and hashes the one way', async () => {
    const choice = proposed(await chooseForSetup(deps(DEMO, avow(DEMO).asker), want, draft))
    const terms = {
      ...choice.proposal,
      chainId: FACTORY.chainId,
      seller: null,
    }
    expect(terms.booking.supplier).toBe(TINDERBROOK)
    expect(terms.alternatives?.map((a) => a.booking.supplier)).toEqual([ASHGROVE])
    expect(terms.budget?.suppliers).toEqual(expect.arrayContaining([TINDERBROOK, ASHGROVE]))
    const wire = JSON.parse(JSON.stringify(toWire(terms)))
    expect(setupTermsJson.safeParse(wire).success).toBe(true)
    expect(
      setupTermsProblem(terms, { agentKey: agent.address, now: NOW, ceilings: TESTNET }),
    ).toBeNull()
  })

  it('bargains with at most three sellers at once, the best three by listing', async () => {
    const more = [
      ...DEMO,
      {
        ...tinderbrook,
        id: FOURTH,
        name: 'Fourth Compute (test business)',
        offer: h100(FOURTH, 'Test H100 hour', 2.25, true),
      },
      {
        ...ashgrove,
        id: `sandbox-${'0e'.repeat(20)}`,
        name: 'Fifth Cloud (test business)',
        offer: h100(`sandbox-${'0e'.repeat(20)}`, 'Test H100 hour', 2.4, true),
      },
    ]
    const a = avow(more)
    const choice = proposed(await chooseForSetup(deps(more, a.asker), want, draft))
    expect(WANT_BARGAINS_MAX).toBe(3)
    expect(a.asked).toHaveLength(3)
    expect(a.most()).toBeLessThanOrEqual(3)
    expect(a.asked.map((x) => x.offer.supplier)).toEqual([TINDERBROOK, FOURTH, ASHGROVE])
    // Every option offered is a different seller's, at most three.
    expect(choice.options.length).toBeLessThanOrEqual(3)
    expect(new Set(choice.options.map((o) => o.facts.supplier)).size).toBe(choice.options.length)
  })

  it('ranks on what was agreed, so a fixed listing within budget no longer wins outright', async () => {
    // Test Seller One lists at $2.05, $393.60, inside the budget, and Tinderbrook agrees $384.
    const cheaperOne = { ...one, offer: h100(ONE, 'Test H100 PCIe hour', 2.05, false) }
    const sellers = [tinderbrook, ashgrove, cheaperOne]
    const choice = proposed(await chooseForSetup(deps(sellers, avow(sellers).asker), want, draft))
    expect(choice.options.map((o) => [o.facts.supplier, o.facts.total, o.facts.bargained])).toEqual(
      [
        [TINDERBROOK, usd(384), true],
        [ONE, usd(393.6), false],
        [ASHGROVE, usd(393.6), true],
      ],
    )
    expect(choice.proposal.alternatives).toHaveLength(2)
  })

  it('picks the cheapest alone when the person said so, names what it passed over and withdraws it', async () => {
    const a = avow(DEMO)
    const choice = proposed(
      await chooseForSetup(deps(DEMO, a.asker), { ...want, pick: 'cheapest' }, draft),
    )
    expect(choice.options.map((o) => o.facts.supplier)).toEqual([TINDERBROOK])
    expect(choice.proposal.alternatives).toBeUndefined()
    expect(choice.picked?.by).toBe('asked')
    // Ashgrove's quote was withdrawn explicitly the moment the agent picked.
    expect(choice.withdrawn).toEqual([
      { supplier: ASHGROVE, askId: expect.any(String), outcome: { kind: 'withdrawn' } },
    ])
    expect(a.withdrawn).toHaveLength(1)
    const kept = keptChoice(choice)
    // The one booking kept rests on a firm quote, so cancelling the setup withdraws it too.
    expect(kept.options?.map((k) => k.booked.booking.supplier)).toEqual([TINDERBROOK])
    expect(kept.passedOver).toBe(
      'This agent picked the cheapest, as your person asked, and passed over Ashgrove Cloud (test business) at $393.60.',
    )
    const lines = relayLines(choice, want, SETUP).join(' ')
    expect(lines).toContain('passed over Ashgrove Cloud (test business) at $393.60')
  })

  it('picks alone when one option beats the other on every count, saying the other costs more', async () => {
    // Ashgrove delivers two hours later, cancels free for no time at all and agrees more.
    const slower = {
      ...ashgrove,
      offer: {
        ...ashgrove.offer,
        rules: { ...RULES, leadTime: 3n * HOUR, freeCancelWindow: 0n },
      },
    }
    const sellers = [tinderbrook, slower]
    const a = avow(sellers)
    const choice = proposed(await chooseForSetup(deps(sellers, a.asker), want, draft))
    expect(choice.picked?.by).toBe('dominant')
    expect(choice.options).toHaveLength(1)
    expect(keptChoice(choice).passedOver).toMatch(/^1 other costs more, and none delivers sooner/)
    expect(a.withdrawn).toHaveLength(1)
  })

  it('says plainly when Avow takes no withdrawal, so the ask lapses by itself', async () => {
    const a = avow(DEMO, { withdraws: false })
    const choice = proposed(
      await chooseForSetup(deps(DEMO, a.asker), { ...want, pick: 'soonest' }, draft),
    )
    expect(choice.withdrawn.map((w) => w.outcome.kind)).toEqual(['unavailable'])
    expect(relayLines(choice, want, SETUP).join(' ')).not.toContain('withdrew')
  })

  it('withdraws every quote it was given when choosing fails, and says so', async () => {
    const a = avow(DEMO)
    const failing = {
      ...deps(DEMO, a.asker),
      // Read once a quote came, so both sellers have answered by the time this fails.
      payeeOf: async (supplier: string) => {
        if (supplier === TINDERBROOK) throw new Error('Avow has no such supplier')
        return PAYEE
      },
    }
    await expect(chooseForSetup(failing, want, draft)).rejects.toThrow(
      "Avow has no such supplier. This agent withdrew 2 firm quotes it won't take.",
    )
    expect(a.withdrawn).toHaveLength(2)
  })

  it('withdraws no quote twice when choosing fails after it withdrew some', async () => {
    const a = avow(DEMO)
    const failing: WantSetupDeps = {
      ...deps(DEMO, a.asker),
      clock: () => {
        if (a.withdrawn.length > 0) throw new Error('No clock')
        return NOW
      },
    }
    const picked = chooseForSetup(failing, { ...want, pick: 'cheapest' }, draft)
    await expect(picked).rejects.toThrow(/^No clock\. This agent withdrew 2 firm quotes/)
    expect(a.withdrawn).toHaveLength(2)
    expect(new Set(a.withdrawn).size).toBe(2)
  })

  it('leaves an error as it was when no seller gave a quote', async () => {
    const a = avow(DEMO)
    const down = new Error('Down')
    const failing: WantSetupDeps = {
      ...deps(DEMO, a.asker),
      testSellers: () => Promise.reject(down),
    }
    await expect(chooseForSetup(failing, want, draft)).rejects.toBe(down)
  })

  it('sends one booking where the deployment takes no options, so an older Avow still opens one sheet', async () => {
    const a = avow(DEMO)
    const older = {
      ...deps(DEMO, a.asker),
      choices: async () => ({
        budget: true,
        options: false,
        businessOptional: false,
        askAbovePrice: false,
      }),
    }
    const choice = proposed(await chooseForSetup(older, want, draft))
    expect(choice.proposal.alternatives).toBeUndefined()
    expect(choice.options.map((o) => o.facts.supplier)).toEqual([TINDERBROOK])
    expect(choice.picked?.by).toBe('one_per_setup')
    expect(a.withdrawn).toHaveLength(1)
    expect(keptChoice(choice).passedOver).toBe(
      'Avow takes one booking a setup here, so this agent offers the best by agreed total and passed over Ashgrove Cloud (test business) at $393.60.',
    )
    // The setup is the single-booking one Avow already takes.
    const wire = JSON.parse(
      JSON.stringify(toWire({ ...choice.proposal, chainId: FACTORY.chainId })),
    )
    expect(Object.keys(wire)).not.toContain('alternatives')
    // A deployment that says nothing of choices takes one booking too.
    const { choices: _, ...silent } = deps(DEMO, avow(DEMO).asker)
    expect(
      proposed(await chooseForSetup(silent, want, draft)).proposal.alternatives,
    ).toBeUndefined()
  })

  it('keeps one booking for each seller, its best, when a seller lists two that fit', async () => {
    // Ashgrove also lists a fixed H100 hour at $2.04, $391.68, within the budget.
    const fixed = h100(ASHGROVE, 'Test H100 hour', 2.04, false)
    const both = { ...ashgrove, offer: ashgrove.offer, extra: fixed }
    const sellers = [tinderbrook, both, one]
    const listedDeps = deps(sellers, null)
    const a = avow(sellers)
    const twoOffers: WantSetupDeps = {
      ...listedDeps,
      firmQuote: async () => a.asker,
      testSellers: async () => ({
        listed: true,
        sellers: sellers.map((x) => ({
          businessId: x.id,
          name: x.name,
          offers: x === both ? [x.offer, fixed] : [x.offer],
        })),
      }),
    }
    const choice = proposed(await chooseForSetup(twoOffers, want, draft))
    const suppliers = choice.options.map((o) => o.facts.supplier)
    expect(new Set(suppliers).size).toBe(suppliers.length)
    // Ashgrove's fixed $391.68 beats its bargained $393.60, so its quote is withdrawn.
    expect(choice.options.map((o) => [o.facts.supplier, o.facts.total])).toEqual([
      [TINDERBROOK, usd(384)],
      [ASHGROVE, usd(391.68)],
    ])
    expect(choice.withdrawn.map((w) => w.supplier)).toEqual([ASHGROVE])
    const terms = { ...choice.proposal, chainId: FACTORY.chainId, seller: null }
    expect(
      setupTermsProblem(terms, { agentKey: agent.address, now: NOW, ceilings: TESTNET }),
    ).toBeNull()
  })

  it('asks each seller once even when two of its offers are fits to bargain for', async () => {
    const second = h100(TINDERBROOK, 'Test H100 hour', 2.25, true)
    const sellers = [tinderbrook, ashgrove]
    const a = avow(sellers)
    const d: WantSetupDeps = {
      ...deps(sellers, a.asker),
      testSellers: async () => ({
        listed: true,
        sellers: [
          { businessId: TINDERBROOK, name: tinderbrook.name, offers: [tinderbrook.offer, second] },
          { businessId: ASHGROVE, name: ashgrove.name, offers: [ashgrove.offer] },
        ],
      }),
    }
    await chooseForSetup(d, want, draft)
    expect(a.asked.map((x) => x.offer.supplier)).toEqual([TINDERBROOK, ASHGROVE])
  })

  it('keeps every option in the folder, so the pick is ordered and the rest withdrawn once active', async () => {
    const choice = proposed(await chooseForSetup(deps(DEMO, avow(DEMO).asker), want, draft))
    const store = memoryStore()
    await savePendingWant(store, {
      want,
      offer: choice.candidate.id,
      supplier: choice.candidate.version.supplier,
      booked: choice.booked,
      ...keptChoice(choice),
    })
    const read = await loadPendingWant(store)
    expect(read?.options?.map((k) => [k.booked.booking.supplier, k.askId !== null])).toEqual([
      [TINDERBROOK, true],
      [ASHGROVE, true],
    ])
    expect(
      termsPrice(read?.options?.[1]?.booked.booking.terms ?? choice.booked.booking.terms),
    ).toBe(usd(393.6))
  })
})

describe('options on their own', () => {
  const opt = (o: Partial<WantOption['facts']> & { id: string }): WantOption =>
    ({
      candidate: { id: o.id as Hex, testBusiness: true, supplier: { name: o.id } },
      askId: o.id,
      facts: {
        commitmentId: `0x${o.id}`,
        supplier: o.id,
        total: o.total ?? usd(100),
        listedTotal: o.total ?? usd(100),
        bargained: false,
        held: o.held ?? usd(20),
        deliverBy: o.deliverBy ?? NOW + HOUR,
        freeCancelBy: o.freeCancelBy ?? NOW + 900n,
        goodUntil: NOW + 600n,
      },
    }) as unknown as WantOption

  it('rank by total, then delivery, then free cancellation', () => {
    const a = opt({ id: 'a', total: usd(100), deliverBy: NOW + 2n * HOUR })
    const b = opt({ id: 'b', total: usd(100), deliverBy: NOW + HOUR })
    const c = opt({ id: 'c', total: usd(90) })
    expect(rankOptions([a, b, c]).map((o) => o.facts.supplier)).toEqual(['c', 'b', 'a'])
  })

  it('beat another only when better on every count, so a tie leaves the choice to the person', () => {
    const best = opt({
      id: 'a',
      total: usd(90),
      deliverBy: NOW,
      freeCancelBy: NOW + 1000n,
      held: usd(10),
    })
    const worse = opt({ id: 'b' })
    expect(beatsOnEveryCount(best, worse)).toBe(true)
    const tied = opt({ id: 'c', total: usd(95) })
    expect(beatsOnEveryCount(opt({ id: 'd', total: usd(90) }), tied)).toBe(false)
    expect(offerOptions([opt({ id: 'd', total: usd(90) }), tied], { several: true }).kind).toBe(
      'choose',
    )
    expect(offerOptions([best, worse], { several: true })).toMatchObject({
      kind: 'picked',
      picked: { by: 'dominant' },
    })
  })

  it('pick the cheapest or the soonest the person asked for among every option, not the top three', () => {
    const cheap = opt({ id: 'cheap', total: usd(80), deliverBy: NOW + 5n * HOUR })
    const next = opt({ id: 'next', total: usd(85), deliverBy: NOW + 4n * HOUR })
    const third = opt({ id: 'third', total: usd(90), deliverBy: NOW + 3n * HOUR })
    // The soonest is the dearest, ranked fourth by total, and a pick still finds it.
    const soon = opt({ id: 'soon', total: usd(100), deliverBy: NOW + HOUR })
    const all = [cheap, next, third, soon]
    const facts = (o: WantOption) => ({ total: o.facts.total, deliverBy: o.facts.deliverBy ?? 0n })
    expect(pickOf(all, 'cheapest', facts)).toBe(cheap)
    expect(pickOf(all, 'soonest', facts)).toBe(soon)
    const offered = offerOptions(all, { asked: 'soonest', several: true })
    expect(offered).toMatchObject({ kind: 'picked', picked: { by: 'asked', pick: 'soonest' } })
    if (offered.kind !== 'picked') throw new Error('picked')
    expect(offered.picked.option).toBe(soon)
    expect(pickedWords(offered.picked, (o) => o.facts.supplier)).toBe(
      'This agent picked the soonest delivered, as your person asked, and passed over cheap at $80 and next at $85 and third at $90.',
    )
  })

  it('offer at most three where the deployment takes several, and one alone with nothing passed over', () => {
    const many = ['a', 'b', 'c', 'd'].map((id, i) => opt({ id, total: usd(90 + i) }))
    const offered = offerOptions(many, { several: true })
    expect(offered.kind === 'choose' && offered.options.map((o) => o.facts.supplier)).toEqual([
      'a',
      'b',
      'c',
    ])
    expect(offerOptions([many[0] as WantOption], { several: true })).toMatchObject({
      kind: 'picked',
      picked: { by: 'only', passedOver: [] },
    })
  })

  it('offer the best alone where the deployment takes one booking a setup, naming the rest', () => {
    const many = ['a', 'b', 'c'].map((id, i) => opt({ id, total: usd(90 + i) }))
    const offered = offerOptions(many, { several: false })
    expect(offered).toMatchObject({ kind: 'picked', picked: { by: 'one_per_setup' } })
    if (offered.kind !== 'picked') throw new Error('picked')
    expect(offered.picked.option.facts.supplier).toBe('a')
    expect(pickedWords(offered.picked, (o) => o.facts.supplier)).toBe(
      'Avow takes one booking a setup here, so this agent offers the best by agreed total and passed over b at $91 and c at $92.',
    )
  })

  it("keep each seller's best option alone, so a setup never carries two from one seller", () => {
    const first = opt({ id: 'a', total: usd(90) })
    const same = {
      ...opt({ id: 'a2', total: usd(95) }),
      facts: { ...first.facts, total: usd(95), commitmentId: '0xa2' },
    } as WantOption
    const other = opt({ id: 'b', total: usd(99) })
    expect(bestPerSeller([same, other, first])).toEqual({ kept: [first, other], dropped: [same] })
    const offered = offerOptions([same, other, first], { several: true })
    expect(offered.kind === 'choose' && offered.options).toEqual([first, other])
  })

  it('withdraw each ask they hold, and say failed when a withdrawal throws', async () => {
    const asker = {
      async withdraw(askId: string): Promise<FirmQuoteWithdrawn> {
        if (askId === 'boom') throw new Error('network')
        return { kind: 'withdrawn' }
      },
    }
    expect(
      await withdrawOptions(asker, [
        { askId: 'x', supplier: 'a' },
        { askId: null, supplier: 'listed' },
        { askId: 'boom', supplier: 'b' },
      ]),
    ).toEqual([
      { supplier: 'a', askId: 'x', outcome: { kind: 'withdrawn' } },
      { supplier: 'b', askId: 'boom', outcome: { kind: 'failed', reason: null } },
    ])
    expect(await withdrawOptions(null, [{ askId: 'x', supplier: 'a' }])).toEqual([
      { supplier: 'a', askId: 'x', outcome: { kind: 'unavailable' } },
    ])
  })
})
