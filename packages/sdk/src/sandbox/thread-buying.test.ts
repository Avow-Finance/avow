import {
  type AuctionAward,
  type NegotiationThread,
  offerVersionId,
  proposalTerms,
  type ServiceOfferVersion,
  type ServiceQuote,
  type SignedMove,
  signedMoveProblem,
  THREAD_MOVE_SECONDS,
  type ThreadOrder,
  type ThreadOrderRequest,
  termsHash,
  termsPrice,
  threadProblem,
  threadStateAt,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it, vi } from 'vitest'
import { AvowApiError } from '../http.js'
import { noIntents } from '../test/no-intents.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import type { ServicePreflight } from './agent.js'
import { choiceOf } from './choices.js'
import type { SellerStanding } from './seller-mandate.js'
import { memoryStore, write } from './store.js'
import {
  AwardOrderRefusal,
  keptAwardOrders,
  type ThreadBuyingDeps,
  threadBuying,
} from './thread-buying.js'
import { type ThreadMoveDeps, ThreadMoveRefusal, threadMoves } from './thread-moves.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const BUYER = 'sandbox-buyer'
const MANDATE: Hex = `0x${'cd'.repeat(32)}`
const FUNDED: Hex = `0x${'aa'.repeat(32)}`
const ACCEPTED: Hex = `0x${'bb'.repeat(32)}`
const settlement = {
  arbiter: '0x7b7b7e93b9de1b9cba5123f0570b56eb66c53173' as const,
  day90SupplierShareBps: 5_000,
}
const buyerLock = '0x00000000000000000000000000000000000000b2' as const
const domain = { chainId: 42431, verifyingContract: buyerLock }

