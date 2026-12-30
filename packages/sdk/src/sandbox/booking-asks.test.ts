import {
  digestOf,
  dollars,
  isKeySignature,
  keychainSignatureCheck,
  parseApprovalAsk,
  parseSignedAgreement,
  SERVICE_CATEGORY,
  termsAgreementTypedData,
  termsPrice,
} from '@avow-finance/spec'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { awaitingPersonSentence } from '../node/person-words.js'
import { outcomeSentence } from '../node/services.js'
import {
  type AskedChain,
  keychainAnswers,
  openToBargain,
  quotedOrder as orderOn,
  PASSKEY_TRANSACTION,
  REQUEST,
  SELLER,
} from '../test/asked-order.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import { domain, LOCK } from '../test/sandbox-business.js'
import { drops } from './dropped.js'
import type { AskedChange } from './requests.js'
import { keepWaitingBooking, waitingBooking } from './waiting-bookings.js'
import { bargainForWant, bargainSteps, openingTerms } from './want-bargain.js'

/**
 * An order from a seller's agent that the buyer's mandate hands to a person. The mandate check, the
 * signatures and the ask are the SDK's own. Avow and the chain are stood in for, and Avow's reserve
 * check answers as though the reserve landed, so a test reads what was asked of it.
 */
const chain = vi.hoisted(
  (): AskedChain => ({ witness: null, onLock: null, profile: null, finalized: 0n }),
)
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    chain: { id: 42431 },
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod'
        ? [1_000_000_000n, 0n]
        : (keychainAnswers(chain, call.functionName) ?? LOCK),
    getBlock: async () => ({ timestamp: chain.finalized }),
  }),
}))
// The check of each move reads what the lock holds open and what the key can still move today.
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
      unacceptedRelease: async () => chain.neverAccepted === true,
      supplierProfile: async () => chain.profile,
    }),
  }
})

const quotedOrder = (caps?: Parameters<typeof orderOn>[1], rule?: Parameters<typeof orderOn>[2]) =>
  orderOn(chain, caps, rule)

beforeEach(() => {
  chain.onLock = null
  chain.finalized = 0n
  chain.neverAccepted = false
  chain.signsOnly = false
})

