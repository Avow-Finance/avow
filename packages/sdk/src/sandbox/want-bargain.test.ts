import {
  formatUsd,
  type NegotiationThread,
  negotiationRules,
  proposalLimit,
  type ServiceOfferVersion,
  type SignedMove,
  signedMoveProblem,
  type ThreadOrder,
  termsPrice,
  threadStateAt,
} from '@avow-finance/spec'
import { type Hex, keccak256, stringToHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { noIntents } from '../test/no-intents.js'
import type { ServicePreflight } from './agent.js'
import { sellerBargainMove } from './seller-bargain.js'
import type { SellerStanding } from './seller-mandate.js'
import { memoryStore } from './store.js'
import { type ThreadBuyingDeps, threadBuying } from './thread-buying.js'
import { type ThreadMoveDeps, threadMoves } from './thread-moves.js'
import type { Want } from './want.js'
import { bargainForWant, bargainSentences, bargainSteps, openingTerms } from './want-bargain.js'
import {
  bargainPrices,
  bargainSecret,
  budgetUnitPrice,
  OPENING_BPS,
  openingPrice,
  opensPrice,
  priceStep,
} from './want-opening.js'

const HOUR = 3600n
const SECRET: Hex = `0x${'5e'.repeat(32)}`
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const MANDATE: Hex = `0x${'cd'.repeat(32)}`
const settlement = {
  arbiter: '0x7b7b7e93b9de1b9cba5123f0570b56eb66c53173' as const,
  day90SupplierShareBps: 5_000,
}
const buyerLock = '0x00000000000000000000000000000000000000b2' as const
const domain = { chainId: 42431, verifyingContract: buyerLock }
const dollars = (n: number) => BigInt(Math.round(n * 100)) * 10_000n

/** An H100 hour listed at $2.20 that opens its price, as a test seller sells one. */
const h100: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Test H100 hour', summary: 'A test hour of one H100 GPU from a test business.' },
  currency: 'USD',
  unitPrice: dollars(2.2),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: HOUR,
    maxPerBooking: 192,
    dailyCapacity: 10,
    freeCancelWindow: 15n * 60n,
    lateCancellationBps: 2_000,
    noShowBps: 2_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

/** "8 H100s for 24 hours by Friday, no more than $400." */
const want: Want = {
  what: 'H100',
  quantity: 192,
  deliverBy: NOW + 48n * HOUR,
  maxTotal: dollars(400),
}

/** The seller's mandate as its rule reads it, with a $2 floor on the H100 hour. */
type SellerMandate = Parameters<typeof sellerBargainMove>[0]['mandate']
const sellerMandate: SellerMandate = {
  mandateId: keccak256(stringToHex('want-bargain-seller')),
  limits: [
    {
      category: 'service' as const,
      item: 'Test H100 hour',
      minUnitPrice: dollars(2),
      maxUnitsPerOrder: 192,
      maxUnitsPerDay: 1920,
    },
  ],
  negotiable: ['unitPrice' as const],
}

const passes: ServicePreflight = {
  passes: true,
  price: 0n,
  amounts: {} as never,
  terms: {} as never,
  authorized: {} as never,
}

const keyOf = () => {
  const account = privateKeyToAccount(generatePrivateKey())
  return {
    accessKeyAddress: account.address,
    sign: ({ hash }: { hash: Hex }) => account.sign({ hash }),
  } as never as ThreadBuyingDeps['agentKey']
}

/**
 * Avow's mailbox for one thread, taking a move only when the thread takes it, with a seller that
 * answers on its turn at each read by the SDK's own bargaining rule, with `acceptAt` as its policy.
 * The seller accepts on the lock once the buyer reports its reserve.
 */
function market(acceptAt?: bigint, offer = h100, mandate = sellerMandate) {
  let order: ThreadOrder | null = null
  const buyerKey = keyOf()
  const signing = privateKeyToAccount(generatePrivateKey())
  const checked: bigint[] = []
  const funded: bigint[] = []
  const take = (move: SignedMove): ThreadOrder => {
    if (!order) throw new Error('No thread')
    const problem = signedMoveProblem(order.thread, move, domain, NOW + 10n)
    if (problem) throw new Error(`Avow refused the move: ${problem}`)
    const thread: NegotiationThread = { ...order.thread, moves: [...order.thread.moves, move] }
    order = { ...order, thread, status: threadStateAt(thread, NOW + 10n).status } as ThreadOrder
    return order
  }
  const moveDeps = (as: 'buyer' | 'supplier'): ThreadMoveDeps => ({
    businessId: as === 'buyer' ? BUYER : SELLER,
    readThread: async () => ({ order: order as ThreadOrder, problem: null }),
    sendAsBuyer: async (_id, move) => take(move),
    sendAsSupplier: async (_id, move) => take(move),
    agentKey: buyerKey,
    supplier: () => ({
      signing,
      profile: { businessId: SELLER, signingKey: signing.address } as never,
    }),
    settlement,
    published: async () => [offer],
    awarded: async () => false,
    checkBuyer: async (c) => {
      checked.push(c.offer.unitPrice)
      return passes
    },
    sellerStanding: async (): Promise<SellerStanding> => ({ state: 'off', notice: '' }),
    holdSale: async () => ({ undo: async () => {} }),
    signedTerms: async () => {},
    freePlace: async () => {},
    now: () => NOW + 10n,
  })
  const seller = threadMoves(moveDeps('supplier'))
  const buyer = threadMoves(moveDeps('buyer'))
  const answer = async () => {
    if (order?.status !== 'open') return
    const state = threadStateAt(order.thread, NOW + 10n)
    if (state.status !== 'open' || state.turn !== 'supplier') return
    const picked = sellerBargainMove({
      base: order.thread.base,
      moves: order.thread.moves,
      head: state.head,
      proposals: state.proposals,
      rules: negotiationRules(order.thread.base),
      mandate,
      ...(acceptAt === undefined ? {} : { policy: { acceptAt } }),
    })
    if (picked.move === 'accept') await seller.acceptProposal(order.orderId)
    else if (picked.move === 'counter') await seller.counterOffer(order.orderId, picked.change)
    else await seller.declineThread(order.orderId, { reason: picked.reason })
  }
  const buying = threadBuying({
    mayStillLand: async () => false,
    businessId: BUYER,
    store: memoryStore(),
    domain,
    settlement,
    intents: noIntents,
    agentKey: buyerKey,
    open: async (request) => {
      order = {
        orderId: request.orderId,
        thread: {
          base: request.base,
          buyer: { businessId: BUYER, mandateHash: MANDATE },
          settlement,
          moves: [],
        },
        buyer: {
          businessId: BUYER,
          account: '0x00000000000000000000000000000000000000a1',
          lock: buyerLock,
          chainId: domain.chainId,
          mandateHash: MANDATE,
        },
        requestedAt: NOW,
        status: 'open',
      }
      return take(request.proposal)
    },
    readThread: async () => {
      await answer()
      return { order: order as ThreadOrder, problem: null }
    },
    checkBuyer: async (c) => {
      checked.push(c.offer.unitPrice)
      return passes
    },
    held: async () => false,
    reserve: async ({ quote }) => {
      funded.push(termsPrice(quote.terms))
      return { ok: true, fundedIn: null }
    },
    reportReserved: async () => {
      const reserved = {
        ...(order as ThreadOrder),
        status: 'reserved',
        reserve: { fundedIn: null, amount: '0', acceptBy: NOW + HOUR },
      } as never as ThreadOrder
      order = { ...reserved, status: 'accepted', acceptedIn: null } as ThreadOrder
      return reserved
    },
    now: () => NOW + 10n,
  })
  const deps = {
    negotiate: buying.negotiate,
    counterOffer: buyer.counterOffer,
    acceptProposal: buyer.acceptProposal,
    withdrawThread: async (orderId: string) => buyer.declineThread(orderId, null),
    now: () => NOW + 10n,
    secret: async () => SECRET,
  }
  return { deps, order: () => order, checked, funded }
}

describe('where a buying agent opens a bargain for a want', () => {
  it('opens a thread at 75% to 80% of the budget’s unit price, whatever the listing', () => {
    const secrets = Array.from({ length: 200 }, (_, i) => keccak256(stringToHex(`folder ${i}`)))
    const drawn = secrets.map((secret) => bargainPrices(h100, want, secret))
    // $2.08 a unit is the budget, so an opening is from $1.56 to $1.66 and the last from $1.95.
    for (const { opening, last } of drawn) {
      expect(opening).toBeGreaterThanOrEqual(dollars(1.56))
      expect(opening).toBeLessThanOrEqual(dollars(1.66))
      expect(last).toBeGreaterThanOrEqual(dollars(1.95))
      expect(last).toBeLessThanOrEqual(dollars(2.05))
    }
    // Folders differ, so the same budget opens at many prices and one opening fits many budgets.
    expect(new Set(drawn.map((d) => d.opening)).size).toBeGreaterThan(8)
    // A listing ten times as high, or the same want again, shows a seller nothing more.
    const dearer = { ...h100, unitPrice: dollars(22) }
    expect(bargainPrices(dearer, want, SECRET)).toEqual(bargainPrices(h100, want, SECRET))
    expect(openingTerms(h100, want, SECRET).unitPrice).toBe(
      bargainPrices(h100, want, SECRET).opening,
    )
  })

  it('keeps one secret for a folder, and another for another', async () => {
    const [a, b] = [memoryStore(), memoryStore()]
    const kept = await bargainSecret(a)
    expect(kept).toMatch(/^0x[0-9a-f]{64}$/)
    expect(await bargainSecret(a)).toBe(kept)
    expect(await bargainSecret(b)).not.toBe(kept)
  })

  it('asks a firm quote at 80% of the listing in whole cents, never above the budget’s unit price', () => {
    expect(OPENING_BPS).toBe(8_000n)
    expect(opensPrice(h100)).toBe(true)
    // $400 for 192 units is $2.0833 a unit, $2.08 in whole cents.
    expect(priceStep(h100.unitPrice)).toBe(10_000n)
    expect(budgetUnitPrice(h100, want)).toBe(dollars(2.08))
    expect(openingPrice(h100, want)).toBe(dollars(1.76))
    // A budget under 80% of the listing caps the opening at the budget.
    expect(openingPrice(h100, { ...want, maxTotal: dollars(300) })).toBe(dollars(1.56))
    const { negotiation: _open, ...fixed } = h100
    expect(opensPrice(fixed)).toBe(false)
  })
})

/** Halfway up from one price to another, rounded down to the listing's step. */
const midway = (from: bigint, to: bigint, step: bigint) => ((from + (to - from) / 2n) / step) * step

describe('a buying agent bargaining for a want', () => {
  const { opening, last } = bargainPrices(h100, want, SECRET)

  it('lands at $2, $384, against a seller whose floor and accept-at price are $2', async () => {
    const m = market(dollars(2))
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.total])).toEqual([
      ['buyer', 'propose', opening * 192n],
      ['supplier', 'counter', dollars(384)],
      ['buyer', 'accept', dollars(384)],
    ])
    // The opening and the acceptance each passed the mandate check before they were signed.
    expect(m.checked).toEqual([opening, dollars(2)])
    expect(m.funded).toEqual([dollars(384)])
    expect(
      bargainSentences({
        seller: 'Tinderbrook Compute (test business)',
        listedTotal: dollars(422.4),
        budget: want.maxTotal,
        steps,
      }),
    ).toEqual([
      'Tinderbrook Compute (test business) asked $422.40, over your $400 budget.',
      `Your agent offered ${formatUsd(opening * 192n)}.`,
      'Its agent came down to $384.',
      'Agreed at $384, within your $400 budget.',
    ])
  })

  it('against an accept-at price of $2.10, counters toward the budget and never books over it', async () => {
    const m = market(dollars(2.1))
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    // $2.10 for 192 units is $403.20, over the budget, so the agent works up toward the budget's
    // $2.08 without naming it, and the seller holds at $2.10 until the thread allows no more. The
    // agent then withdraws with nothing reserved.
    const steps = bargainSteps(outcome.order.thread)
    expect(
      steps.filter((s) => s.side === 'buyer' && s.kind !== 'decline').map((s) => s.unitPrice),
    ).toEqual([opening, midway(opening, last, 10_000n), last])
    expect(last).toBeLessThan(dollars(2.08))
    expect(steps.filter((s) => s.side === 'supplier').map((s) => s.unitPrice)).toEqual([
      dollars(2.1),
      dollars(2.1),
      dollars(2.1),
    ])
    expect(outcome).toMatchObject({ ok: false, turn: null, reason: 'order.withdrawn' })
    expect(steps.at(-1)).toMatchObject({ side: 'buyer', kind: 'decline' })
    expect(m.funded).toEqual([])
  })
  it('never agrees above the budget’s unit price, even where a sub-cent price fits the total', async () => {
    // $2.0815 for 192 units is $399.648, which the seller rounds up to $399.72 with $2.081875 a unit.
    // Both are within $400 and over the $2.08 a setup is sized for, so
    // the agent works up under $2.08 and withdraws when the seller holds.
    const m = market(2_081_500n)
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', opening],
      ['supplier', 'counter', 2_081_875n],
      ['buyer', 'counter', midway(opening, last, 10_000n)],
      ['supplier', 'counter', 2_081_875n],
      ['buyer', 'counter', last],
      ['supplier', 'counter', 2_081_875n],
      ['buyer', 'decline', 0n],
    ])
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.funded).toEqual([])
  })
})

