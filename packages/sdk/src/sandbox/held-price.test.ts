import {
  approvalExpiresAt,
  dollars,
  FIRM_QUOTE_BUYER_READ,
  FIRM_QUOTE_HOLD_LASTS,
  keychainSignatureCheck,
  parseApprovalAsk,
} from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { outcomeRefusal, outcomeSentence } from '../node/services.js'
import { type AskedChain, askingFolder, QUOTE_ASK, REQUEST, SELLER } from '../test/asked-order.js'
import { LOCK } from '../test/sandbox-business.js'
import type { ServiceBuyStep } from './services.js'

/**
 * A booking a person decides while its seller holds the price. The seller's firm quote, the ask, the
 * order and the mandate checks are the SDK's own on both sides. Avow and the chain are stood in for.
 */
const chain = vi.hoisted((): AskedChain => ({ witness: null, onLock: null, profile: null }))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
    getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
  }),
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => keychainSignatureCheck(() => false),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () => ({ active: true, expiry: null, witness: chain.witness }),
}))
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => chain.onLock,
      supplierProfile: async () => chain.profile,
    }),
  }
})

beforeEach(() => {
  chain.onLock = null
})

/** The buyer's folder with a seller that quotes each order as it comes. */
async function holding(caps?: Parameters<typeof askingFolder>[1]) {
  const w = await askingFolder(chain, caps)
  w.seller.answersOrders = true
  const steps: string[] = []
  /** Buys two units, with the person deciding as `decide` says once they're asked. */
  const buy = (decide?: 'approved' | 'declined', o: { signal?: AbortSignal } = {}) =>
    w.buying.buyAtHeldPrice({
      offer: w.version,
      quantity: 2,
      pollEvery: 1,
      ...o,
      onStep: (s: ServiceBuyStep) => {
        steps.push(s.step)
        if (s.step === 'asked' && decide) w.decide(decide)
      },
    })
  return { ...w, steps, buy }
}

const now = () => BigInt(Math.floor(Date.now() / 1000))