describe('an order the mandate hands to a person', () => {
  it('asks about exactly the quoted booking, waits, and funds it once they approve', async () => {
    const w = await quotedOrder()
    const steps: string[] = []
    const links: string[] = []
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        steps.push(s.step)
        if (s.step !== 'asked') return
        links.push(s.asked.link)
        // Avow is asked for no reserve until the person decided.
        expect(w.seen.reserves).toEqual([])
        w.decide('approved')
      },
    })
    expect(outcome.ok).toBe(true)
    expect(steps).toEqual(['ordered', 'quoted', 'asked', 'reserved', 'accepted'])
    expect(links).toEqual([expect.stringContaining(REQUEST)])

    expect(w.seen.asks).toHaveLength(1)
    const ask = parseApprovalAsk(w.seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking' || !('agreement' in ask.value)) {
      throw new Error('no ask with an agreement')
    }
    expect(ask.value.terms).toMatchObject({
      supplier: SELLER,
      commitmentId: w.commitmentId,
      category: SERVICE_CATEGORY,
      reserve: dollars(50),
    })
    // Both sides signed the agreement it carries, the buyer with its agent's own key.
    const signed = parseSignedAgreement(ask.value.agreement, {
      chainId: domain.chainId,
      lock: LOCK,
    })
    if (!signed.ok) throw new Error(signed.reason)
    const digest = digestOf(termsAgreementTypedData(signed.value.message, domain))
    const key = Account.fromSecp256k1(w.item.agentKey, { access: w.item.business.account })
    expect(isKeySignature(digest, signed.value.buyerSignature, key.accessKeyAddress)).toBe(true)

    // The reserve goes to Avow once, with the approval of this one request.
    expect(w.seen.reserves).toHaveLength(1)
    const sent = w.seen.reserves[0] as { humanApproval?: { message: { nonce: string } } }
    expect(BigInt(sent.humanApproval?.message.nonce ?? '0')).toBe(BigInt(`0x${REQUEST}`))
  })

  it('asks above a price, and books by itself at exactly that price', async () => {
    // The order is priced at $100 and reserves $50.
    const asks = await quotedOrder(undefined, { askAbove: dollars(100) - 1n })
    const asked = await asks.buying.buy({
      resume: asks.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && asks.decide('approved'),
    })
    expect(asked.ok).toBe(true)
    // The seller's agent says it reads such a mandate, or Avow would have refused its quote.
    expect(asks.seen.sellerReads).toBe('1,2,3,4,5')
    expect(asks.seen.asks).toHaveLength(1)
    expect(asks.seen.reserves[0]).toHaveProperty('humanApproval')

    chain.onLock = null
    const alone = await quotedOrder(undefined, { askAbove: dollars(100) })
    expect((await alone.buying.buy({ resume: alone.orderId, pollEvery: 1 })).ok).toBe(true)
    expect(alone.seen.asks).toEqual([])
    expect(alone.seen.reserves[0]).not.toHaveProperty('humanApproval')
  })

  it('reserves nothing when they decline, and ends the order', async () => {
    const w = await quotedOrder()
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('declined'),
    })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'approval.human_required',
      asked: { request: { status: { state: 'declined' } } },
    })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
    // Nothing of the ask is left for a later run to find.
    expect(JSON.parse((await w.store.read('bookings')) ?? '{}')).toMatchObject({ bookings: [] })
  })

  it('takes a no they gave while nothing ran, and asks nobody again', async () => {
    const w = await quotedOrder()
    const stop = new AbortController()
    const stopped = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      signal: stop.signal,
      onStep: (s) => s.step === 'asked' && stop.abort(new Error('Stopped')),
    })
    await expect(stopped).rejects.toThrow('Stopped')
    w.decide('declined')
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval.human_required' })
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toEqual([])
  })

  /** Runs an order to the point where Avow approved the reserve and nothing is on the lock yet. */
  async function stoppedAfterApproval() {
    const w = await quotedOrder()
    w.avow.reserve = 'on_its_way'
    const first = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('approved'),
    })
    await expect(first).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    expect(w.seen.reserves).toHaveLength(1)
    return w
  }

  it('keeps an order whose approved reserve may still land, and never says nothing was reserved', async () => {
    const w = await stoppedAfterApproval()
    // A run that starts now reads a used approval and an empty lock.
    await expect(w.buying.buy({ resume: w.orderId, pollEvery: 1 })).rejects.toMatchObject({
      reason: 'purchase.unsettled',
    })
    expect((await w.buying.unfinished()).map((r) => r.orderId)).toEqual([w.orderId])
    // Whatever refuses the next try, the reserve approved before can still land.
    w.avow.reserve = 'human_required'
    await expect(w.buying.buy({ resume: w.orderId, pollEvery: 1 })).rejects.toMatchObject({
      reason: 'purchase.unsettled',
    })
    expect(await w.buying.unfinished()).toHaveLength(1)
    // The reserve lands, and the next run carries the order on to the seller's acceptance.
    chain.onLock = { state: 'reserved' }
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('reads the lock before it calls an order lapsed whose approval Avow used', async () => {
    const w = await stoppedAfterApproval()
    w.lapse()
    await expect(w.buying.buy({ resume: w.orderId, pollEvery: 1 })).rejects.toMatchObject({
      reason: 'purchase.unsettled',
    })
    expect(await w.buying.unfinished()).toHaveLength(1)
    chain.onLock = { state: 'reserved' }
    expect((await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).ok).toBe(true)
  })

  /** Has the folder ask about another booking once the first one's agreement expired. */
  async function asksAboutAnother(w: Awaited<ReturnType<typeof stoppedAfterApproval>>) {
    const text = await w.store.read('bookings')
    const requestId = JSON.parse(text ?? '{}').bookings[0].requestId
    const prepared = await waitingBooking(w.store, domain, requestId)
    if (!prepared) throw new Error('the folder keeps no booking')
    const later = BigInt(Math.floor(Date.now() / 1000)) + 900n
    const { agreement } = prepared
    const other = {
      ...prepared,
      agreement: {
        ...agreement,
        message: { ...agreement.message, commitmentId: `0x${'e1'.repeat(32)}` as const },
      },
    }
    await keepWaitingBooking(
      w.store,
      domain,
      { requestId: 'e1'.repeat(16), prepared: other },
      later,
    )
  }

  it.each(['expired', 'declined'] as const)(
    'reads the lock for an order Avow calls %s, after another booking was asked about',
    async (status) => {
      const w = await stoppedAfterApproval()
      await asksAboutAnother(w)
      w.lapse(status)
      // Not on the lock yet, so nobody can say nothing was reserved.
      await expect(w.buying.buy({ resume: w.orderId, pollEvery: 1 })).rejects.toMatchObject({
        reason: 'purchase.unsettled',
      })
      // On the lock and never reported, so it's carried on to the seller.
      chain.onLock = { state: 'reserved' }
      expect((await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).ok).toBe(true)
    },
  )

  it('ends an order as missed once its seller can no longer accept the reserve that landed', async () => {
    const w = await stoppedAfterApproval()
    chain.onLock = { state: 'reserved' }
    w.avow.reportsLate = true
    expect(await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).toMatchObject({
      ok: false,
      reason: 'acceptance.missed',
    })
    // Over for good, so nothing picks it up in place of a new order.
    expect(await w.buying.unfinished()).toEqual([])
  })

  it('ends an order as missed once the lock gave back a reserve its seller never accepted', async () => {
    const w = await stoppedAfterApproval()
    chain.onLock = { state: 'released' }
    chain.neverAccepted = true
    // Avow finds no reserve to take a report of, so it's never asked.
    w.avow.finds = false
    expect(await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).toMatchObject({
      ok: false,
      reason: 'acceptance.missed',
    })
    expect(w.seen.reports).toBe(0)
    expect(await w.buying.unfinished()).toEqual([])
  })

  it('never calls a booking missed that its seller accepted before the reserve went back', async () => {
    const w = await stoppedAfterApproval()
    chain.onLock = { state: 'released' }
    w.avow.finds = false
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 }).catch((e: unknown) => e)
    expect(outcome).toMatchObject({ reason: 'order.unknown' })
    // Reported as before, and kept, since nothing here says how it ended.
    expect(w.seen.reports).toBe(1)
    expect(await w.buying.unfinished()).toHaveLength(1)
  })

  it('keeps the order when another run used the approval while this one waited', async () => {
    const w = await quotedOrder()
    w.avow.reserve = 'human_required'
    const run = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        if (s.step !== 'asked') return
        w.decide('approved')
        w.useElsewhere()
      },
    })
    await expect(run).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    expect(await w.buying.unfinished()).toHaveLength(1)
  })

  it("says it isn't known yet when Avow can't be reached after it took the approval", async () => {
    const w = await stoppedAfterApproval()
    w.avow.reserve = 'unread'
    const said = await w.buying.buy({ resume: w.orderId, pollEvery: 1 }).catch(String)
    expect(said).toContain("it isn't known yet whether the money is held. The order is kept.")
    expect(said).not.toContain('nothing was reserved')
    expect(await w.buying.unfinished()).toHaveLength(1)
  })

  it('says so once the chain shows the approved reserve never landed', async () => {
    const w = await stoppedAfterApproval()
    // Past the last moment the seller could accept, by a finalized block, nothing can land.
    chain.finalized = BigInt(Math.floor(Date.now() / 1000)) + 86_400n
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'chain.reserve_missing' })
    expect(outcome).not.toHaveProperty('asked')
    expect(await w.buying.unfinished()).toEqual([])
  })

  it("asks nobody when it's Avow that wants a person, which its own check didn't", async () => {
    const w = await quotedOrder({ perCommitment: dollars(500), atOnce: dollars(500) }, 'never')
    w.avow.reserve = 'human_required'
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval.human_required' })
    expect(w.seen.asks).toEqual([])
  })

  describe('the same item, bought or turned down a moment ago', () => {
    const CAPS = { perCommitment: dollars(500), atOnce: dollars(500) }
    /** An order at $100 for an agent asked above $120, so its price alone asks nobody. */
    const small = () => quotedOrder(CAPS, { askAbove: dollars(120) })
    const approving = (w: Awaited<ReturnType<typeof small>>) => {
      const heard: AskedChange[] = []
      const onStep = (s: { step: string; asked?: AskedChange }) => {
        if (s.step !== 'asked' || !s.asked) return
        heard.push(s.asked)
        // What Avow takes once the person approved, whatever it refused before.
        w.avow.reserve = 'lands'
        w.decide('approved')
      }
      return { heard, run: () => w.buying.buy({ resume: w.orderId, pollEvery: 1, onStep }) }
    }

    it('asks before Avow has to refuse, says what it adds up to, and books once they approve', async () => {
      const w = await small()
      w.avow.sameItem = { because: 'adds_up', total: dollars(150), above: dollars(120) }
      const { heard, run } = approving(w)
      expect(await run()).toMatchObject({ ok: true })
      expect(w.seen.reserves).toHaveLength(1)
      expect(w.seen.reserves[0]).toHaveProperty('humanApproval')
      expect(awaitingPersonSentence(heard[0] as AskedChange)).toContain(
        'since this makes $150 of the same thing in the last hour, over the $120 it asks them above.',
      )
      // One booking checks itself more than once and asks Avow once, since each answer counts.
      expect(w.seen.sameItem).toEqual([
        {
          supplier: SELLER,
          item: 'Transcript',
          price: String(dollars(100)),
          excluding: w.commitmentId,
        },
      ])
    })

    it('says who turned it down when it was them, and only that somebody did otherwise', async () => {
      const said = async (at: bigint | null) => {
        chain.onLock = null
        const w = await small()
        w.avow.sameItem = { because: 'turned_down', at }
        const { heard, run } = approving(w)
        await run()
        return awaitingPersonSentence(heard[0] as AskedChange)
      }
      expect(await said(1_800_000_000n)).toContain('since they turned the same thing down at ')
      expect(await said(null)).toContain(
        'since the same thing was turned down for your business in the last day.',
      )
    })

    it('asks when Avow is the first to say so, with nothing reserved meanwhile', async () => {
      const w = await small()
      w.avow.reserve = 'human_required'
      const { heard, run } = approving(w)
      expect(await run()).toMatchObject({ ok: true })
      expect(heard).toHaveLength(1)
      expect(w.seen.asks).toHaveLength(1)
      expect(w.seen.reserves).toHaveLength(2)
    })

    it('reads nothing for a mandate that never asks, and books', async () => {
      const w = await quotedOrder(CAPS, 'never')
      w.avow.sameItem = { because: 'turned_down', at: null }
      expect(await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).toMatchObject({ ok: true })
      expect(w.seen.sameItem).toEqual([])
      expect(w.seen.asks).toEqual([])
    })
  })

  it('says when it can ask again after a decline', async () => {
    const w = await quotedOrder()
    w.avow.refuses = 'approval_request.cooling_down'
    w.avow.askAgainAt = 1_900_000_000n
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'approval_request.cooling_down',
      askAgainAt: 1_900_000_000n,
    })
    expect(outcomeSentence(outcome)).toContain(
      'This agent can ask your person about a booking like it again after ',
    )
  })

  it('keeps the order when it stops waiting, and carries the same ask on afterwards', async () => {
    const w = await quotedOrder()
    const stop = new AbortController()
    const stopped = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      signal: stop.signal,
      onStep: (s) => s.step === 'asked' && stop.abort(new Error('Stopped')),
    })
    await expect(stopped).rejects.toThrow('Stopped')
    expect((await w.buying.unfinished()).map((r) => r.orderId)).toEqual([w.orderId])

    // They approve while nothing runs, and the next run funds it without asking again.
    w.decide('approved')
    const again: AskedChange[] = []
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && again.push(s.asked),
    })
    expect(outcome.ok).toBe(true)
    expect(again).toEqual([])
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toHaveLength(1)
  })

  it('asks nobody about a booking past a limit, which no approval lifts', async () => {
    const w = await quotedOrder({ perCommitment: dollars(45), atOnce: dollars(45) })
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'mandate.over_commitment_cap' })
    expect(outcome).not.toHaveProperty('asked')
    expect(w.seen.asks).toEqual([])
    expect(w.seen.reserves).toEqual([])
  })

  it('funds nothing on an approval given under another mandate than the one it holds', async () => {
    const w = await quotedOrder()
    w.avow.mandate = `0x${'77'.repeat(32)}`
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('approved'),
    })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval.human_required' })
    expect(w.seen.reserves).toEqual([])
  })

  it("ends with Avow's own reason when the business lets its agents ask about no booking", async () => {
    const w = await quotedOrder()
    w.avow.refuses = 'approval_request.kind_not_allowed'
    const outcome = await w.buying.buy({ resume: w.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'approval_request.kind_not_allowed' })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
  })
})

