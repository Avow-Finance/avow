import {
  dollars,
  type NegotiationMove,
  type OpenTerm,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  THREAD_PROPOSALS_MAX,
} from '@avow-finance/spec'
import { type Hex, keccak256, stringToHex, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { acceptAtOf, floorOf, privateAcceptAt, sellerBargainMove } from './seller-bargain.js'
import { budgetUnitPrice, wholeCentStep } from './want-opening.js'

const HOUR = 3600n

const base = {
  supplier: 'sandbox-seller',
  item: { name: 'Transcript', summary: 'One hour of audio transcribed' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'A text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: {
    open: ['unitPrice', 'quantity', 'leadTime'],
    leadTime: { min: HOUR, max: 48n * HOUR },
  },
} as unknown as ServiceOfferVersion

const MANDATE_ID = keccak256(stringToHex('seller-bargain-mandate'))

const mandate = (
  negotiable: OpenTerm[] = ['unitPrice'],
  floor = dollars(40),
  mandateId: Hex = MANDATE_ID,
) => ({
  mandateId,
  negotiable,
  limits: [
    {
      category: SERVICE_CATEGORY,
      item: 'Transcript',
      minUnitPrice: floor,
      maxUnitsPerOrder: 10,
      maxUnitsPerDay: 20,
    },
  ],
})

const move = (side: 'buyer' | 'supplier', price: bigint, change: Partial<NegotiationMove> = {}) =>
  ({
    side,
    kind: 'counter',
    quantity: 2,
    unitPrice: price,
    leadTime: 24n * HOUR,
    termsHash: zeroHash,
    ...change,
  }) as NegotiationMove

const rules = { proposalsMax: THREAD_PROPOSALS_MAX }

describe("a selling agent's bargaining rule", () => {
  it('reads its floor from the mandate and keeps its own accept-at price between it and the listing', () => {
    expect(floorOf(base, mandate())).toBe(dollars(40))
    const own = acceptAtOf(base, mandate())
    expect(own).toBe(privateAcceptAt(dollars(40), dollars(50), MANDATE_ID, 'Transcript'))
    expect(own).toBeGreaterThan(dollars(40))
    expect(own).toBeLessThanOrEqual(dollars(50))
    // A price the mandate doesn't let the agent move stays at the listing.
    expect(floorOf(base, mandate(['quantity']))).toBe(dollars(50))
    expect(floorOf(base, null)).toBe(dollars(50))
    // One set under the floor never becomes the floor, which the last counter-offer would show.
    expect(acceptAtOf(base, mandate(), { acceptAt: dollars(30) })).toBe(own)
    // A price kept from before counts only above the floor, and is never over the listing.
    for (const [kept, used] of [
      [dollars(30), own],
      [dollars(40), own],
      [dollars(40) + 1n, dollars(40) + 1n],
      [dollars(90), dollars(50)],
    ] as const) {
      expect(acceptAtOf(base, mandate(), { keptAcceptAt: kept })).toBe(used)
    }
    expect(acceptAtOf(base, null, { keptAcceptAt: dollars(45) })).toBe(dollars(50))
    expect(acceptAtOf(base, mandate(), { acceptAt: dollars(90) })).toBe(dollars(50))
  })

  it('accepts a proposal at or above the accept-at price', () => {
    const head = move('buyer', dollars(45), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: head }],
        head,
        proposals: 1,
        rules,
        mandate: mandate(),
        policy: { acceptAt: dollars(45) },
      }),
    ).toEqual({ move: 'accept' })
  })

  it('counters halfway toward the buyer, never under the accept-at price', () => {
    const head = move('buyer', dollars(44), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: head }],
        head,
        proposals: 1,
        rules,
        mandate: mandate(),
        policy: { acceptAt: dollars(45) },
      }),
    ).toEqual({ move: 'counter', change: { unitPrice: dollars(47) } })
    const low = move('buyer', dollars(20), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: low }],
        head: low,
        proposals: 1,
        rules,
        mandate: mandate(),
        policy: { acceptAt: dollars(45) },
      }),
    ).toEqual({ move: 'counter', change: { unitPrice: dollars(45) } })
  })

  it('counters from its own last ask, and makes its last counter at the accept-at price', () => {
    const opening = move('buyer', dollars(40), { kind: 'propose' })
    const ours = move('supplier', dollars(48))
    const head = move('buyer', dollars(42))
    const moves = [{ move: opening }, { move: ours }, { move: head }]
    expect(
      sellerBargainMove({
        base,
        moves,
        head,
        proposals: 3,
        rules,
        mandate: mandate(),
        policy: { acceptAt: dollars(45) },
      }),
    ).toEqual({ move: 'counter', change: { unitPrice: dollars(45) } })
    const short = { proposalsMax: 4 }
    expect(
      sellerBargainMove({
        base,
        moves,
        head,
        proposals: 3,
        rules: short,
        mandate: mandate(),
        policy: { acceptAt: dollars(46) },
      }),
    ).toEqual({ move: 'counter', change: { unitPrice: dollars(46) } })
  })

  it('accepts at or above its accept-at price once it may counter no more, and declines below it', () => {
    const short = { proposalsMax: 1 }
    const close = (price: bigint) => {
      const head = move('buyer', price, { kind: 'propose' })
      return sellerBargainMove({
        base,
        moves: [{ move: head }],
        head,
        proposals: 1,
        rules: short,
        mandate: mandate(),
        policy: { acceptAt: dollars(45) },
      })
    }
    expect(close(dollars(45))).toEqual({ move: 'accept' })
    // Above the floor and under the accept-at price is declined, so the close shows no floor.
    expect(close(dollars(41))).toEqual({ move: 'decline', reason: 'negotiation.rounds_exhausted' })
    expect(close(dollars(39))).toEqual({ move: 'decline', reason: 'negotiation.rounds_exhausted' })
  })

  it('shows a buyer that bargains low the same moves whatever the floor under the accept-at price', () => {
    // Two sellers list at $50 with the same accept-at price and different floors. A buyer that
    // opens low, counters and probes the last round sees the same thing from each, so nothing it
    // sees tells the floors apart.
    const watch = (floor: bigint) => {
      const m = mandate(['unitPrice'], floor)
      const policy = { acceptAt: dollars(46) }
      const opening = move('buyer', dollars(20), { kind: 'propose' })
      const first = sellerBargainMove({
        base,
        moves: [{ move: opening }],
        head: opening,
        proposals: 1,
        rules: { proposalsMax: 3 },
        mandate: m,
        policy,
      })
      const ours = move('supplier', first.move === 'counter' ? (first.change.unitPrice ?? 0n) : 0n)
      const probes = [dollars(41), dollars(44), dollars(45)].map((price) => {
        const head = move('buyer', price)
        return sellerBargainMove({
          base,
          moves: [{ move: opening }, { move: ours }, { move: head }],
          head,
          proposals: 3,
          rules: { proposalsMax: 3 },
          mandate: m,
          policy,
        })
      })
      return { first, probes }
    }
    expect(watch(dollars(30))).toEqual(watch(dollars(44)))
    expect(watch(dollars(30)).first).toEqual({
      move: 'counter',
      change: { unitPrice: dollars(46) },
    })
  })

  it('works its own accept-at price out from the mandate id, which no buyer sees', () => {
    // The same floor and listing under two mandates give unrelated prices, so the price published
    // by a rule of floor and listing alone, which a buyer could invert, isn't the one used.
    const one = privateAcceptAt(dollars(40), dollars(50), MANDATE_ID, 'Transcript')
    const other = privateAcceptAt(
      dollars(40),
      dollars(50),
      keccak256(stringToHex('another-mandate')),
      'Transcript',
    )
    expect(one).not.toBe(other)
    // The same mandate and item give the same price every time, so threads show one price.
    expect(privateAcceptAt(dollars(40), dollars(50), MANDATE_ID, 'Transcript')).toBe(one)
    // Every price is above the floor and at most the listing, across many mandates.
    for (let i = 0; i < 200; i++) {
      const id = keccak256(stringToHex(`mandate-${i}`))
      const price = privateAcceptAt(dollars(40), dollars(50), id, 'Transcript')
      expect(price).toBeGreaterThan(dollars(40))
      expect(price).toBeLessThanOrEqual(dollars(50))
    }
    // With no span between them the accept-at price is the listing.
    expect(privateAcceptAt(dollars(50), dollars(50), MANDATE_ID, 'Transcript')).toBe(dollars(50))
  })

  it('draws a fresh accept-at price for each listed price, so two listings give no line to the floor', () => {
    // With one share at two listings, a1 = f + s(L1 - f) and a2 = f + s(L2 - f), so a buyer that
    // bargained to the end on both could solve for the floor f. Drawing the listing into the share
    // leaves that solve wrong almost every time.
    const floor = 15_000n
    const [low, high] = [20_000n, 30_000n]
    let found = 0
    for (let i = 0; i < 100; i++) {
      const id = keccak256(stringToHex(`listing-mandate-${i}`))
      const a1 = Number(privateAcceptAt(floor, low, id, 'Summary'))
      const a2 = Number(privateAcceptAt(floor, high, id, 'Summary'))
      const share = (a2 - a1) / Number(high - low)
      const solved = (a1 - share * Number(low)) / (1 - share)
      if (Math.abs(solved - Number(floor)) <= 100) found++
    }
    expect(found).toBeLessThan(5)
  })

  it('puts back a term the mandate keeps fixed, and moves only what it may', () => {
    const opening = move('buyer', dollars(50), { kind: 'propose', quantity: 2 })
    const head = move('buyer', dollars(50), { quantity: 5, leadTime: 2n * HOUR })
    const moves = [
      { move: opening },
      { move: move('supplier', dollars(50), { quantity: 3 }) },
      { move: head },
    ]
    expect(
      sellerBargainMove({
        base,
        moves,
        head,
        proposals: 3,
        rules,
        mandate: mandate(['unitPrice']),
      }),
    ).toEqual({
      move: 'counter',
      change: { quantity: 2, leadTime: 24n * HOUR },
    })
    // With no mandate in force the agent agrees only to the offer's own terms.
    const listed = move('buyer', dollars(50), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: listed }],
        head: listed,
        proposals: 1,
        rules,
        mandate: null,
      }),
    ).toEqual({ move: 'accept' })
  })
})