/** An agent's key that signs a move's digest as the SDK's own key does, outside any keychain. */
function agentKeyOf() {
  const account = privateKeyToAccount(generatePrivateKey())
  return {
    accessKeyAddress: account.address,
    sign: ({ hash }: { hash: Hex }) => account.sign({ hash }),
  } as never as ThreadBuyingDeps['agentKey']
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

const passes: ServicePreflight = {
  passes: true,
  price: 0n,
  amounts: {} as never,
  terms: {} as never,
  authorized: {} as never,
}

/**
 * Avow's mailbox for one thread order, held here as Avow holds it: it takes a move only when the
 * thread takes it, and moves the order on as each side reports. `seller` is the seller's agent's
 * own moves over the same thread, and `onRead` runs a step of its own at each read the buyer
 * makes, as a seller answering while the buyer waits would.
 */
function mailbox(
  o: {
    buyerCheck?: ServicePreflight
    onLock?: boolean
    published?: ServiceOfferVersion[]
    intents?: ThreadBuyingDeps['intents']
    /** Whether an approved reserve can still land. */
    mayStillLand?: boolean
    /** What refuses the reserve, when something does. */
    unsettled?: Error
    /** Whether the seller never accepted the reserve in time, as `reportFunded` answers. */
    neverAccepted?: boolean
  } = {},
) {
  let order: ThreadOrder | null = null
  const opened: ThreadOrderRequest[] = []
  const commits: ServiceQuote[] = []
  const recorded: Hex[] = []
  const reports: (Hex | null)[] = []
  const buyerChecks: { offer: ServiceOfferVersion; quantity: number }[] = []
  let onLock = o.onLock ?? false
  let refuseOpen: Error | null = null
  let clock = NOW + 10n
  const buyerKey = agentKeyOf()
  let tamper: ((order: ThreadOrder) => ThreadOrder) | null = null
  const reads: (() => Promise<void>)[] = []

  const restate = (thread: NegotiationThread, now: bigint): ThreadOrder => {
    if (!order) throw new Error('No thread')
    const state = threadStateAt(thread, now).status
    return { ...order, thread, status: state } as ThreadOrder
  }
  const take = (move: SignedMove): ThreadOrder => {
    if (!order) throw new Error('No thread')
    const problem = signedMoveProblem(order.thread, move, domain, NOW + 10n)
    if (problem) throw new Error(`Avow refused the move: ${problem}`)
    order = restate({ ...order.thread, moves: [...order.thread.moves, move] }, NOW + 10n)
    return order
  }
  const read = async () => {
    const step = reads.shift()
    if (step) await step()
    if (!order) {
      throw new AvowApiError('No such thread', {
        status: 404,
        reason: 'order.unknown',
        requestId: `0x${'01'.repeat(32)}`,
        definite: true,
      })
    }
    const shown = tamper ? tamper(order) : order
    return { order: shown, problem: threadProblem(shown.thread, domain) }
  }

  const store = memoryStore()
  const buyerDeps: ThreadBuyingDeps = {
    businessId: BUYER,
    store,
    domain,
    settlement,
    intents: o.intents ?? noIntents,
    agentKey: buyerKey,
    open: async (request) => {
      if (refuseOpen) throw refuseOpen
      opened.push(request)
      // An identical repeat is answered with the thread Avow already holds.
      if (order?.orderId === request.orderId) return order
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
    readThread: read,
    checkBuyer: async (c) => {
      buyerChecks.push(c)
      return o.buyerCheck ?? passes
    },
    held: async () => onLock,
    whatIsHeld: async () =>
      onLock
        ? { at: 'on_lock', state: 'reserved' }
        : o.mayStillLand
          ? { at: 'may_land' }
          : NOTHING_HELD,
    reserve: async ({ commitmentId, quote }) => {
      if (o.unsettled) throw o.unsettled
      let fundedIn: Hex | null = null
      if (!onLock) {
        commits.push(quote)
        onLock = true
        fundedIn = FUNDED
      }
      recorded.push(commitmentId)
      return { ok: true, fundedIn, holds: true }
    },
    reportReserved: async (_id, { fundedIn }) => {
      if (o.neverAccepted) return null
      reports.push(fundedIn)
      if (!order) throw new Error('No thread')
      const reserved: ThreadOrder = {
        ...order,
        status: 'reserved',
        reserve: { fundedIn, amount: '0', acceptBy: NOW + HOUR } as never,
      }
      // The seller accepts on the lock as soon as the reserve is reported, which the next read shows.
      order = { ...reserved, status: 'accepted', acceptedIn: ACCEPTED } as ThreadOrder
      return reserved
    },
    now: () => clock,
  }

  const signing = privateKeyToAccount(generatePrivateKey())
  const moveDeps = (
    as: 'buyer' | 'supplier',
    agentKey: ThreadMoveDeps['agentKey'] = buyerKey,
  ): ThreadMoveDeps => ({
    businessId: as === 'buyer' ? BUYER : SELLER,
    readThread: read,
    sendAsBuyer: async (_id, move) => take(move),
    sendAsSupplier: async (_id, move) => take(move),
    agentKey,
    supplier: () => ({
      signing,
      profile: { businessId: SELLER, signingKey: signing.address } as never,
    }),
    settlement,
    published: async () => o.published ?? [base],
    awarded: async () => false,
    checkBuyer: async () => o.buyerCheck ?? passes,
    sellerStanding: async (): Promise<SellerStanding> => ({ state: 'off', notice: '' }),
    holdSale: async () => ({ undo: async () => {} }),
    signedTerms: async () => {},
    freePlace: async () => {},
    now: () => NOW + 10n,
  })

  return {
    store,
    buyerKey,
    buying: threadBuying(buyerDeps),
    seller: threadMoves(moveDeps('supplier')),
    buyer: threadMoves(moveDeps('buyer')),
    /** The buyer's side of the thread signed by a key that isn't the agent's. */
    otherBuyer: threadMoves(moveDeps('buyer', agentKeyOf())),
    order: () => order,
    opened,
    commits,
    recorded,
    reports,
    buyerChecks,
    /** A step the seller takes the next time the buyer reads the thread. */
    onRead: (step: () => Promise<unknown>) => reads.push(async () => void (await step())),
    refuseOpenWith: (error: Error) => {
      refuseOpen = error
    },
    showAs: (change: (order: ThreadOrder) => ThreadOrder) => {
      tamper = change
    },
    answerOpen: () => {
      refuseOpen = null
    },
    later: (seconds: bigint) => {
      clock += seconds
    },
  }
}

const quick = { pollEvery: 1 }

describe("a buyer's agent opening a thread order", () => {
  it('proposes a lower price, and funds the terms the seller accepts once they check', async () => {
    const m = mailbox()
    const steps: string[] = []
    // The seller accepts while the buyer waits on it.
    m.onRead(() => m.seller.acceptProposal(m.order()?.orderId ?? ''))
    const done = await m.buying.negotiate({
      offer: base,
      quantity: 2,
      terms: { unitPrice: 42_000_000n, leadTime: 48n * HOUR },
      chosen: 'why',
      onStep: (s) => steps.push(s.step),
      ...quick,
    })
    expect(await choiceOf(m.store, m.opened[0]?.proposal.move.commitmentId as Hex)).toBe('why')
    // Sent only after the thread's rules and the buyer's mandate held the proposal.
    expect(
      m.buyerChecks.map((c) => [c.offer.unitPrice, c.offer.rules.leadTime, c.quantity]),
    ).toEqual([[42_000_000n, 48n * HOUR, 2]])
    expect(m.opened[0]?.proposal.move).toMatchObject({
      seq: 0,
      side: 'buyer',
      kind: 'propose',
      quantity: 2,
      unitPrice: 42_000_000n,
      leadTime: 48n * HOUR,
    })
    expect(done.ok).toBe(true)
    expect(steps).toEqual(['opened', 'agreed', 'reserved', 'accepted'])
    const [funded] = m.commits
    if (!funded) throw new Error('nothing funded')
    const thread = m.order()?.thread as NegotiationThread
    const agreed = threadStateAt({ ...thread, moves: thread.moves.slice(0, 2) }, NOW + 10n)
    if (agreed.status !== 'agreed') throw new Error('not agreed')
    const terms = proposalTerms(base, agreed.proposal, settlement)
    expect(funded.terms).toEqual(terms)
    expect(funded.agreement.termsHash).toBe(termsHash(terms, funded.salt))
    expect(m.recorded).toEqual([m.opened[0]?.proposal.move.commitmentId])
    expect(m.reports).toEqual([FUNDED])
    // A thread seen through is forgotten.
    expect(await m.buying.threads()).toEqual([])
  })

  it('waits on the seller, and stops for the buyer when it counters', async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    m.onRead(async () => {})
    m.onRead(() => m.seller.counterOffer(opened.orderId, { unitPrice: 46_000_000n }))
    const outcome = await m.buying.seeThread(opened.orderId, quick)
    expect(outcome).toMatchObject({ ok: false, turn: 'buyer' })
    expect(m.commits).toEqual([])

    // The buyer accepts the counter-offer, and the next call funds it at the seller's price.
    await m.buyer.acceptProposal(opened.orderId)
    const steps: string[] = []
    const done = await m.buying.seeThread(opened.orderId, {
      ...quick,
      onStep: (s) => steps.push(s.step),
    })
    expect(done.ok).toBe(true)
    expect(steps).toEqual(['agreed', 'reserved', 'accepted'])
    expect(m.commits.map((q) => termsPrice(q.terms))).toEqual([92_000_000n])
  })

  it('opens nothing where the same thing was already bought, and signs nothing', async () => {
    const begin = vi.fn(async () => {
      throw new Error('already bought')
    })
    const m = mailbox({ intents: { ...noIntents, begin } })
    const opening = m.buying.negotiate({ offer: base, quantity: 2, words: 'two hours', ...quick })
    await expect(opening).rejects.toThrow('already bought')
    expect(begin).toHaveBeenCalledWith(
      expect.objectContaining({
        ask: expect.objectContaining({ item: base.item.name, quantity: 2 }),
        order: expect.objectContaining({ kind: 'thread' }),
      }),
      expect.objectContaining({ words: 'two hours' }),
    )
    expect(m.opened).toEqual([])
    expect(await m.buying.threads()).toEqual([])
  })

  it('notes when the seller accepted, which the hour of a retry runs from', async () => {
    const accepted = vi.fn(async () => {})
    const m = mailbox({ intents: { ...noIntents, accepted } })
    m.onRead(() => m.seller.acceptProposal(m.order()?.orderId ?? ''))
    expect((await m.buying.negotiate({ offer: base, quantity: 2, ...quick })).ok).toBe(true)
    expect(accepted).toHaveBeenCalledWith(m.opened[0]?.proposal.move.commitmentId)
  })

  it('lets its purchase go once the thread ends with nothing booked', async () => {
    const over = vi.fn(async () => {})
    const m = mailbox({ intents: { ...noIntents, over } })
    m.onRead(() =>
      m.seller.declineThread(m.order()?.orderId ?? '', { reason: 'proposal.unacceptable' }),
    )
    expect((await m.buying.negotiate({ offer: base, quantity: 2, ...quick })).ok).toBe(false)
    expect(over).toHaveBeenCalledWith(m.opened[0]?.proposal.move.commitmentId)
  })

  it('refuses a proposal the offer or the mandate refuses, and signs, keeps and sends nothing', async () => {
    for (const terms of [{ unitPrice: 50_000_001n }, { leadTime: 6n * HOUR }]) {
      const m = mailbox()
      await expect(m.buying.openThread({ offer: base, quantity: 2, terms })).rejects.toMatchObject({
        reason: 'terms.not_negotiable',
        by: 'thread',
      })
      expect(m.opened).toEqual([])
    }
    // An offer that opens nothing takes a proposal at its own terms, and no other.
    const { negotiation: _open, ...fixed } = base
    await expect(
      mailbox().buying.openThread({ offer: fixed, quantity: 1, terms: { unitPrice: 40_000_000n } }),
    ).rejects.toMatchObject({ reason: 'terms.not_negotiable' })
    const refusal: ServicePreflight = {
      passes: false,
      code: 'mandate.over_commitment_cap',
      layer: 'sdk',
      price: null,
      amounts: null,
      terms: null,
    }
    const m = mailbox({ buyerCheck: refusal })
    const refused = m.buying.openThread({ offer: base, quantity: 2 })
    await expect(refused).rejects.toBeInstanceOf(ThreadMoveRefusal)
    await expect(refused).rejects.toMatchObject({
      reason: 'mandate.over_commitment_cap',
      by: 'mandate',
    })
    expect(m.opened).toEqual([])
    expect(await m.buying.threads()).toEqual([])
  })

  it('ends with the reason when the seller declines, and forgets the thread', async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    m.onRead(() => m.seller.declineThread(opened.orderId, { reason: 'proposal.unacceptable' }))
    const outcome = await m.buying.seeThread(opened.orderId, quick)
    expect(outcome).toMatchObject({ ok: false, turn: null, reason: 'proposal.unacceptable' })
    expect(m.commits).toEqual([])
    expect(await m.buying.threads()).toEqual([])
  })

  it("trusts no thread that doesn't open with the proposal it signed, and funds nothing", async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    await m.seller.acceptProposal(opened.orderId)
    // Avow's copy names another buyer.
    m.showAs((order) => ({ ...order, buyer: { ...order.buyer, businessId: 'sandbox-other' } }))
    await expect(m.buying.seeThread(opened.orderId, quick)).rejects.toMatchObject({
      reason: 'message.invalid',
    })
    expect(m.commits).toEqual([])
  })

  it("refuses an agreed thread whose terms don't build under the settlement it expects", async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    // Avow says the thread settles with another arbiter, so the supplier's quote can't fit it.
    m.showAs((order) => ({
      ...order,
      thread: {
        ...order.thread,
        settlement: { ...settlement, arbiter: '0x0000000000000000000000000000000000000009' },
      },
    }))
    await m.seller.acceptProposal(opened.orderId)
    const outcome = await m.buying.seeThread(opened.orderId, quick).catch((e: unknown) => e)
    // The replay refuses it outright, or the quote check does, and nothing is funded either way.
    expect(m.commits).toEqual([])
    expect(JSON.stringify(outcome, (_k, v) => (typeof v === 'bigint' ? `${v}` : v))).toMatch(
      /terms.hash_mismatch|order.terms_changed|message.invalid/,
    )
  })

  it('reports a reserve already on the lock without funding a second', async () => {
    const m = mailbox({ onLock: true })
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    await m.seller.acceptProposal(opened.orderId)
    const done = await m.buying.seeThread(opened.orderId, quick)
    expect(done.ok).toBe(true)
    expect(m.commits).toEqual([])
    expect(m.reports).toEqual([null])
  })

  it('keeps an opening Avow may have taken, and forgets one it refused outright', async () => {
    const answer = (definite: boolean) =>
      new AvowApiError('No answer', {
        status: definite ? 400 : 0,
        reason: definite ? 'message.invalid' : null,
        requestId: `0x${'01'.repeat(32)}`,
        definite,
      })
    const unsure = mailbox()
    unsure.refuseOpenWith(answer(false))
    await expect(unsure.buying.openThread({ offer: base, quantity: 2 })).rejects.toThrow()
    expect(await unsure.buying.threads()).toHaveLength(1)
    const refused = mailbox()
    refused.refuseOpenWith(answer(true))
    await expect(refused.buying.openThread({ offer: base, quantity: 2 })).rejects.toThrow()
    expect(await refused.buying.threads()).toEqual([])
  })

  it('sends a kept opening again when Avow holds no thread for it, and carries it on', async () => {
    const m = mailbox()
    m.refuseOpenWith(
      new AvowApiError('No answer', {
        status: 0,
        reason: null,
        requestId: `0x${'01'.repeat(32)}`,
        definite: false,
      }),
    )
    await expect(m.buying.openThread({ offer: base, quantity: 2 })).rejects.toThrow()
    const [kept] = await m.buying.threads()
    if (!kept) throw new Error('nothing kept')
    m.answerOpen()
    // The first read finds no thread, and the seller accepts once the opening went again.
    m.onRead(async () => {})
    m.onRead(() => m.seller.acceptProposal(kept.orderId))
    const done = await m.buying.seeThread(kept.orderId, quick)
    // The opening that went again is the one the folder kept, byte for byte.
    expect(m.opened).toEqual([kept])
    expect(done.ok).toBe(true)
    expect(m.commits).toHaveLength(1)
  })

  it("funds no agreement whose buyer's acceptance this agent didn't sign", async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    await m.seller.counterOffer(opened.orderId, { unitPrice: 49_000_000n })
    // Avow's copy holds an acceptance of the counter-offer signed by another key.
    await m.otherBuyer.acceptProposal(opened.orderId)
    await expect(m.buying.seeThread(opened.orderId, quick)).rejects.toMatchObject({
      name: 'ThreadCopyRefusal',
      reason: 'message.signature_invalid',
    })
    expect(m.commits).toEqual([])
    expect(m.reports).toEqual([])
  })

  it('reports a reserve on the lock once its agreement lapsed, and lets a bare lapse end', async () => {
    const landed = mailbox({ onLock: true })
    const opened = await landed.buying.openThread({ offer: base, quantity: 2 })
    await landed.seller.acceptProposal(opened.orderId)
    landed.later(THREAD_MOVE_SECONDS * 10n)
    const done = await landed.buying.seeThread(opened.orderId, quick)
    expect(done.ok).toBe(true)
    expect(landed.commits).toEqual([])
    expect(landed.recorded).toEqual([opened.thread.moves[0]?.move.commitmentId])
    expect(landed.reports).toEqual([null])

    const lapsed = mailbox()
    const unfunded = await lapsed.buying.openThread({ offer: base, quantity: 2 })
    await lapsed.seller.acceptProposal(unfunded.orderId)
    lapsed.later(THREAD_MOVE_SECONDS * 10n)
    const ended = await lapsed.buying.seeThread(unfunded.orderId, quick)
    expect(ended).toMatchObject({ ok: false, reason: 'order.expired' })
    expect(lapsed.commits).toEqual([])
    expect(lapsed.reports).toEqual([])
  })

  it("keeps a lapsed thread whose person's approval Avow already used, until the lock settles it", async () => {
    // The reserve may still land, so the thread never ends as one with nothing reserved.
    const used = mailbox({ mayStillLand: true, unsettled: new Error('It may still land') })
    const opened = await used.buying.openThread({ offer: base, quantity: 2 })
    await used.seller.acceptProposal(opened.orderId)
    used.later(THREAD_MOVE_SECONDS * 10n)
    await expect(used.buying.seeThread(opened.orderId, quick)).rejects.toThrow('It may still land')
    expect((await used.buying.threads()).map((r) => r.orderId)).toEqual([opened.orderId])
  })

  it('ends as missed once the seller can no longer accept the reserve', async () => {
    const box = mailbox({ onLock: true, neverAccepted: true })
    const opened = await box.buying.openThread({ offer: base, quantity: 2 })
    await box.seller.acceptProposal(opened.orderId)
    expect(await box.buying.seeThread(opened.orderId, quick)).toMatchObject({
      ok: false,
      reason: 'acceptance.missed',
    })
    // Over for good, so the same thing can be bought again.
    expect(await box.buying.threads()).toEqual([])
  })

  it('funds nothing once it was asked to stop while it read an agreed thread', async () => {
    const m = mailbox()
    const opened = await m.buying.openThread({ offer: base, quantity: 2 })
    const stop = new AbortController()
    // The seller accepts and the run is asked to stop while its read is on the way back.
    m.onRead(async () => {
      await m.seller.acceptProposal(opened.orderId)
      stop.abort(new Error('Stopped seeing the thread through'))
    })
    await expect(
      m.buying.seeThread(opened.orderId, { ...quick, signal: stop.signal }),
    ).rejects.toThrow(/Stopped seeing/)
    expect(m.commits).toEqual([])
    expect(m.reports).toEqual([])
    // The thread is still kept, so a later run or a withdrawal carries it on.
    expect(await m.buying.threads()).toHaveLength(1)
  })

  it('carries on no thread this agent never opened', async () => {
    await expect(mailbox().buying.negotiate({ resume: 'f'.repeat(32), ...quick })).rejects.toThrow(
      /opened no thread order/,
    )
  })
})