describe('a bargain the mandate hands to a person', () => {
  /**
   * A want for two units within $96, listed at $100. The buyer's agent opens under $77 and the
   * seller's agent holds at $92, which the buyer's agent takes.
   */
  async function bargained(askAbove: bigint, decision: 'approved' | 'declined' = 'approved') {
    const w = await openToBargain(chain, undefined, { askAbove })
    const want = {
      what: 'transcript',
      quantity: 2,
      deliverBy: BigInt(Math.floor(Date.now() / 1000)) + 7n * 86_400n,
      maxTotal: dollars(96),
    }
    const secret = `0x${'5e'.repeat(32)}` as const
    const steps: string[] = []
    /** What Avow had been asked to reserve at the moment the person was asked. */
    const reservedBefore: number[] = []
    const { buying } = w
    let over = false
    const outcome = bargainForWant(
      {
        negotiate: buying.negotiate,
        counterOffer: buying.counterOffer,
        acceptProposal: buying.acceptProposal,
        withdrawThread: buying.withdrawThread,
        moneyOf: async () => NOTHING_HELD,
        now: () => BigInt(Math.floor(Date.now() / 1000)),
        secret: async () => secret,
      },
      {
        offer: w.offer,
        want,
        pollEvery: 1,
        onStep: (s) => {
          steps.push(s.step)
          if (s.step !== 'asked') return
          reservedBefore.push(w.seen.reserves.length)
          w.decide(decision)
        },
      },
    ).finally(() => {
      over = true
    })
    const selling = async () => {
      while (!over) {
        const order = w.thread()
        const last = order?.thread.moves.at(-1)?.move
        if (order?.status === 'open' && last?.side === 'buyer' && last.kind !== 'accept') {
          await w.selling.counterOffer(order.orderId, { unitPrice: dollars(46) })
        }
        await new Promise((done) => setTimeout(done, 1))
      }
    }
    const [ended] = await Promise.all([outcome, selling()])
    const opened = 2n * (openingTerms(w.offer, want, secret).unitPrice as bigint)
    const totals = bargainSteps(ended.order.thread).map((s) => s.total)
    return { ...w, ended, steps, reservedBefore, opened, totals }
  }

  it('asks before anything is reserved when it opens under the price and agrees above it', async () => {
    const b = await bargained(dollars(80))
    expect(b.opened).toBeLessThan(dollars(80))
    expect(b.totals).toEqual([b.opened, dollars(92), dollars(92)])
    expect(b.steps).toEqual(['opened', 'agreed', 'asked', 'reserved', 'accepted'])
    expect(b.reservedBefore).toEqual([0])
    expect(b.ended.ok).toBe(true)

    // The person was asked once, about the agreed price and not the one the agent opened at.
    expect(b.seen.asks).toHaveLength(1)
    const ask = parseApprovalAsk(b.seen.asks[0])
    if (!ask.ok || ask.value.kind !== 'booking') throw new Error('no booking ask')
    expect(termsPrice(ask.value.terms.terms)).toBe(dollars(92))
    expect(b.seen.reserves).toHaveLength(1)
    expect(b.seen.reserves[0]).toHaveProperty('humanApproval')
  })

  it('reserves nothing when they decline the agreed price', async () => {
    const b = await bargained(dollars(80), 'declined')
    expect(b.reservedBefore).toEqual([0])
    expect(b.ended).toMatchObject({ ok: false, reason: 'approval.human_required' })
    expect(b.seen.reserves).toEqual([])
  })

  it('asks nobody when it agrees at exactly the price', async () => {
    const b = await bargained(dollars(92))
    expect(b.ended.ok).toBe(true)
    expect(b.seen.asks).toEqual([])
    expect(b.seen.reserves[0]).not.toHaveProperty('humanApproval')
  })
})

