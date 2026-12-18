import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dollars,
  offerVersionId,
  type ServiceOfferVersion,
  type ServiceOrder,
  type ThreadOrder,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { SellerStanding } from '../sandbox/seller-mandate.js'
import type { ThreadSellStep } from '../sandbox/thread-selling.js'
import { LISTEN_LOCK, machineFacts } from './listen-lock.js'
import { SANDBOX_DIR } from './platform.js'
import {
  introLines,
  openingPrice,
  planSale,
  readSellLoopArgs,
  runSellLoop,
  type SellLoopBuyer,
  type SellLoopDeps,
  sellLoop,
} from './sell-loop.js'
import { TestBuyerLimit, TestBuyerShort } from './sell-loop-buyer.js'

const HOUR = 3600n
const ACCEPTED_IN = `0x${'bb'.repeat(32)}` as Hex
const FUNDED_IN = `0x${'aa'.repeat(32)}` as Hex

const offer = (negotiation?: ServiceOfferVersion['negotiation']): ServiceOfferVersion => ({
  supplier: 'sandbox-seller',
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(10),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 2n * HOUR,
    maxPerBooking: 1,
    dailyCapacity: 20,
    freeCancelWindow: HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
  },
  ...(negotiation ? { negotiation } : {}),
})
const bargained = offer({ open: ['unitPrice'], leadTime: null })
const listed = offer()

const inForce = (negotiable: string[] = ['unitPrice']): SellerStanding =>
  ({
    state: 'in_force',
    notice: "Your agent sells under its seller's mandate.",
    chain: { current: { signed: { message: { negotiable } } } },
  }) as unknown as SellerStanding

const REPORT = [
  "From .avow in this folder. Buyers aren't named, since the folder doesn't keep them.",
  'Since 2026-12-12T00:00:00.000Z, 1 sale was accepted, $8 in all.',
]

/**
 * A selling agent and a test buyer in one process, standing in for both sides of a thread order:
 * the agent counters at `counter`, the buyer accepts and funds, and the agent accepts on the lock.
 */
function bargainWorld(o: { counter: bigint | null; standing?: SellerStanding }) {
  let state: 'none' | 'opened' | 'countered' | 'agreed' | 'funded' | 'accepted' = 'none'
  const stateNow = () => state
  const order = { orderId: 'thr_1', status: 'open' } as unknown as ThreadOrder
  const opened: bigint[] = []
  const standing = o.standing ?? inForce()
  const seller: SellLoopDeps['seller'] = {
    sellerStanding: async () => standing,
    published: async () => [bargained],
    threadInbox: async () =>
      state === 'opened' || state === 'funded'
        ? [{ ...order, status: state === 'funded' ? 'reserved' : 'open' } as ThreadOrder]
        : [],
    async sellThread(_order, onStep) {
      let step: ThreadSellStep
      if (state === 'opened') {
        if (o.counter === null) {
          state = 'agreed'
          step = { step: 'agreed', standing }
        } else {
          state = 'countered'
          step = { step: 'countered', change: { unitPrice: o.counter }, standing }
        }
      } else {
        state = 'accepted'
        step = { step: 'accepted', acceptedIn: ACCEPTED_IN, standing }
      }
      onStep?.(step)
    },
    inbox: async () => [],
    sell: async () => {},
  }
  const services: SellLoopBuyer['services'] = {
    async openThread(p) {
      opened.push(p.terms?.unitPrice ?? 0n)
      state = 'opened'
      return order
    },
    async acceptProposal() {
      state = 'agreed'
      return order
    },
    async negotiate(p) {
      p.onStep?.({ step: 'reserved', fundedIn: FUNDED_IN })
      state = 'funded'
      while (stateNow() !== 'accepted') await new Promise((done) => setTimeout(done, 1))
      return { ok: true, order }
    },
    buy: async () => {
      throw new Error('A bargain sends no fixed-price order')
    },
    withdrawThread: async () => null,
  }
  return { seller, services, opened }
}

