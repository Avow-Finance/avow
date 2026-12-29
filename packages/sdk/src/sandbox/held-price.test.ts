import {
  approvalExpiresAt,
  dollars,
  FIRM_QUOTE_BUYER_READ,
  FIRM_QUOTE_HOLD_LASTS,
  keychainSignatureCheck,
  parseApprovalAsk,
  type SignatureCheck,
} from '@avow-finance/spec'
import { recoverAddress } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { refusalCodeOf } from '../node/next-step.js'
import { outcomeRefusal, outcomeSentence, seeOrderThrough } from '../node/services.js'
import {
  type AskedChain,
  askingFolder,
  keychainAnswers,
  PASSKEY_TRANSACTION,
  QUOTE_ASK,
  REQUEST,
  SELLER,
} from '../test/asked-order.js'
import { LOCK } from '../test/sandbox-business.js'
import { readQuoted } from './service-quoted.js'
import { agreementEnd, type ServiceBuyStep, sandboxServices } from './services.js'
import { BargainEnded } from './want-bargain.js'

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
      call.functionName === 'getRemainingLimitWithPeriod'
        ? [1_000_000_000n, 0n]
        : (keychainAnswers(chain, call.functionName) ?? LOCK),
    getBlock: async () => ({
      timestamp: chain.finalized || BigInt(Math.floor(Date.now() / 1000)),
    }),
  }),
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => async (c: Parameters<SignatureCheck>[0]) =>
    // A seller's mandate is signed by the account's root key alone, outside any envelope.
    (await keychainSignatureCheck(() => false)(c)) ||
    (await recoverAddress({ hash: c.digest, signature: c.signature }).then(
      (at) => at.toLowerCase() === c.signer.toLowerCase(),
      () => false,
    )),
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
  chain.signsOnly = false
  chain.finalized = 0n
})

