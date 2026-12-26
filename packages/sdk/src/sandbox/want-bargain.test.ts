import {
  type NegotiationThread,
  negotiationRules,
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
  budgetUnitPrice,
  OPENING_BPS,
  openingPrice,
  opensPrice,
  priceStep,
} from './want-opening.js'

const HOUR = 3600n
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
  }
  return { deps, order: () => order, checked, funded }
}

describe('where a buying agent opens a bargain for a want', () => {
  it('opens at 80% of the listing in whole cents, never above the budget’s unit price', () => {
    expect(OPENING_BPS).toBe(8_000n)
    expect(opensPrice(h100)).toBe(true)
    // $400 for 192 units is $2.0833 a unit, $2.08 in whole cents.
    expect(priceStep(h100.unitPrice)).toBe(10_000n)
    expect(budgetUnitPrice(h100, want)).toBe(dollars(2.08))
    expect(openingPrice(h100, want)).toBe(dollars(1.76))
    expect(openingTerms(h100, want)).toEqual({ unitPrice: dollars(1.76) })
    // A budget under 80% of the listing caps the opening at the budget.
    expect(openingPrice(h100, { ...want, maxTotal: dollars(300) })).toBe(dollars(1.56))
    const { negotiation: _open, ...fixed } = h100
    expect(opensPrice(fixed)).toBe(false)
  })
})

describe('a buying agent bargaining for a want', () => {
  it('lands at $2, $384, against a seller whose floor and accept-at price are $2', async () => {
    const m = market(dollars(2))
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.total])).toEqual([
      ['buyer', 'propose', dollars(337.92)],
      ['supplier', 'counter', dollars(384)],
      ['buyer', 'accept', dollars(384)],
    ])
    // The opening and the acceptance each passed the mandate check before they were signed.
    expect(m.checked).toEqual([dollars(1.76), dollars(2)])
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
      'Your agent offered $337.92.',
      'Its agent came down to $384.',
      'Agreed at $384, within your $400 budget.',
    ])
  })

  it('against an accept-at price of $2.10, counters toward the budget and never books over it', async () => {
    const m = market(dollars(2.1))
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    // $2.10 for 192 units is $403.20, over the budget, so the agent counters, the last time at the
    // budget's $2.08, and the seller holds at $2.10 until the thread allows no more. The agent then
    // withdraws with nothing reserved.
    const steps = bargainSteps(outcome.order.thread)
    expect(
      steps.filter((s) => s.side === 'buyer' && s.kind !== 'decline').map((s) => s.unitPrice),
    ).toEqual([dollars(1.76), dollars(1.93), dollars(2.08)])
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
    // $2.0815 for 192 units is $399.648, within $400, but over the $2.08 a setup is sized for, so
    // the agent counters up to $2.08 and withdraws when the seller holds.
    const m = market(2_081_500n)
    const outcome = await bargainForWant(m.deps, { offer: h100, want, pollEvery: 1 })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', dollars(1.76)],
      ['supplier', 'counter', 2_081_500n],
      ['buyer', 'counter', dollars(1.92)],
      ['supplier', 'counter', 2_081_500n],
      ['buyer', 'counter', dollars(2.08)],
      ['supplier', 'counter', 2_081_500n],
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

  it('opens at 1.6 cents and accepts the seller’s 1.8 cent counter, $18 for 1,000 calls', async () => {
    // In whole cents the $18 budget would be 1 cent a call, so the agent could open no higher.
    const m = market(17_000n, call, callMandate)
    const outcome = await bargainForWant(m.deps, { offer: call, want: calls, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice, s.total])).toEqual([
      ['buyer', 'propose', 16_000n, dollars(16)],
      ['supplier', 'counter', 18_000n, dollars(18)],
      ['buyer', 'accept', 18_000n, dollars(18)],
    ])
    // The opening and the acceptance each passed the mandate check before they were signed.
    expect(m.checked).toEqual([16_000n, 18_000n])
    expect(m.funded).toEqual([dollars(18)])
    expect(
      bargainSentences({
        seller: 'Tinderbrook Compute (test business)',
        listedTotal: dollars(20),
        budget: calls.maxTotal,
        steps,
      }),
    ).toEqual([
      'Tinderbrook Compute (test business) asked $20, over your $18 budget.',
      'Your agent offered $16.',
      'Its agent came down to $18.',
      'Agreed at $18, within your $18 budget.',
    ])
  })

  it('opens at 1.2 cents on a $12 budget and withdraws when the seller holds above it', async () => {
    const m = market(17_000n, call, callMandate)
    const outcome = await bargainForWant(m.deps, {
      offer: call,
      want: { ...calls, maxTotal: dollars(12) },
      pollEvery: 1,
    })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', 12_000n],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'counter', 12_000n],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'counter', 12_000n],
      ['supplier', 'counter', 17_000n],
      ['buyer', 'decline', 0n],
    ])
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.funded).toEqual([])
  })

  it('never agrees above the budget’s unit price, even where a finer price fits the total', async () => {
    // 1.8004 cents for 1,000 calls is $18.004, within $18.0049, but over the 1.8 cents a setup is
    // sized for, so the agent counters halfway in hundredths of a cent, then at the budget's unit
    // price, and withdraws when the seller holds.
    const m = market(18_004n, call, callMandate)
    const outcome = await bargainForWant(m.deps, {
      offer: call,
      want: { ...calls, maxTotal: 18_004_900n },
      pollEvery: 1,
    })
    const steps = bargainSteps(outcome.order.thread)
    expect(steps.map((s) => [s.side, s.kind, s.unitPrice])).toEqual([
      ['buyer', 'propose', 16_000n],
      ['supplier', 'counter', 18_004n],
      ['buyer', 'counter', 17_000n],
      ['supplier', 'counter', 18_004n],
      ['buyer', 'counter', 18_000n],
      ['supplier', 'counter', 18_004n],
      ['buyer', 'decline', 0n],
    ])
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(m.funded).toEqual([])
  })
})