function deps(
  seller: SellLoopDeps['seller'],
  buyer: SellLoopDeps['buyer'],
): { d: SellLoopDeps; lines: string[] } {
  const lines: string[] = []
  return {
    lines,
    d: {
      seller,
      buyer,
      report: async () => REPORT,
      log: (line) => lines.push(line),
      now: () => 1_800_000_000n,
      pollEvery: 1,
      stepWait: 2_000,
      sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    },
  }
}

const ready = (services: SellLoopBuyer['services']) => async () => ({
  services,
  businessId: 'sell-loop-buyer-1',
  made: true,
})

describe('avow-sandbox sell-loop', () => {
  it('takes an offer id and nothing else', () => {
    const id = `0x${'ab'.repeat(32)}`
    expect(readSellLoopArgs([])).toEqual({ offer: null })
    expect(readSellLoopArgs(['--offer', id])).toEqual({ offer: id })
    expect(readSellLoopArgs(['--offer', 'nope'])).toHaveProperty('error')
    expect(readSellLoopArgs(['--approve'])).toHaveProperty('error')
  })

  it('bargains when the offer and the mandate open the price, and orders at the listing otherwise', () => {
    expect(planSale([listed, bargained], ['unitPrice'], null)).toMatchObject({
      kind: 'bargain',
      offer: bargained,
    })
    const fixed = planSale([listed], ['unitPrice'], null)
    expect(fixed).toMatchObject({
      kind: 'fixed',
      why: expect.stringContaining("doesn't open its price"),
    })
    const unopened = planSale([bargained], [], null)
    expect(unopened).toMatchObject({
      kind: 'fixed',
      why: expect.stringContaining('--may-bargain price'),
    })
    expect(planSale([bargained, listed], ['unitPrice'], offerVersionId(listed))).toMatchObject({
      kind: 'fixed',
      offer: listed,
    })
    expect(planSale([], ['unitPrice'], null)).toMatchObject({
      error: expect.stringContaining('offer publish'),
    })
  })

  it('opens at 60% of the listing', () => {
    expect(openingPrice(bargained)).toBe(dollars(6))
    expect(openingPrice({ ...bargained, unitPrice: 20_000n })).toBe(12_000n)
  })

  it('says what it spends and labels the buyer a test business before it sets anything up', () => {
    const text = introLines({ kind: 'bargain', offer: bargained }).join('\n')
    expect(text).toContain('test business no check has verified')
    expect(text).toContain('.avow/sell-loop-buyer')
    expect(text).toContain('its test dollars')
    expect(text).toContain('Your business spends nothing')
    expect(text.replace('no check has verified', '')).not.toContain('verified')
  })

  it("starts nothing without a seller's mandate, and points at guided setup", async () => {
    let asked = false
    const { d, lines } = deps(
      {
        ...bargainWorld({ counter: null }).seller,
        sellerStanding: async () => ({ state: 'missing', notice: 'No mandate.' }),
      },
      async () => {
        asked = true
        throw new Error('no buyer')
      },
    )
    expect(await runSellLoop(d)).toEqual({ ok: false })
    expect(asked).toBe(false)
    expect(lines.join('\n')).toContain('npx avow-sandbox ask-to-sell')
    expect(lines.join('\n')).toContain('started nothing')
  })

  it('prints each move with its price, the acceptance on the lock, then the sales report', async () => {
    const world = bargainWorld({ counter: dollars(8) })
    const { d, lines } = deps(world.seller, ready(world.services))
    expect(await runSellLoop(d)).toEqual({ ok: true })
    expect(world.opened).toEqual([dollars(6)])
    const text = lines.join('\n')
    expect(text).toContain('opened thread thr_1 for one unit at $6, 60% of your listed $10')
    expect(text).toContain("countered the buyer's proposal with $8 a unit")
    expect(text).toContain("The test buyer accepted your agent's counter-offer at $8 a unit.")
    expect(text).toContain(`funded the agreed terms in its own lock. `)
    expect(text).toContain(`/tx/${FUNDED_IN}`)
    expect(text).toContain("accepted on the buyer's lock")
    expect(text).toContain(ACCEPTED_IN)
    expect(text).toContain('sell-loop-buyer-1, a test business')
    // The report comes last, as sales prints it.
    expect(lines.slice(-REPORT.length)).toEqual(REPORT)
  })

  it("ends at the agent's acceptance when it agrees to the opening as it stands", async () => {
    const world = bargainWorld({ counter: null })
    const { d, lines } = deps(world.seller, ready(world.services))
    expect(await runSellLoop(d)).toEqual({ ok: true })
    expect(lines.join('\n')).toContain("accepted the buyer's proposal")
    expect(lines.join('\n')).not.toContain("accepted your agent's counter-offer")
  })

  it('stops when the agent declines, and commits nothing', async () => {
    const world = bargainWorld({ counter: dollars(8) })
    world.seller.sellThread = async (_o, onStep) =>
      onStep?.({
        step: 'declined',
        reason: 'supplier.not_authorized',
        refusal: 'counterparty.not_eligible',
        standing: inForce(),
      })
    const { d, lines } = deps(world.seller, ready(world.services))
    expect(await runSellLoop(d)).toEqual({ ok: false })
    expect(lines.join('\n')).toContain('declined')
    expect(lines.join('\n')).not.toContain('What npx avow-sandbox sales says now')
  })

  it('orders at the listing when the offer opens nothing, and says why', async () => {
    let quoted = false
    const order = { orderId: 'ord_1', status: 'new' } as unknown as ServiceOrder
    const seller: SellLoopDeps['seller'] = {
      ...bargainWorld({ counter: null }).seller,
      published: async () => [listed],
      inbox: async () => [order],
      async sell(_order, onStep) {
        if (!quoted) {
          quoted = true
          onStep?.({ step: 'quoted', standing: inForce() })
        } else onStep?.({ step: 'accepted', acceptedIn: ACCEPTED_IN, standing: inForce() })
      },
    }
    const services: SellLoopBuyer['services'] = {
      ...bargainWorld({ counter: null }).services,
      async buy(p) {
        p.onStep?.({ step: 'ordered', order })
        while (!quoted) await new Promise((done) => setTimeout(done, 1))
        p.onStep?.({ step: 'reserved', fundedIn: FUNDED_IN })
        await new Promise((done) => setTimeout(done, 20))
        return { ok: true, order } as never
      },
    }
    const { d, lines } = deps(seller, ready(services))
    expect(await runSellLoop(d)).toEqual({ ok: true })
    const text = lines.join('\n')
    expect(text).toContain("doesn't open its price to bargaining")
    expect(text).toContain('The test buyer sent order ord_1 at the listed terms.')
    expect(text).toContain("Your agent accepted order ord_1 on the test buyer's lock")
  })

  it("says plainly when the sandbox's daily limit stops the test buyer, or its dollars run short", async () => {
    for (const [error, said] of [
      [
        new TestBuyerLimit('One network address can set up a limited number of businesses a day.'),
        'reuses it',
      ],
      [new TestBuyerShort(dollars(1), dollars(5), null), 'holds $1 in test dollars'],
    ] as const) {
      const { d, lines } = deps(bargainWorld({ counter: null }).seller, async () => {
        throw error
      })
      expect(await runSellLoop(d)).toEqual({ ok: false })
      expect(lines.join('\n')).toContain(said)
    }
  })

  it("stops the test buyer's side when your agent stops, so nothing runs on", async () => {
    const order = { orderId: 'ord_1', status: 'new' } as unknown as ServiceOrder
    let stopped = false
    const seller: SellLoopDeps['seller'] = {
      ...bargainWorld({ counter: null }).seller,
      published: async () => [listed],
      inbox: async () => [order],
      sell: async () => {
        throw new Error(
          "The seller's mandate doesn't allow this sale (seller_mandate.under_price_floor).",
        )
      },
    }
    const services: SellLoopBuyer['services'] = {
      ...bargainWorld({ counter: null }).services,
      async buy(p) {
        p.onStep?.({ step: 'ordered', order })
        await new Promise<void>((done) => p.signal?.addEventListener('abort', () => done()))
        stopped = true
        throw new Error('stopped')
      },
    }
    const { d, lines } = deps(seller, ready(services))
    expect(await runSellLoop(d)).toEqual({ ok: false })
    expect(stopped).toBe(true)
    expect(lines.join('\n')).toContain('Your agent stopped before it accepted')
    expect(lines.join('\n')).toContain('seller_mandate.under_price_floor')
  })

  it("says a reserve is left in the test buyer's lock when your agent doesn't accept the funded thread", async () => {
    const world = bargainWorld({ counter: null })
    const sellThread = world.seller.sellThread
    // Your agent agrees to the opening, then never accepts the funded thread.
    world.seller.sellThread = async (order, onStep) => {
      if (order.status === 'open') await sellThread(order, onStep)
    }
    world.services.negotiate = async (p) => {
      p.onStep?.({ step: 'reserved', fundedIn: FUNDED_IN })
      await new Promise<void>((done) => p.signal?.addEventListener('abort', () => done()))
      throw new Error('This operation was aborted')
    }
    const { d, lines } = deps(world.seller, ready(world.services))
    expect(await runSellLoop({ ...d, stepWait: 50 })).toEqual({ ok: false })
    const text = lines.join('\n')
    expect(text).toContain("Your agent didn't accept thread thr_1 in time")
    expect(text).toContain("The test buyer's reserve is in its own lock")
    expect(text).toContain('goes back to the test buyer at the acceptance deadline')
    expect(text).not.toContain('nothing was committed')
  })

  it("says a reserve may be left in the test buyer's lock when your agent stops after a quote", async () => {
    for (const [funded, said] of [
      [true, "The test buyer's reserve is in its own lock"],
      [false, 'so it may be in its own lock'],
    ] as const) {
      const order = { orderId: 'ord_1', status: 'new' } as unknown as ServiceOrder
      let quoted = false
      const seller: SellLoopDeps['seller'] = {
        ...bargainWorld({ counter: null }).seller,
        published: async () => [listed],
        inbox: async () => [order],
        async sell(_order, onStep) {
          if (quoted) throw new Error('Avow was unreachable')
          quoted = true
          onStep?.({ step: 'quoted', standing: inForce() })
        },
      }
      const services: SellLoopBuyer['services'] = {
        ...bargainWorld({ counter: null }).services,
        async buy(p) {
          p.onStep?.({ step: 'ordered', order })
          while (!quoted) await new Promise((done) => setTimeout(done, 1))
          p.onStep?.({ step: 'quoted', order })
          if (funded) p.onStep?.({ step: 'reserved', fundedIn: FUNDED_IN })
          await new Promise<void>((done) => p.signal?.addEventListener('abort', () => done()))
          throw new Error('This operation was aborted')
        },
      }
      const { d, lines } = deps(seller, ready(services))
      expect(await runSellLoop(d)).toEqual({ ok: false })
      const text = lines.join('\n')
      expect(text).toContain('Your agent stopped before sell-loop saw it accept')
      expect(text).toContain(said)
      expect(text).not.toContain('nothing was committed')
    }
  })

  it('looks at the listener lock on a dry run, refuses as a run would, and takes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-sell-loop-dry-'))
    const avow = join(dir, SANDBOX_DIR)
    mkdirSync(avow)
    // A listener that still runs holds the folder: this test's own parent process.
    const { me } = machineFacts()
    const lock = `${JSON.stringify({ pid: process.ppid, host: me.host, boot: me.boot, start: null })}\n`
    writeFileSync(join(avow, LISTEN_LOCK), lock)
    const said: string[] = []
    const ended = await sellLoop({
      folder: dir,
      offer: null,
      log: (l) => said.push(l),
      dryRun: true,
    })
    expect(ended).toEqual({ ok: false })
    expect(said).toEqual([
      expect.stringContaining('A listener in this folder would answer the test buyer'),
    ])
    // The lock is the listener's as it was, and nothing else is in the folder.
    expect(readFileSync(join(avow, LISTEN_LOCK), 'utf8')).toBe(lock)
    expect(readdirSync(avow)).toEqual([LISTEN_LOCK])
  })
})