/** The buyer's folder with a seller that quotes each order as it comes. */
async function holding(
  ...o: [Parameters<typeof askingFolder>[1]?, Parameters<typeof askingFolder>[2]?]
) {
  const w = await askingFolder(chain, ...o)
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
    expect(String(again)).toContain(
      "it's your administrator's to approve, with nothing reserved yet",
    )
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

describe('a bargain a person decides', () => {
  /** A listing at $50 a unit, a budget of $90 for two, and a seller that comes down to $44 at most. */
  async function bargaining(rule: 'above' | 'never' | 'always' = 'above') {
    const w = await askingFolder(chain, undefined, rule, true)
    w.seller.answersOrders = true
    w.sellerBargains({ acceptAt: dollars(44) })
    const steps: string[] = []
    const purchases: (string | null)[] = []
    const want = (decide?: 'approved' | 'declined') =>
      w.buying.want(
        { what: 'Transcript', quantity: 2, deliverBy: now() + 3n * 86_400n, maxTotal: dollars(90) },
        {
          pollEvery: 1,
          onThreadStep: (s) => {
            steps.push(`thread ${s.step}`)
            if (s.step === 'opened') {
              void w.buying.purchaseId(s.order.orderId).then((id) => purchases.push(id))
            }
            if (s.step === 'asked') w.decide('approved')
          },
          onStep: (s) => {
            steps.push(s.step)
            if (s.step === 'asked' && decide) w.decide(decide)
          },
        },
      )
    const places = async () =>
      readQuoted(JSON.parse((await w.sellerStore.read('services')) ?? '{}'), now())
    return { ...w, steps, purchases, want, places }
  }

  it('asks the seller to hold its own price before it accepts, and books at that price', async () => {
    const w = await bargaining()
    const done = await w.want('approved')
    if (done.kind !== 'booked') throw new Error(`it was ${done.kind}`)
    expect(done.outcome.ok).toBe(true)
    expect(w.steps).toEqual(['thread opened', 'asked', 'ordered', 'quoted', 'reserved', 'accepted'])

    // The ask names the price the seller's counter-offer named, and no budget or limit.
    const moves = w.thread()?.thread.moves.map(({ move }) => move) ?? []
    const last = moves.at(-2)
    expect(last).toMatchObject({ side: 'supplier', kind: 'counter' })
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.holds[0]).toMatchObject({ unitPrice: String(last?.unitPrice), quantity: 2 })
    expect(Object.keys(w.seen.holds[0] ?? {}).sort()).toEqual(
      ['builtAt', 'commitmentId', 'leadTime', 'offer', 'quantity', 'salt', 'unitPrice'].sort(),
    )
    // The agent ended the thread rather than accept it, and ordered the held booking once.
    expect(moves.at(-1)).toMatchObject({ side: 'buyer', kind: 'decline' })
    expect(w.seen.orders).toHaveLength(1)
    expect(done.choice.candidate.quote.total).toBe((last?.unitPrice ?? 0n) * 2n)
    expect(w.seen.reserves).toHaveLength(1)
    // The booking is the same purchase the thread was opened for.
    expect(w.purchases).toEqual([(await w.buying.heldPriceBooking(REQUEST))?.purchaseId])
  })

  it('orders at the held price before it asks, where the key only signs', async () => {
    chain.signsOnly = true
    const w = await bargaining('always')
    const run = w.want()
    await vi.waitFor(() => expect(w.steps).toContain('asked'), 20_000)
    expect(w.seen.orders).toHaveLength(1)
    w.passkeySends('active')
    const done = await run
    if (done.kind !== 'booked') throw new Error(`it was ${done.kind}`)
    expect(done.outcome.ok).toBe(true)
    expect(w.seen.reserves).toEqual([])
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
  })

  it('says why the bargain ended when the seller turns down the order at its held price', async () => {
    chain.signsOnly = true
    const w = await bargaining('always')
    w.seller.soldOut = true
    const failed = await w.want().catch((e: unknown) => e)
    expect(failed).toBeInstanceOf(BargainEnded)
    expect(String(failed)).toContain('The order at the price the seller held ended')
    expect(refusalCodeOf(failed)).toBe('capacity.exhausted')
    expect(w.seen.asks).toEqual([])
    expect(w.seen.orders).toHaveLength(1)
  })

  it('asks for no hold when the agent may book by itself', async () => {
    const w = await bargaining('never')
    expect((await w.want()).kind).toBe('bargained')
    expect(w.seen.holds).toEqual([])
    expect(w.seen.asks).toEqual([])
  })

  it("lets the held price go and asks nobody when the thread can't be withdrawn", async () => {
    const w = await bargaining()
    w.seller.keepsThread = true
    await expect(w.want()).rejects.toMatchObject({ reason: 'order.out_of_step' })
    expect(w.seen.letGo).toEqual([QUOTE_ASK])
    expect(w.seen.asks).toEqual([])
    expect(w.seen.orders).toEqual([])
  })

  it.each(['open', 'strangers'] as const)(
    "keeps the thread's place when Avow shows it as %s",
    async (shown) => {
      const w = await bargaining()
      w.seller.threadShown = shown
      await w.want('approved')
      expect(await w.places()).toHaveLength(2)
    },
  )

  it("takes one place in the seller's day", async () => {
    const w = await bargaining()
    await w.want('approved')
    expect((await w.places()).map((q) => q.orderId)).toEqual([w.seen.orders[0]?.orderId])
  })

  it('accepts as before and asks in the short time when the seller holds no price', async () => {
    const w = await bargaining()
    w.seller.holds = false
    const done = await w.want()
    expect(done.kind).toBe('bargained')
    expect(w.steps.slice(0, 3)).toEqual(['thread opened', 'thread agreed', 'thread asked'])
    expect(w.seen.orders).toEqual([])
    expect(w.thread()?.thread.moves.some(({ move }) => move.kind === 'decline')).toBe(false)
  })

  it('says the bargain ended and nothing was booked when nobody could be asked', async () => {
    const w = await bargaining()
    w.avow.refuses = 'service.unavailable'
    const failed = await w.want().catch((error: unknown) => error)
    expect(failed).toBeInstanceOf(BargainEnded)
    expect(String(failed)).toContain(
      'The agent had ended the bargain by then, so nothing was booked or reserved.',
    )
    expect(refusalCodeOf(failed)).toBe('service.unavailable')
    expect(w.seen.letGo).toEqual([QUOTE_ASK])
    expect(w.seen.orders).toEqual([])
  })

  it('books nothing when they decline', async () => {
    const w = await bargaining()
    expect(await w.want('declined')).toMatchObject({ kind: 'unapproved' })
    expect(w.seen.orders).toEqual([])
    expect(w.seen.reserves).toEqual([])
  })
})