/** A finalized block past the time any seller here could still accept. */
const PAST_ACCEPTANCE = () => BigInt(Math.floor(Date.now() / 1000)) + 3_600n

describe('an order from a key that only signs', () => {
  const signsOnly = () => {
    chain.signsOnly = true
    return quotedOrder(undefined, 'always')
  }

  it('asks once, follows the reserve their passkey sends, and asks Avow for none itself', async () => {
    const w = await signsOnly()
    const steps: string[] = []
    const run = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        steps.push(s.step)
        if (s.step === 'asked') w.passkeySends('executing')
      },
    })
    await vi.waitFor(() => expect(steps).toContain('asked'))
    await new Promise((r) => setTimeout(r, 30))
    // On its way isn't on the lock, so nothing is said to be reserved.
    expect(steps).toEqual(['ordered', 'quoted', 'asked'])
    w.passkeySends('active')
    expect((await run).ok).toBe(true)
    expect(steps).toEqual(['ordered', 'quoted', 'asked', 'reserved', 'accepted'])
    expect(w.seen.reserves).toEqual([])
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reportedIn).toBe(PASSKEY_TRANSACTION)
  })

  it('asks nobody about an order its person dropped', async () => {
    const w = await signsOnly()
    const now = () => BigInt(Math.floor(Date.now() / 1000))
    const { orderId, commitmentId } = w
    // Kept by another run of the folder, which still waits on Avow to take the order back.
    await drops(w.store, now).keep(async () => ({ orderId, commitmentId }))
    const outcome = await w.buying.buy({ resume: orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'order.withdrawn' })
    expect(w.seen.asks).toEqual([])
    expect(w.seen.reserves).toEqual([])
  })

  it('finds a reserve that landed while nothing ran', async () => {
    const w = await signsOnly()
    const stop = new AbortController()
    const stopped = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      signal: stop.signal,
      onStep: (s) => s.step === 'asked' && stop.abort(new Error('Stopped')),
    })
    await expect(stopped).rejects.toThrow('Stopped')
    w.passkeySends('active')
    expect((await w.buying.buy({ resume: w.orderId, pollEvery: 1 })).ok).toBe(true)
    expect(w.seen.asks).toHaveLength(1)
    expect(w.seen.reserves).toEqual([])
  })

  it("says nothing is held on Avow's word alone, and keeps the order", async () => {
    const w = await signsOnly()
    const run = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        if (s.step !== 'asked') return
        w.passkeySends('active')
        chain.onLock = null
      },
    })
    await expect(run).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    expect(w.seen.reports).toBe(0)
    expect(await w.buying.unfinished()).toHaveLength(1)
  })

  it.each([
    ['declined', 'approval.human_required'],
    ['failed', 'chain.reserve_missing'],
  ] as const)('reserves nothing once the request %s', async (state, reason) => {
    const w = await signsOnly()
    chain.finalized = PAST_ACCEPTANCE()
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => {
        if (s.step !== 'asked') return
        if (state === 'failed') w.passkeySends('failed')
        else w.decide('declined')
      },
    })
    expect(outcome).toMatchObject({ ok: false, reason })
    expect(w.seen.reserves).toEqual([])
    expect(await w.buying.unfinished()).toEqual([])
  })

  it('keeps the order after a no while nothing says that no approval was given', async () => {
    const w = await signsOnly()
    const run = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('declined'),
    })
    await expect(run).rejects.toMatchObject({ reason: 'purchase.unsettled' })
    expect(await w.buying.unfinished()).toHaveLength(1)
  })

  it.each(['declined', 'failed'] as const)(
    'reads the lock before it says nothing was reserved, once the request %s',
    async (state) => {
      const w = await signsOnly()
      const outcome = await w.buying.buy({
        resume: w.orderId,
        pollEvery: 1,
        onStep: (s) => {
          if (s.step !== 'asked') return
          if (state === 'failed') w.passkeySends('failed')
          else w.decide('declined')
          chain.onLock = { state: 'reserved' }
        },
      })
      expect(outcome.ok).toBe(true)
      expect(w.seen.reports).toBe(1)
    },
  )

  it('keeps an order Avow calls lapsed while the page can still fund it', async () => {
    const w = await signsOnly()
    const stop = new AbortController()
    const stopped = w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      signal: stop.signal,
      onStep: (s) => s.step === 'asked' && stop.abort(new Error('Stopped')),
    })
    await expect(stopped).rejects.toThrow('Stopped')
    w.lapse()
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.passkeySends('active'),
    })
    expect(outcome.ok).toBe(true)
    expect(w.seen.asks).toHaveLength(1)
  })

  it('leaves an ordinary key that asks about every booking to fund its own', async () => {
    const w = await quotedOrder(undefined, 'always')
    const outcome = await w.buying.buy({
      resume: w.orderId,
      pollEvery: 1,
      onStep: (s) => s.step === 'asked' && w.decide('approved'),
    })
    expect(outcome.ok).toBe(true)
    expect(w.seen.reserves).toHaveLength(1)
  })
})
