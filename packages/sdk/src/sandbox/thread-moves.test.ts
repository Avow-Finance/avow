import {
  type NegotiationMove,
  type NegotiationThread,
  offerVersionId,
  openingProposal,
  type ServiceOfferVersion,
  type SignedMove,
  signedMoveProblem,
  type ThreadOrder,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import type { ServicePreflight } from './agent.js'
import { SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import { type ThreadMoveDeps, ThreadMoveRefusal, threadMoves } from './thread-moves.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const id = (byte: string): Hex => `0x${byte.repeat(32)}`
const settlement = {
  arbiter: '0x7b7b7e93b9de1b9cba5123f0570b56eb66c53173' as const,
  day90SupplierShareBps: 5_000,
}

/** Transcription at $50 a unit a day after it's ordered, whose price and lead time can move. */
const base: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: 50_000_000n,
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: { open: ['unitPrice', 'leadTime'], leadTime: { min: 12n * HOUR, max: 72n * HOUR } },
}

const buyerLock = '0x00000000000000000000000000000000000000b2' as const
const domain = { chainId: 42431, verifyingContract: buyerLock }

/** A thread order opened by the buyer's proposal for two units at the listed price and lead time. */
function opened(): ThreadOrder {
  const move = openingProposal({
    thread: id('aa'),
    commitmentId: id('56'),
    base,
    quantity: 2,
    builtAt: NOW,
    expiry: NOW + 240n,
  })
  const thread: NegotiationThread = {
    base,
    buyer: { businessId: BUYER, mandateHash: id('cd') },
    settlement,
    moves: [{ move, signature: '0x01', quote: null, current: null }],
  }
  return {
    orderId: 'f'.repeat(32),
    thread,
    buyer: {
      businessId: BUYER,
      account: '0x00000000000000000000000000000000000000a1',
      lock: buyerLock,
      chainId: domain.chainId,
      mandateHash: id('cd'),
    },
    requestedAt: NOW,
    status: 'open',
  }
}

const passes: ServicePreflight = {
  passes: true,
  price: 0n,
  amounts: {} as never,
  terms: {} as never,
  authorized: {} as never,
}

/** One side's moves over a thread held here, with every move it sends kept. */
function side(o: {
  as: 'buyer' | 'supplier'
  order: ThreadOrder
  published?: ServiceOfferVersion[]
  buyerCheck?: ServicePreflight
  sellerRefuses?: boolean
  /** Avow holds seller's mandates and none for this agent's key. */
  sellerUnsigned?: boolean
  /** When the soonest place frees, as though every place for the day were taken. */
  full?: bigint
  /** What Avow answers a supplier's move with instead of taking it. */
  supplierRefused?: Error
  /** Whether the thread is the order an award of this seller's own auction lets through. */
  awarded?: boolean
  /** A hold that answers with no place, which nothing in the SDK does, for the guard on signing. */
  noPlace?: boolean
}) {
  const signing = privateKeyToAccount(generatePrivateKey())
  const sent: SignedMove[] = []
  const buyerChecks: { offer: ServiceOfferVersion; quantity: number }[] = []
  const sellerHolds: NegotiationMove[] = []
  const sellerChecks: NegotiationMove[] = []
  const signedHashes: Hex[] = []
  /** The orders this agent's folder holds a place for, as `holdSale` and `freePlace` leave it. */
  const places = new Set<string>()
  const answer = (move: SignedMove): ThreadOrder => {
    sent.push(move)
    return { ...o.order, thread: { ...o.order.thread, moves: [...o.order.thread.moves, move] } }
  }
  const deps: ThreadMoveDeps = {
    businessId: o.as === 'buyer' ? BUYER : SELLER,
    readThread: async () => ({ order: o.order, problem: null }),
    sendAsBuyer: async (_id, move) => answer(move),
    sendAsSupplier: async (_id, move) => {
      if (o.supplierRefused) throw o.supplierRefused
      return answer(move)
    },
    agentKey: { sign: async () => '0x02' } as never,
    supplier: () => ({
      signing,
      profile: { businessId: SELLER, signingKey: signing.address } as never,
    }),
    settlement,
    published: async () => o.published ?? [base],
    awarded: async () => o.awarded ?? false,
    checkBuyer: async (c) => {
      buyerChecks.push(c)
      return o.buyerCheck ?? passes
    },
    sellerStanding: async (): Promise<SellerStanding> => ({ state: 'off', notice: '' }),
    holdSale: async (_standing, sale) => {
      if (o.sellerUnsigned) throw new SellerMandateRefusal('seller_mandate.missing', 'missing')
      if (o.sellerRefuses)
        throw new SellerMandateRefusal('seller_mandate.under_price_floor', 'sale')
      if (o.full !== undefined) return { full: o.full }
      if (o.noPlace) return null as never
      sellerHolds.push(sale.proposal)
      const had = places.has(sale.orderId)
      places.add(sale.orderId)
      return {
        undo: async () => {
          if (!had) places.delete(sale.orderId)
        },
      }
    },
    // The check reads the same limits and takes no place.
    checkSale: async (_standing, sale) => {
      if (o.sellerUnsigned) throw new SellerMandateRefusal('seller_mandate.missing', 'missing')
      if (o.sellerRefuses)
        throw new SellerMandateRefusal('seller_mandate.under_price_floor', 'sale')
      if (o.full !== undefined) return { full: o.full }
      sellerChecks.push(sale.proposal)
      return null
    },
    signedTerms: async (_id, hash) => {
      signedHashes.push(hash)
    },
    freePlace: async (orderId) => {
      places.delete(orderId)
    },
    now: () => NOW + 10n,
  }
  return {
    moves: threadMoves(deps),
    sent,
    buyerChecks,
    sellerHolds,
    sellerChecks,
    signedHashes,
    places,
  }
}

/** Whether a move the agent sent is one the thread takes, as Avow checks it. */
const fits = (order: ThreadOrder, move: SignedMove) =>
  signedMoveProblem(order.thread, move, domain, NOW + 10n)

describe("a side's own moves in a thread", () => {
  it('sends a seller’s counter-offer with its agreement to the terms, after its mandate holds it', async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    await seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n, leadTime: 48n * HOUR })
    const [signed] = seller.sent
    if (!signed) throw new Error('nothing sent')
    expect(signed.move).toMatchObject({
      seq: 1,
      side: 'supplier',
      kind: 'counter',
      quantity: 2,
      unitPrice: 45_000_000n,
      leadTime: 48n * HOUR,
    })
    expect(signed.quote?.agreement.termsHash).toBe(signed.move.termsHash)
    expect(fits(order, signed)).toBeNull()
    expect(seller.sellerHolds.map((p) => p.unitPrice)).toEqual([45_000_000n])
    // The agent keeps the hash of the agreement it signed, as it does for a quote.
    expect(seller.signedHashes).toEqual([signed.move.termsHash])
  })

  it("refuses a seller's acceptance or counter-offer once the offer's places for the day are taken", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order, full: NOW + HOUR })
    await expect(seller.moves.acceptProposal(order.orderId)).rejects.toMatchObject({
      reason: 'capacity.exhausted',
      by: 'capacity',
    })
    await expect(
      seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n }),
    ).rejects.toMatchObject({ reason: 'capacity.exhausted' })
    expect(seller.sent).toEqual([])
    expect(seller.signedHashes).toEqual([])
  })

  it('refuses a counter-offer above the listed price, or on a term the offer keeps fixed, and sends nothing', async () => {
    for (const change of [{ unitPrice: 50_000_001n }, { quantity: 3 }]) {
      const order = opened()
      const seller = side({ as: 'supplier', order })
      await expect(seller.moves.counterOffer(order.orderId, change)).rejects.toMatchObject({
        reason: 'terms.not_negotiable',
        by: 'thread',
      })
      expect(seller.sent).toEqual([])
      expect(seller.sellerHolds).toEqual([])
    }
  })

  it("refuses a counter-offer its own seller's mandate refuses, and sends nothing", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order, sellerRefuses: true })
    const refused = seller.moves.counterOffer(order.orderId, { unitPrice: 10_000_000n })
    await expect(refused).rejects.toBeInstanceOf(ThreadMoveRefusal)
    await expect(refused).rejects.toMatchObject({
      reason: 'seller_mandate.under_price_floor',
      by: 'mandate',
    })
    expect(seller.sent).toEqual([])
  })

  it("makes no move for a seller Avow holds no seller's mandate for, and says it waits on one", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order, sellerUnsigned: true })
    for (const move of [
      seller.moves.counterOffer(order.orderId, { unitPrice: 10_000_000n }),
      seller.moves.acceptProposal(order.orderId),
    ]) {
      await expect(move).rejects.toMatchObject({ reason: 'seller_mandate.missing', by: 'mandate' })
      await expect(move).rejects.toThrow(
        /Avow holds no seller's mandate for this agent's signing key.+Nothing was signed or sent/,
      )
    }
    expect(seller.sent).toEqual([])
  })

  it('refuses a move out of turn, and a seller’s move about an offer it no longer publishes', async () => {
    const order = opened()
    const buyer = side({ as: 'buyer', order })
    await expect(
      buyer.moves.counterOffer(order.orderId, { unitPrice: 40_000_000n }),
    ).rejects.toMatchObject({ reason: 'order.out_of_step' })
    const seller = side({ as: 'supplier', order, published: [] })
    await expect(seller.moves.acceptProposal(order.orderId)).rejects.toMatchObject({
      reason: 'offer.withdrawn',
    })
    // A version the seller replaced names the replacement's reason.
    const replaced = side({
      as: 'supplier',
      order,
      published: [{ ...base, unitPrice: 55_000_000n }],
    })
    await expect(replaced.moves.acceptProposal(order.orderId)).rejects.toMatchObject({
      reason: 'offer.superseded',
    })
    expect([...buyer.sent, ...seller.sent, ...replaced.sent]).toEqual([])
  })

  it('lets a seller accept an order on the clearing version an award of its own auction lets through', async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order, published: [], awarded: true })
    await seller.moves.acceptProposal(order.orderId)
    expect(seller.sent.map((m) => m.move.kind)).toEqual(['accept'])
  })

  it("lets the buyer accept the seller's counter-offer once the buyer's mandate holds its terms", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    const countered = await seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n })
    const buyer = side({ as: 'buyer', order: countered })
    await buyer.moves.acceptProposal(countered.orderId)
    const [accepted] = buyer.sent
    if (!accepted) throw new Error('nothing sent')
    const head = countered.thread.moves.at(-1)?.move
    expect(accepted.move).toMatchObject({
      kind: 'accept',
      side: 'buyer',
      termsHash: head?.termsHash,
    })
    expect(accepted.move.expiry <= (head?.expiry ?? 0n)).toBe(true)
    expect(fits(countered, accepted)).toBeNull()
    // The buyer's mandate read the version the counter-offer agrees to.
    expect(buyer.buyerChecks.map((c) => [c.offer.unitPrice, c.quantity])).toEqual([
      [45_000_000n, 2],
    ])
  })

  it("refuses a buyer's acceptance its mandate refuses, and sends nothing", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    const countered = await seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n })
    const refusal: ServicePreflight = {
      passes: false,
      code: 'mandate.over_commitment_cap',
      layer: 'sdk',
      price: null,
      amounts: null,
      terms: null,
    }
    const buyer = side({ as: 'buyer', order: countered, buyerCheck: refusal })
    await expect(buyer.moves.acceptProposal(countered.orderId)).rejects.toMatchObject({
      reason: 'mandate.over_commitment_cap',
      by: 'mandate',
    })
    expect(buyer.sent).toEqual([])
  })

  it("lets the seller accept the buyer's proposal with its agreement", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    await seller.moves.acceptProposal(order.orderId)
    const [accepted] = seller.sent
    if (!accepted) throw new Error('nothing sent')
    expect(accepted.move).toMatchObject({
      kind: 'accept',
      side: 'supplier',
      unitPrice: base.unitPrice,
    })
    expect(fits(order, accepted)).toBeNull()
    expect(seller.sellerHolds).toHaveLength(1)
  })

  it("withdraws the buyer's order with its own decline, and refuses a seller's decline with no reason", async () => {
    const order = opened()
    const buyer = side({ as: 'buyer', order })
    await buyer.moves.declineThread(order.orderId, null)
    const [declined] = buyer.sent
    if (!declined) throw new Error('nothing sent')
    expect(declined.move).toMatchObject({
      kind: 'decline',
      side: 'buyer',
      reason: 'order.withdrawn',
    })
    expect(fits(order, declined)).toBeNull()
    const seller = side({ as: 'supplier', order })
    await expect(seller.moves.declineThread(order.orderId, null)).rejects.toMatchObject({
      reason: 'message.invalid',
    })
  })

  it('names the version this business publishes now in a seller decline for a replaced offer', async () => {
    const order = opened()
    const current = { ...base, unitPrice: 55_000_000n }
    const seller = side({ as: 'supplier', order, published: [current] })
    await seller.moves.declineThread(order.orderId, { reason: 'offer.superseded' })
    const [declined] = seller.sent
    if (!declined) throw new Error('nothing sent')
    expect(declined.move).toMatchObject({
      kind: 'decline',
      reason: 'offer.superseded',
      currentOffer: offerVersionId(current),
    })
    expect(declined.current).toEqual(current)
    expect(fits(order, declined)).toBeNull()
  })

  it('refuses a decline for a replaced offer while the thread is about the version published now', async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    await expect(
      seller.moves.declineThread(order.orderId, { reason: 'offer.superseded' }),
    ).rejects.toMatchObject({ reason: 'message.invalid', by: 'thread' })
    expect(seller.sent).toEqual([])
  })

  it('frees the place a seller’s move took once it declines the thread', async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    const countered = await seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n })
    expect(seller.places.has(order.orderId)).toBe(true)
    const later = side({ as: 'supplier', order: countered })
    later.places.add(order.orderId)
    await later.moves.declineThread(order.orderId, { reason: 'proposal.unacceptable' })
    expect(later.places.has(order.orderId)).toBe(false)
  })

  it('puts back the place a seller’s move took when Avow refuses the move outright', async () => {
    const order = opened()
    const refused = new AvowApiError('The thread moved on', {
      status: 409,
      reason: 'order.out_of_step',
      requestId: id('01'),
      definite: true,
    })
    const seller = side({ as: 'supplier', order, supplierRefused: refused })
    await expect(seller.moves.acceptProposal(order.orderId)).rejects.toBe(refused)
    expect(seller.places.has(order.orderId)).toBe(false)
  })

  it('keeps the place and the signed hash when the send ends with no definite answer', async () => {
    const unclear = [
      new AvowApiError('No answer', {
        status: 502,
        reason: null,
        requestId: id('02'),
        definite: false,
      }),
      new TypeError('fetch failed'),
    ]
    for (const error of unclear) {
      const order = opened()
      const seller = side({ as: 'supplier', order, supplierRefused: error })
      await expect(seller.moves.acceptProposal(order.orderId)).rejects.toBe(error)
      // Avow may still have taken the move, so its place and its agreement stay on record.
      expect(seller.places.has(order.orderId)).toBe(true)
      expect(seller.signedHashes).toHaveLength(1)
      const counter = side({ as: 'supplier', order, supplierRefused: error })
      await expect(
        counter.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n }),
      ).rejects.toBe(error)
      expect(counter.places.has(order.orderId)).toBe(true)
      expect(counter.signedHashes).toHaveLength(1)
    }
  })

  it("checks a seller's counter-offer and acceptance with no place taken, nothing signed and nothing sent", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order })
    const counter = await seller.moves.checkCounterOffer(order.orderId, { unitPrice: 45_000_000n })
    expect(counter).toMatchObject({ side: 'supplier', kind: 'counter', unitPrice: 45_000_000n })
    const accept = await seller.moves.checkAcceptance(order.orderId)
    expect(accept).toMatchObject({ side: 'supplier', kind: 'accept' })
    // Both were held to the seller's mandate and its capacity by the check that writes nothing.
    expect(seller.sellerChecks.map((m) => m.kind)).toEqual(['counter', 'accept'])
    expect(seller.sellerHolds).toEqual([])
    expect([...seller.places]).toEqual([])
    expect(seller.sent).toEqual([])
    expect(seller.signedHashes).toEqual([])
  })

  it('refuses a check as the move itself would be refused', async () => {
    const order = opened()
    const full = side({ as: 'supplier', order, full: NOW + HOUR })
    await expect(full.moves.checkAcceptance(order.orderId)).rejects.toMatchObject({
      reason: 'capacity.exhausted',
      by: 'capacity',
    })
    const refused = side({ as: 'supplier', order, sellerRefuses: true })
    await expect(
      refused.moves.checkCounterOffer(order.orderId, { unitPrice: 45_000_000n }),
    ).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor', by: 'mandate' })
    const unsigned = side({ as: 'supplier', order, sellerUnsigned: true })
    await expect(unsigned.moves.checkAcceptance(order.orderId)).rejects.toMatchObject({
      reason: 'seller_mandate.missing',
    })
    // It isn't the buyer's turn, so its check is refused before its mandate is read.
    const buyer = side({ as: 'buyer', order })
    await expect(buyer.moves.checkAcceptance(order.orderId)).rejects.toMatchObject({
      reason: 'order.out_of_step',
    })
    expect(buyer.buyerChecks).toEqual([])
  })

  it("never signs a seller's move that holds no place, whatever prepared it", async () => {
    const order = opened()
    const seller = side({ as: 'supplier', order, noPlace: true })
    await expect(
      seller.moves.counterOffer(order.orderId, { unitPrice: 45_000_000n }),
    ).rejects.toThrow('signed only once its place is held')
    await expect(seller.moves.acceptProposal(order.orderId)).rejects.toThrow(
      "A supplier's move is held to its own side",
    )
    expect(seller.sent).toEqual([])
    expect(seller.signedHashes).toEqual([])
  })
})
