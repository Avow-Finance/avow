import {
  dollars,
  type NegotiationMove,
  type OpenTerm,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  THREAD_PROPOSALS_MAX,
} from '@avow-finance/spec'
import { zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { acceptAtOf, floorOf, sellerBargainMove } from './seller-bargain.js'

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

const mandate = (negotiable: OpenTerm[] = ['unitPrice'], floor = dollars(40)) => ({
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
  it('reads its floor from the mandate and its accept-at price halfway to the listing', () => {
    expect(floorOf(base, mandate())).toBe(dollars(40))
    expect(acceptAtOf(base, mandate())).toBe(dollars(45))
    // A price the mandate doesn't let the agent move stays at the listing.
    expect(floorOf(base, mandate(['quantity']))).toBe(dollars(50))
    expect(floorOf(base, null)).toBe(dollars(50))
    // A developer's accept-at price is held between the floor and the listing.
    expect(acceptAtOf(base, mandate(), { acceptAt: dollars(30) })).toBe(dollars(40))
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
      }),
    ).toEqual({ move: 'counter', change: { unitPrice: dollars(45) } })
  })

  it('counters from its own last ask, and makes its last counter at the accept-at price', () => {
    const opening = move('buyer', dollars(40), { kind: 'propose' })
    const ours = move('supplier', dollars(48))
    const head = move('buyer', dollars(42))
    const moves = [{ move: opening }, { move: ours }, { move: head }]
    expect(
      sellerBargainMove({ base, moves, head, proposals: 3, rules, mandate: mandate() }),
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

  it('accepts at or above its floor once it may counter no more, and declines below it', () => {
    const short = { proposalsMax: 1 }
    const above = move('buyer', dollars(41), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: above }],
        head: above,
        proposals: 1,
        rules: short,
        mandate: mandate(),
      }),
    ).toEqual({ move: 'accept' })
    const below = move('buyer', dollars(39), { kind: 'propose' })
    expect(
      sellerBargainMove({
        base,
        moves: [{ move: below }],
        head: below,
        proposals: 1,
        rules: short,
        mandate: mandate(),
      }),
    ).toEqual({ move: 'decline', reason: 'negotiation.rounds_exhausted' })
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