/** The fixed-price version an award names, which opens nothing to bargaining. */
const { negotiation: _opens, ...awarded } = base

/** An award to this mailbox's buyer key of 3 units at $44 each, standing for ten minutes. */
const awardTo = (buyerKey: string, at: Partial<AuctionAward> = {}): AuctionAward => ({
  noticeHash: `0x${'e1'.repeat(32)}`,
  round: 0,
  bidHash: `0x${'e2'.repeat(32)}`,
  buyer: BUYER,
  buyerKey: buyerKey.toLowerCase() as Hex,
  supplier: SELLER,
  clearingOffer: offerVersionId({ ...awarded, unitPrice: 44_000_000n }),
  quantity: 3,
  unitPrice: 44_000_000n,
  passedOver: [],
  awardedAt: NOW,
  expiresAt: NOW + 600n,
  ...at,
})

const AWARD_HASH: Hex = `0x${'a7'.repeat(32)}`

describe("a buyer's agent ordering under an award", () => {
  const version = { ...awarded, unitPrice: 44_000_000n }

  it("opens the award's one order at its terms, naming it, and funds what the seller accepts", async () => {
    const m = mailbox({ published: [version] })
    const award = awardTo(m.buyerKey.accessKeyAddress)
    const { orderId, opened } = await m.buying.openAwarded({
      award,
      awardHash: AWARD_HASH,
      offer: version,
      chosen: 'won',
    })
    expect(opened?.orderId).toBe(orderId)
    expect(await choiceOf(m.store, m.opened[0]?.proposal.move.commitmentId as Hex)).toBe('won')
    expect(m.opened[0]?.awardHash).toBe(AWARD_HASH)
    expect(m.opened[0]?.proposal.move).toMatchObject({
      kind: 'propose',
      quantity: 3,
      unitPrice: 44_000_000n,
      leadTime: version.rules.leadTime,
    })
    // Held to the buyer's own mandate before it was signed.
    expect(m.buyerChecks.map((c) => [c.offer.unitPrice, c.quantity])).toEqual([[44_000_000n, 3]])
    m.onRead(() => m.seller.acceptProposal(orderId))
    const done = await m.buying.seeThread(orderId, quick)
    expect(done.ok).toBe(true)
    expect(m.commits.map((q) => termsPrice(q.terms))).toEqual([132_000_000n])
    expect(m.reports).toEqual([FUNDED])
  })

  it('names its purchase by the award, so every machine that orders under it reaches the same one', async () => {
    const begin = vi.fn(async () => ({ purchaseId: '0'.repeat(32), atAvow: true }))
    for (const awardHash of [AWARD_HASH, `0x${'a8'.repeat(32)}`] as const) {
      const m = mailbox({ published: [version], intents: { ...noIntents, begin } })
      const award = awardTo(m.buyerKey.accessKeyAddress)
      const said = { words: 'Transcript', asked: 'three transcripts' }
      await m.buying.openAwarded({ award, awardHash, offer: version, said })
      expect(begin).toHaveBeenLastCalledWith(expect.anything(), {
        ...said,
        newPurchase: awardHash.slice(2, 34),
      })
    }
  })

  it('opens one order under an award from a folder, and carries that one on when asked again', async () => {
    const m = mailbox({ published: [version] })
    const award = awardTo(m.buyerKey.accessKeyAddress)
    const first = await m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version })
    const again = await Promise.all([
      m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version }),
      m.buying.openAwarded({ award, awardHash: AWARD_HASH.toUpperCase() as Hex, offer: version }),
    ])
    expect(again.map((a) => a.orderId)).toEqual([first.orderId, first.orderId])
    expect(again.map((a) => a.opened)).toEqual([null, null])
    expect(m.opened).toHaveLength(1)
    expect(await keptAwardOrders(m.store)).toEqual([
      { awardHash: AWARD_HASH, orderId: first.orderId },
    ])
  })

  it('carries on an order kept under an award when the run stopped before binding it', async () => {
    const m = mailbox({ published: [version] })
    const award = awardTo(m.buyerKey.accessKeyAddress)
    const first = await m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version })
    // As a run that kept the order and stopped before it bound the award leaves the folder.
    await write(m.store, 'award-orders', { orders: [] })
    const again = await m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version })
    expect(again.orderId).toBe(first.orderId)
    expect(m.opened.map((r) => r.orderId)).toEqual([first.orderId, first.orderId])
    expect((await m.buying.threads()).map((r) => r.orderId)).toEqual([first.orderId])
    expect(await keptAwardOrders(m.store)).toEqual([
      { awardHash: AWARD_HASH, orderId: first.orderId },
    ])
  })

  it('refuses an award for another key, a lapsed award or one its mandate refuses, and sends nothing', async () => {
    const other = mailbox({ published: [version] })
    await expect(
      other.buying.openAwarded({
        award: awardTo(agentKeyOf().accessKeyAddress),
        awardHash: AWARD_HASH,
        offer: version,
      }),
    ).rejects.toMatchObject({ name: 'AwardOrderRefusal', reason: 'auction.award_mismatch' })
    // A version the award doesn't name is refused the same way.
    await expect(
      other.buying.openAwarded({
        award: awardTo(other.buyerKey.accessKeyAddress),
        awardHash: AWARD_HASH,
        offer: { ...version, unitPrice: 40_000_000n },
      }),
    ).rejects.toMatchObject({ reason: 'auction.award_mismatch' })
    const lapsed = mailbox({ published: [version] })
    lapsed.later(600n)
    await expect(
      lapsed.buying.openAwarded({
        award: awardTo(lapsed.buyerKey.accessKeyAddress),
        awardHash: AWARD_HASH,
        offer: version,
      }),
    ).rejects.toMatchObject({ reason: 'auction.award_lapsed' })
    const refusal: ServicePreflight = {
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
      price: null,
      amounts: null,
      terms: null,
    }
    const refused = mailbox({ buyerCheck: refusal, published: [version] })
    const tried = refused.buying.openAwarded({
      award: awardTo(refused.buyerKey.accessKeyAddress),
      awardHash: AWARD_HASH,
      offer: version,
    })
    await expect(tried).rejects.toBeInstanceOf(AwardOrderRefusal)
    await expect(tried).rejects.toMatchObject({
      reason: 'mandate.supplier_not_allowed',
      by: 'mandate',
    })
    for (const m of [other, lapsed, refused]) {
      expect(m.opened).toEqual([])
      expect(await keptAwardOrders(m.store)).toEqual([])
      expect(await m.buying.threads()).toEqual([])
    }
  })

  it('forgets an order Avow refused outright, so the award can be ordered afresh', async () => {
    const m = mailbox({ published: [version] })
    const award = awardTo(m.buyerKey.accessKeyAddress)
    m.refuseOpenWith(
      new AvowApiError('Refused', {
        status: 409,
        reason: null,
        requestId: `0x${'01'.repeat(32)}`,
        definite: true,
      }),
    )
    await expect(
      m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version }),
    ).rejects.toThrow()
    expect(await keptAwardOrders(m.store)).toEqual([])
    m.answerOpen()
    const again = await m.buying.openAwarded({ award, awardHash: AWARD_HASH, offer: version })
    expect(again.opened).not.toBeNull()
  })
})