describe('a plain order a person decides', () => {
  async function ordering(rule: 'above' | 'never' = 'above') {
    const w = await askingFolder(chain, undefined, rule)
    w.seller.answersOrders = true
    const steps: string[] = []
    const order = (decide: 'approved' | 'declined', expiresIn?: bigint) =>
      seeOrderThrough(
        w.buying,
        { offer: w.version, quantity: 2 },
        {
          ...(expiresIn === undefined ? {} : { expiresIn }),
          onStep: (s) => {
            steps.push(s.step)
            if (s.step === 'asked') w.decide(decide)
          },
        },
      )
    return { ...w, steps, order }
  }

  it('is put to them while the seller holds its price, before any order goes out', async () => {
    const w = await ordering()
    expect(await w.order('approved')).toBeNull()
    expect(w.steps).toEqual(['asked', 'ordered', 'quoted', 'reserved', 'accepted'])
    expect(w.seen.holds).toHaveLength(1)
    expect(w.seen.orders).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it.each(['approved', 'declined'] as const)(
    'is carried on when it is asked for again after a stopped run and they %s it',
    async (decision) => {
      const w = await ordering()
      const stop = new AbortController()
      const order = { offer: w.version, quantity: 2 }
      const stopped = seeOrderThrough(w.buying, order, {
        signal: stop.signal,
        pollEvery: 1,
        onStep: (s) => {
          if (s.step === 'asked') stop.abort(new Error('Stopped waiting'))
        },
      })
      await expect(stopped).rejects.toThrow('Stopped waiting')
      expect(w.seen.orders).toEqual([])
      w.decide(decision)

      const again = await sandboxServices({ store: w.store, fetch: w.fetch })
      const carried = vi.fn()
      const said = await seeOrderThrough(again, order, { pollEvery: 1, onCarriedOn: carried })
      expect(carried).toHaveBeenCalledOnce()
      if (decision === 'approved') expect(said).toBeNull()
      else expect(said).toContain('Your person turned down 2 units of "Transcript" at $100 from')
      const booked = decision === 'approved' ? 1 : 0
      expect(w.seen.holds).toHaveLength(1)
      expect(w.seen.asks).toHaveLength(1)
      expect(w.seen.orders).toHaveLength(booked)
      expect(w.seen.reserves).toHaveLength(booked)
    },
  )

  it('goes out for nobody when they decline, and says so', async () => {
    const w = await ordering()
    expect(await w.order('declined')).toContain(
      'Your person turned down 2 units of "Transcript" at $100 from',
    )
    expect(w.seen.orders).toEqual([])
  })

  it('says the seller sold out while they decided', async () => {
    const w = await ordering()
    w.seller.soldOut = true
    expect(await w.order('approved')).toContain('sold out while your person was deciding')
  })

  it('asks for no hold when the agent may book by itself', async () => {
    const alone = await ordering('never')
    expect(await alone.order('approved')).toBeNull()
    expect(alone.seen.holds).toEqual([])
    expect(alone.seen.asks).toEqual([])
  })

  it('goes the usual way when the order has a life of its own', async () => {
    const short = await ordering()
    expect(await short.order('approved', 500n)).toBeNull()
    expect(short.seen.holds).toEqual([])
    expect(short.steps.slice(0, 3)).toEqual(['ordered', 'quoted', 'asked'])
  })
})

describe('a booking at a held price from a key that only signs', () => {
  const signsOnly = () => {
    chain.signsOnly = true
    return holding(undefined, 'always')
  }

  it('orders first, and asks with an agreement that stands as long as the price', async () => {
    const w = await signsOnly()
    const run = w.buy()
    await vi.waitFor(() => expect(w.steps).toEqual(['asked']))
    expect(w.seen.orders).toHaveLength(1)
    const ask = parseApprovalAsk(w.seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking' || !('agreement' in ask.value)) {
      throw new Error('no ask with an agreement')
    }
    expect(ask.value.terms.commitmentId).toBe(w.seen.orders[0]?.commitmentId)
    const left = ask.value.terms.agreementExpiry - now()
    expect(left).toBeGreaterThan(FIRM_QUOTE_HOLD_LASTS - 80n)
    expect(left).toBeLessThan(FIRM_QUOTE_HOLD_LASTS)
    w.passkeySends('active')
    const done = await run
    expect(done).toMatchObject({ kind: 'ordered', outcome: { ok: true } })
    expect(w.seen.reserves).toEqual([])
    expect(w.seen.orders).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reportedIn).toBe(PASSKEY_TRANSACTION)
  })

  it('stops while the seller has yet to answer the order, and the order carries on', async () => {
    const w = await signsOnly()
    w.seller.answersOrders = false
    const stop = new AbortController()
    const stopped = w.buy(undefined, { signal: stop.signal })
    await vi.waitFor(() => expect(w.seen.orders).toHaveLength(1))
    stop.abort(new Error('Stopped'))
    await expect(stopped).rejects.toThrow('Stopped')
    expect(w.seen.asks).toEqual([])
    const [order] = await w.buying.unfinished()
    await w.sellerQuotes()
    const done = await w.buying.buy({
      resume: order?.orderId ?? '',
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.passkeySends('active'),
    })
    expect(done.ok).toBe(true)
    expect(w.seen.orders).toHaveLength(1)
  })

  it('is carried on after a restart by its request alone', async () => {
    const w = await signsOnly()
    const stop = new AbortController()
    const stopped = w.buy(undefined, { signal: stop.signal })
    await vi.waitFor(() => expect(w.steps).toEqual(['asked']))
    stop.abort(new Error('Stopped'))
    await expect(stopped).rejects.toThrow('Stopped')
    w.passkeySends('active')
    const again = await sandboxServices({ store: w.store, fetch: w.fetch })
    const done = await again.carryHeldPrice(REQUEST, { pollEvery: 1 })
    expect(done).toMatchObject({ kind: 'ordered', outcome: { ok: true } })
    expect(w.seen.orders).toHaveLength(1)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('reserves nothing when they decline', async () => {
    const w = await signsOnly()
    chain.finalized = now() + 3_600n
    expect(await w.buy('declined')).toMatchObject({
      kind: 'unapproved',
      asked: { request: { status: { state: 'declined' } } },
    })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
  })

  it('asks nobody when the seller turns the order down, so the caller orders the usual way', async () => {
    const w = await signsOnly()
    w.seller.soldOut = true
    expect(await w.buy()).toEqual({ kind: 'no_hold' })
    expect(w.seen.asks).toEqual([])
  })
})

describe("how long a seller's agreement stands", () => {
  it('is two minutes, or as long as the price it holds, within the order and what a buyer takes', () => {
    expect(agreementEnd(1_000n, 1_600n, null)).toBe(1_120n)
    expect(agreementEnd(1_000n, 1_600n, 1_500n)).toBe(1_500n)
    expect(agreementEnd(1_000n, 1_400n, 1_500n)).toBe(1_400n)
    expect(agreementEnd(1_000n, 9_000n, 9_000n)).toBe(1_540n)
    expect(agreementEnd(1_000n, 1_600n, 1_010n)).toBe(1_120n)
  })
})