describe('a booking a person decides at a price its seller holds', () => {
  it('asks about exactly the held booking, orders nothing until they approve, then books it', async () => {
    const w = await holding()
    const stop = new AbortController()
    const waiting = w.buy(undefined, { signal: stop.signal })
    await vi.waitFor(() => expect(w.steps).toEqual(['asked']))
    expect(w.seen.orders).toEqual([])
    expect(w.seen.reserves).toEqual([])

    const ask = parseApprovalAsk(w.seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking' || !('quote' in ask.value)) {
      throw new Error('no ask with a held price')
    }
    const { terms, quote } = ask.value
    expect(terms).toMatchObject({ supplier: SELLER, reserve: dollars(50) })
    expect(quote.signed.message.commitmentId).toBe(terms.commitmentId)
    // Held for ten minutes, and decided a minute sooner, so there's time to order.
    const left = quote.signed.message.expiry - now()
    expect(left).toBeGreaterThan(FIRM_QUOTE_HOLD_LASTS - 10n)
    expect(left).toBeLessThanOrEqual(FIRM_QUOTE_HOLD_LASTS)
    expect(terms.agreementExpiry).toBe(quote.signed.message.expiry)
    expect(approvalExpiresAt(ask.value, now())).toBe(quote.signed.message.expiry - 60n)

    w.decide('approved')
    const done = await waiting
    if (done.kind !== 'ordered') throw new Error(`it was ${done.kind}`)
    expect(done.outcome.ok).toBe(true)
    expect(w.steps).toEqual(['asked', 'ordered', 'quoted', 'reserved', 'accepted'])
    // One order for the very commitment they approved, funded once with that approval.
    expect(w.seen.orders.map((r) => r.commitmentId)).toEqual([terms.commitmentId])
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
    const sent = w.seen.reserves[0] as { humanApproval?: { message: { nonce: string } } }
    expect(BigInt(sent.humanApproval?.message.nonce ?? '0')).toBe(BigInt(`0x${REQUEST}`))
    expect(await w.buying.heldPriceBooking(REQUEST)).toMatchObject({ ended: true })
  })

  it('orders nothing when they decline, and lets the seller go', async () => {
    const w = await holding()
    const done = await w.buy('declined')
    expect(done).toMatchObject({
      kind: 'unapproved',
      asked: { request: { status: { state: 'declined' } } },
    })
    expect(w.seen.orders).toEqual([])
    expect(w.seen.reserves).toEqual([])
    expect(w.seen.letGo).toEqual([QUOTE_ASK])
    expect(await w.buying.heldPriceBooking(REQUEST)).toBeNull()
  })

  it('reserves nothing when the seller sold out while they decided', async () => {
    const w = await holding()
    w.seller.soldOut = true
    const done = await w.buy('approved')
    if (done.kind !== 'ordered') throw new Error(`it was ${done.kind}`)
    expect(done.outcome).toMatchObject({ ok: false, reason: 'capacity.exhausted' })
    expect(w.seen.reserves).toEqual([])
    // Their approval still stands, and it never sends the ended order again.
    await expect(w.buying.carryHeldPrice(REQUEST, { pollEvery: 1 })).rejects.toThrow(
      'The order for this booking ended before, so nothing new was sent.',
    )
    expect(w.seen.orders).toHaveLength(1)
  })

  it('asks nobody when the seller holds no price, so the caller orders the usual way', async () => {
    const w = await holding()
    w.seller.holds = false
    expect(await w.buy()).toEqual({ kind: 'no_hold' })
    expect(w.seen.asks).toEqual([])
    expect(w.seen.orders).toEqual([])
  })

  it('asks nobody about a quote its seller never signed, and withdraws it', async () => {
    const w = await holding()
    w.seller.tampers = true
    expect(await w.buy()).toEqual({ kind: 'no_hold' })
    expect(w.seen.asks).toEqual([])
    expect(w.seen.letGo).toEqual([QUOTE_ASK])
  })

  it('carries the same booking on after a restart, and asks nobody twice', async () => {
    const w = await holding()
    const stop = new AbortController()
    const stopped = w.buy(undefined, { signal: stop.signal })
    await vi.waitFor(() => expect(w.steps).toEqual(['asked']))
    stop.abort(new Error('Stopped'))
    await expect(stopped).rejects.toThrow('Stopped')
    w.decide('approved')
    const done = await w.buying.carryHeldPrice(REQUEST, { pollEvery: 1 })
    expect(done).toMatchObject({ kind: 'ordered', outcome: { ok: true } })
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('keeps the booking when its approved reserve may still land, and carries it on', async () => {
    const w = await holding()
    w.avow.reserve = 'on_its_way'
    await expect(w.buy('approved')).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    // A run that starts now finds the used approval, the order and nothing on the lock yet.
    await expect(w.buying.carryHeldPrice(REQUEST, { pollEvery: 1 })).rejects.toMatchObject({
      reason: 'purchase.unsettled',
    })
    expect(await w.buying.unfinished()).toHaveLength(1)
    // Carried on by its order's id alone, it finds the same approval and asks nobody.
    const [order] = await w.buying.unfinished()
    chain.onLock = { state: 'reserved' }
    const done = await w.buying.buy({ resume: order?.orderId ?? '', pollEvery: 1 })
    expect(done.ok).toBe(true)
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
  })

  /** Books at a held price, with the order finished by its own id after a restart. */
  async function finishedByItsOrder() {
    const w = await holding()
    w.avow.reserve = 'on_its_way'
    await expect(w.buy('approved')).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    const [order] = await w.buying.unfinished()
    const purchase = (await w.buying.heldPriceBooking(REQUEST))?.purchaseId
    if (!order || !purchase) throw new Error('the folder keeps no order')
    chain.onLock = { state: 'reserved' }
    expect((await w.buying.buy({ resume: order.orderId, pollEvery: 1 })).ok).toBe(true)
    chain.onLock = { state: 'accepted' }
    return { ...w, purchase }
  }

  it('says a booked deal is booked when its request is carried on afterwards', async () => {
    const w = await finishedByItsOrder()
    const again = await w.buying.carryHeldPrice(REQUEST, { pollEvery: 1 }).catch((e: unknown) => e)
    expect(again).toMatchObject({ name: 'AlreadyBought', earlier: { state: 'booked' } })
    expect(String(again)).not.toContain('nothing was reserved')
    // The folder still knows the purchase, so the same thing asked again finds it.
    await expect(w.buy('approved')).rejects.toMatchObject({ earlier: { state: 'booked' } })
    expect(w.seen.orders).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('says the same when it stopped before it marked the order ended', async () => {
    const w = await finishedByItsOrder()
    const text = (await w.store.read('held-bookings')) ?? ''
    expect(text).toMatch(/"ended": ?true/)
    await w.store.write('held-bookings', text.replace(/"ended": ?true/, '"ended":false'))
    await expect(w.buying.carryHeldPrice(REQUEST, { pollEvery: 1 })).rejects.toMatchObject({
      name: 'AlreadyBought',
      earlier: { state: 'booked' },
    })
    expect(w.seen.letGo).toEqual([])
    // The purchase is still there to be found.
    expect((await w.buying.purchaseAt(w.purchase))?.standing?.state).toBe('booked')
  })

  it('orders no other booking under a purchase that was already made', async () => {
    const w = await finishedByItsOrder()
    const other = w.buying.buy({
      offer: w.version,
      quantity: 2,
      builtAt: now(),
      fixed: { commitmentId: `0x${'9e'.repeat(32)}`, salt: `0x${'9f'.repeat(32)}` },
      purchase: w.purchase,
      pollEvery: 1,
    })
    await expect(other).rejects.toMatchObject({ earlier: { state: 'booked' } })
    expect(w.seen.orders).toHaveLength(1)
  })

  it('says in plain words that an approval ran out before the seller answered', async () => {
    const w = await holding()
    w.avow.reserve = 'too_late'
    const done = await w.buy('approved')
    if (done.kind !== 'ordered') throw new Error(`it was ${done.kind}`)
    const said = outcomeSentence(done.outcome)
    expect(said).toBe(
      "Not booked. Your person's approval ran out before the seller answered the order, so nothing was reserved. Ask them again if they still want it.",
    )
    expect(outcomeRefusal(done.outcome)).toBeNull()
  })

  it('finds the first ask when the same thing is asked for while they decide', async () => {
    const w = await holding()
    const stop = new AbortController()
    const first = w.buy(undefined, { signal: stop.signal })
    await vi.waitFor(() => expect(w.steps).toEqual(['asked']))
    const again = await w.buy().catch((e: unknown) => e)
    expect(again).toMatchObject({
      name: 'AlreadyBought',
      another: null,
      earlier: { state: 'under_way', order: { kind: 'held', orderId: REQUEST } },
    })
    expect(String(again)).toContain('it waits on your administrator with nothing reserved yet')
    expect(w.seen.asks).toHaveLength(1)
    // Its own approval still books the first one.
    w.decide('approved')
    expect(await first).toMatchObject({ kind: 'ordered', outcome: { ok: true } })
  })

  it("lets the seller go when Avow won't put the booking to a person", async () => {
    const w = await holding()
    w.avow.refuses = 'approval_request.kind_not_allowed'
    await expect(w.buy()).rejects.toMatchObject({ reason: 'approval_request.kind_not_allowed' })
    expect(w.seen.letGo).toEqual([QUOTE_ASK])
    expect(w.seen.orders).toEqual([])
    // Nothing is left standing in the way of the next ask.
    w.avow.refuses = null
    expect(await w.buy('approved')).toMatchObject({ kind: 'ordered', outcome: { ok: true } })
  })

  it("tells Avow that this seller's SDK reads the buyer's business, which an older one doesn't", async () => {
    const w = await holding()
    await w.selling.firmQuoteInbox()
    // Avow leaves an ask that names a business out of any inbox read without this.
    expect(w.seen.inboxReads).toEqual([FIRM_QUOTE_BUYER_READ])
  })

  it('is how a want books a fit its person decides', async () => {
    const w = await holding()
    const steps: string[] = []
    const outcome = await w.buying.want(
      { what: 'Transcript', quantity: 2, deliverBy: now() + 3n * 86_400n, maxTotal: dollars(200) },
      {
        pollEvery: 1,
        onStep: (s) => {
          steps.push(s.step)
          if (s.step === 'asked') w.decide('approved')
        },
      },
    )
    expect(outcome).toMatchObject({
      kind: 'booked',
      choice: { needsAdministrator: true },
      outcome: { ok: true },
      approved: { request: { id: REQUEST } },
    })
    expect(steps[0]).toBe('asked')
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('falls back to an ordinary order for a want whose seller holds no price', async () => {
    const w = await holding()
    w.seller.holds = false
    const steps: string[] = []
    const outcome = await w.buying.want(
      { what: 'Transcript', quantity: 2, deliverBy: now() + 3n * 86_400n, maxTotal: dollars(200) },
      {
        pollEvery: 1,
        onStep: (s) => {
          steps.push(s.step)
          if (s.step === 'asked') w.decide('approved')
        },
      },
    )
    expect(outcome).toMatchObject({ kind: 'booked', outcome: { ok: true } })
    expect(steps).toEqual(['ordered', 'quoted', 'asked', 'reserved', 'accepted'])
  })
})