/** A call of a test model listed at two cents that opens its price, as a test seller sells one. */
const call: ServiceOfferVersion = {
  ...h100,
  item: { name: 'Test inference call', summary: 'A test model call from a test business.' },
  unitPrice: 20_000n,
  rules: { ...h100.rules, maxPerBooking: 1_000 },
}

/** "1,000 calls by Friday, no more than $18." */
const calls: Want = {
  what: 'inference',
  quantity: 1_000,
  deliverBy: want.deliverBy,
  maxTotal: dollars(18),
}

/** The seller's mandate with a 1.5 cent floor on the call. */
const callMandate: SellerMandate = {
  mandateId: keccak256(stringToHex('want-bargain-call-seller')),
  limits: [
    {
      category: 'service' as const,
      item: 'Test inference call',
      minUnitPrice: 15_000n,
      maxUnitsPerOrder: 1_000,
      maxUnitsPerDay: 10_000,
    },
  ],
  negotiable: ['unitPrice' as const],
}

describe('a buying agent bargaining for an item under a dollar', () => {
  it('rounds to a step no more than a hundredth of the listing, so a cent never stops it', () => {
    expect(priceStep(1_000_000n)).toBe(10_000n)
    expect(priceStep(990_000n)).toBe(1_000n)
    expect(priceStep(20_000n)).toBe(100n)
    expect(priceStep(5_000n)).toBe(10n)
    expect(priceStep(50n)).toBe(1n)
    expect(priceStep(1n)).toBe(1n)
    // $18 for 1,000 calls is 1.8 cents a call, and the agent opens at 1.6 cents, 80% of 2 cents.
    expect(budgetUnitPrice(call, calls)).toBe(18_000n)
    expect(openingPrice(call, calls)).toBe(16_000n)
    // A $12 budget opens at 1.2 cents against the 2-cent listing.
    expect(openingPrice(call, { ...calls, maxTotal: dollars(12) })).toBe(12_000n)
    // $18.0049 is 1.80049 cents a call, rounded down to the hundredth of a cent.
    expect(budgetUnitPrice(call, { ...calls, maxTotal: 18_004_900n })).toBe(18_000n)
  })

  it('opens in hundredths of a cent and accepts a counter within $18 for 1,000 calls', async () => {
    const m = market(17_000n, call, callMandate)
    const { opening } = bargainPrices(call, calls, SECRET)
    // The seller counters halfway down to the opening from its 2 cents, or at the 1.7 it takes.
    const agreed = (opening + 20_000n + 1n) / 2n > 17_000n ? (opening + 20_000n + 1n) / 2n : 17_000n
    const outcome = await bargainForWant(m.deps, { offer: call, want: calls, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice, s.total])).toEqual([
      ['buyer', 'propose', opening, opening * 1_000n],
      ['supplier', 'counter', agreed, agreed * 1_000n],
      ['buyer', 'accept', agreed, agreed * 1_000n],
    ])
    // The opening and the acceptance each passed the mandate check before they were signed.
    expect(agreed).toBeLessThanOrEqual(18_000n)
    expect(m.checked).toEqual([opening, agreed])
    expect(m.funded).toEqual([agreed * 1_000n])
    expect(
      bargainSentences({
        seller: 'Tinderbrook Compute (test business)',
        listedTotal: dollars(20),
        budget: calls.maxTotal,
        steps,
      }),
    ).toEqual([
      'Tinderbrook Compute (test business) asked $20, over your $18 budget.',
      `Your agent offered ${formatUsd(opening * 1_000n)}.`,
      `Its agent came down to ${formatUsd(agreed * 1_000n)}.`,
      `Agreed at ${formatUsd(agreed * 1_000n)}, within your $18 budget.`,
    ])
  })

  it('works up on a $12 budget, never naming its 1.2 cents, and withdraws when the seller holds', async () => {
    const m = market(17_000n, call, callMandate)
    const { opening, last } = bargainPrices(call, { ...calls, maxTotal: dollars(12) }, SECRET)
    expect(last).toBeLessThan(12_000n)
    const outcome = await bargainForWant(m.deps, {
      offer: call,
      want: { ...calls, maxTotal: dollars(12) },
      pollEvery: 1,
    })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', opening],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'counter', midway(opening, last, 100n)],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'counter', last],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'decline', 0n],
    ])
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.funded).toEqual([])
  })

  it('never agrees above the budget’s unit price, even where a finer price fits the total', async () => {
    // 1.8004 cents for 1,000 calls is $18.004, within $18.0049, but over the 1.8 cents a setup is
    // sized for, so the agent works up in hundredths of a cent and withdraws when the seller holds.
    const m = market(18_004n, call, callMandate)
    const { opening, last } = bargainPrices(call, { ...calls, maxTotal: 18_004_900n }, SECRET)
    const outcome = await bargainForWant(m.deps, {
      offer: call,
      want: { ...calls, maxTotal: 18_004_900n },
      pollEvery: 1,
    })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', opening],
      ['supplier', 'counter', 18_010n],
      ['buyer', 'counter', midway(opening, last, 100n)],
      ['supplier', 'counter', 18_010n],
      ['buyer', 'counter', last],
      ['supplier', 'counter', 18_010n],
      ['buyer', 'decline', 0n],
    ])
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.funded).toEqual([])
  })
})