describe('a counter-offer that totals whole cents', () => {
  const CENT = 10_000n
  /** The seller's counter to `offered`, as its first answer or its last. */
  const counter = (
    listed: bigint,
    quantity: number,
    acceptAt: bigint,
    offered: bigint,
    proposals = 1,
  ) => {
    const head = move('buyer', offered, { quantity })
    const picked = sellerBargainMove({
      base: { ...base, unitPrice: listed },
      moves: [{ move: head }],
      head,
      proposals,
      rules: { proposalsMax: THREAD_PROPOSALS_MAX },
      mandate: mandate(['unitPrice'], 1n),
      policy: { acceptAt },
    } as Parameters<typeof sellerBargainMove>[0])
    return picked.move === 'counter' ? picked.change.unitPrice : picked.move
  }

  it('rounds up to the next price that does, for its accept-at price and a halfway one', () => {
    expect(wholeCentStep(2_000_000n, 192)).toBe(625n)
    // The live run's kind of price, 192 at $1.720001, was $330.240192 in all.
    expect(counter(2_000_000n, 192, 1_720_001n, 1_400_000n)).toBe(1_720_625n)
    expect((1_720_625n * 192n) % CENT).toBe(0n)
    // Halfway from $1.413 to $2 is $1.7065, over a $1.50 accept-at price.
    expect(counter(2_000_000n, 192, 1_500_000n, 1_413_001n)).toBe(1_706_875n)
    // One that totals whole cents already stays as it is.
    expect(counter(2_000_000n, 192, 1_720_000n, 1_400_000n)).toBe(1_720_000n)
  })

  it('never asks above the listing, and still accepts at its accept-at price', () => {
    expect(counter(2_000_001n, 192, 2_000_001n, 1_400_000n)).toBe(2_000_001n)
    expect(counter(2_000_000n, 192, 1_720_001n, 1_720_001n)).toBe('accept')
  })

  it('leaves the price alone where whole cents would take too big a step', () => {
    // Seven calls at two cents move by a cent each to total whole cents, half the listing.
    expect(wholeCentStep(20_000n, 7)).toBeNull()
    expect(counter(20_000n, 7, 17_001n, 12_000n)).toBe(17_001n)
  })

  it('never passes a budget the accept-at price was within', () => {
    for (const listed of [2_000_000n, 990_000n, 20_000n]) {
      for (const quantity of [1, 3, 7, 16, 100, 192, 1_000]) {
        for (let i = 1n; i <= 40n; i++) {
          const acceptAt = (listed * i) / 41n
          const maxTotal = ((listed * 9n) / 10n) * BigInt(quantity)
          const budget = budgetUnitPrice({ unitPrice: listed }, { maxTotal, quantity })
          if (acceptAt <= 1n || acceptAt > budget) continue
          const last = counter(listed, quantity, acceptAt, 1n, THREAD_PROPOSALS_MAX - 1)
          const at = `${listed} ${quantity} ${acceptAt}`
          expect(last, at).toBeGreaterThanOrEqual(acceptAt)
          expect(last, at).toBeLessThanOrEqual(budget)
        }
      }
    }
  })
})