describe('what a private last offer costs a buyer', () => {
  it('closes with every seller whose accept price is within the budget, and never over it', async () => {
    // The seller has the last word only while a thread takes an even number of proposals.
    expect(proposalLimit(negotiationRules(h100)) % 2).toBe(0)
    const budget = budgetUnitPrice(h100, want)
    const { last } = bargainPrices(h100, want, SECRET)
    // The listing is from 6% to far above the $2.08 the budget holds a unit to.
    for (const listed of [dollars(2.2), dollars(2.5), dollars(6)]) {
      const offer = { ...h100, unitPrice: listed }
      for (const acceptAt of [dollars(1.5), last + 1n, budget - 1n, budget, budget + 1n]) {
        const m = market(acceptAt, offer, {
          ...sellerMandate,
          limits: [{ ...sellerMandate.limits[0], minUnitPrice: dollars(1) }],
        } as SellerMandate)
        const outcome = await bargainForWant(m.deps, { offer, want, pollEvery: 1 })
        const at = `${listed} listed, ${acceptAt} accepted`
        expect(outcome.ok, at).toBe(acceptAt <= budget)
        expect(
          m.funded.every((total) => total <= want.maxTotal),
          at,
        ).toBe(true)
        const named = outcome.order.thread.moves.filter(
          ({ move }) =>
            move.side === 'buyer' && (move.kind === 'propose' || move.kind === 'counter'),
        )
        expect(
          named.every(({ move }) => move.unitPrice < budget),
          at,
        ).toBe(true)
      }
    }
  })
})
