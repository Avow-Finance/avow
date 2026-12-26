import {
  AUCTION_OPEN_MIN,
  dollars,
  NO_SETUP_CEILINGS,
  type ServiceOfferVersion,
  type SignedNotice,
  serviceOfferTerms,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { deployment } from '../test/sandbox-business.js'
import type { ServicePreflight } from './agent.js'
import type { AuctionOutcome } from './auction-reading.js'
import type { AwardOrdered } from './auctions.js'
import { memoryStore } from './store.js'
import type { SandboxTestSellers } from './test-sellers.js'
import { discoverForWant, type Want, type WantDeps } from './want.js'
import { WantWordsRefused } from './want-quantity.js'
import {
  ceilingUnitPrice,
  type KeptWantTender,
  loadWantTender,
  loadWantTenderRecord,
  planWantTender,
  postedFor,
  runWantTender,
  STUCK_TENDER_WORDS,
  saveWantTender,
  tenderOrderFunded,
  tenderStep,
  WANT_TENDER_INVITES_MAX,
  WANT_TENDER_OPEN,
  wantTenderDraft,
} from './want-tender.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const sellerId = (n: number) => `sandbox-${n.toString(16).padStart(2, '0').repeat(20)}`

/** An H100 hour from `supplier` at `cents` a unit, named `name`. */
function h100(supplier: string, cents: number, name = 'Test H100 hour'): ServiceOfferVersion {
  return {
    supplier,
    item: { name, summary: 'A test hour of H100 time from a test business. Nothing is billed.' },
    currency: 'USD',
    unitPrice: BigInt(cents) * 10_000n,
    rules: {
      evidence: 'None. This is a test item and nothing is delivered.',
      leadTime: HOUR,
      maxPerBooking: 500,
      dailyCapacity: 500,
      freeCancelWindow: 900n,
      lateCancellationBps: 2_000,
      noShowBps: 5_000,
      payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
    },
  }
}

/** 192 H100 hours by tomorrow, for at most $400. */
const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 24n * HOUR,
  maxTotal: dollars(400),
}

/** Tinderbrook's kind of standing H100 hour: over the $400 budget, opening its price. */
const standing = (supplier: string): ServiceOfferVersion => ({
  ...h100(supplier, 220),
  negotiation: { open: ['unitPrice'], leadTime: null },
})

/** A fixed-price tender H100 hour from `supplier` at `cents` a unit. */
const tenderHour = (supplier: string, cents: number, name = 'Test H100 tender hour') =>
  h100(supplier, cents, name)

/** One test seller with its standing offers and the tender offers it bids with. */
interface Seller {
  id: string
  standing?: ServiceOfferVersion[]
  tenders?: { offer: ServiceOfferVersion; tendersFor?: string }[]
}

const sellers = (...list: Seller[]): SandboxTestSellers => ({
  listed: true,
  sellers: list.map((s, i) => ({
    businessId: s.id,
    name: `Seller ${i} (test business)`,
    offers: s.standing ?? [h100(s.id, 500, 'Test ping hour')],
  })),
  // Listed apart from the sellers, as the deployment file's own key lists them.
  tenderOffers: {
    ok: true,
    value: list.flatMap((s) =>
      (s.tenders ?? []).map((t) => ({
        businessId: s.id,
        tendersFor: t.tendersFor ?? 'Test H100 hour',
        offer: t.offer,
      })),
    ),
  },
})

/** Tinderbrook with its standing hour, and every other seller bidding a tender hour alone. */
const market = (...bids: [number, number][]) =>
  sellers(
    ...bids.map(([n, cents], i) => ({
      id: sellerId(n),
      ...(i === 0 ? { standing: [standing(sellerId(n))] } : {}),
      tenders: [{ offer: tenderHour(sellerId(n), cents) }],
    })),
  )

/** A want's dependencies over the test sellers given, the mandate refusing what `refuse` names. */
function deps(
  tested: SandboxTestSellers,
  refuse: (o: ServiceOfferVersion) => boolean = () => false,
) {
  const checked: ServiceOfferVersion[] = []
  const d: WantDeps = {
    clock: () => NOW,
    search: async () => ({ ok: false, reason: 'offer.listing_unavailable', notice: 'none' }),
    testSellers: async () => tested,
    mandate: async () => {
      throw new Error('a tender reads no mandate beyond the check')
    },
    ceilings: async () => NO_SETUP_CEILINGS,
    check: async ({ offer, quantity, builtAt }) => {
      checked.push(offer)
      const terms = serviceOfferTerms(offer, quantity, builtAt, settlement)
      return (
        refuse(offer)
          ? { passes: false, code: 'mandate.supplier_not_allowed', layer: 'sdk', terms }
          : { passes: true, terms, authorized: {} }
      ) as ServicePreflight
    },
    agentKey: async () => '0x00000000000000000000000000000000000a6e47',
    bargainSecret: async () => `0x${'5e'.repeat(32)}`,
  }
  return { deps: d, checked }
}

describe('whom a want tenders among', () => {
  it('maps the standing item to the tender item and invites each seller that passes', async () => {
    const { deps: d } = deps(
      market([1, 200], [2, 190], [3, 150]),
      (o) => o.supplier === sellerId(3),
    )
    const plan = await planWantTender(d, want)
    expect(plan?.item).toBe('Test H100 tender hour')
    expect(plan?.invited.map((c) => c.version.supplier)).toEqual([sellerId(2), sellerId(1)])
    expect(plan?.invited.every((c) => c.testBusiness)).toBe(true)
  })

  it("refuses a tender, and leaves a plain want as it is, when the tender offers can't be read", async () => {
    const list: SandboxTestSellers = {
      ...(market([1, 200], [2, 190]) as Extract<SandboxTestSellers, { listed: true }>),
      tenderOffers: { ok: false, reason: 'message.invalid' },
    }
    const { deps: d, checked } = deps(list)
    await expect(planWantTender(d, want)).rejects.toThrow("can't read the sandbox's list")
    expect(checked).toEqual([])
    expect((await discoverForWant(d, want, NOW)).candidates).toHaveLength(1)
  })

  it('never shows a plain want a tender offer', async () => {
    const { deps: d } = deps(market([1, 200], [2, 190]))
    const { candidates } = await discoverForWant(d, want, NOW)
    expect(candidates.map((c) => c.version.item.name)).toEqual(['Test H100 hour'])
  })

  it("reads no tender offer for an item none of the want's standing fits sells", async () => {
    const list = sellers(
      { id: sellerId(1), standing: [standing(sellerId(1))] },
      {
        id: sellerId(2),
        tenders: [{ offer: tenderHour(sellerId(2), 190), tendersFor: 'Test A100 hour' }],
      },
      {
        id: sellerId(3),
        tenders: [{ offer: tenderHour(sellerId(3), 180), tendersFor: 'Test A100 hour' }],
      },
    )
    const { deps: d, checked } = deps(list)
    expect(await planWantTender(d, want)).toBeNull()
    expect(checked).toEqual([])
  })

  it('leaves out a tender offer sold by another unit of time, or over the budget', async () => {
    const list = sellers(
      {
        id: sellerId(1),
        standing: [standing(sellerId(1))],
        tenders: [{ offer: tenderHour(sellerId(1), 190, 'Test H100 tender day') }],
      },
      { id: sellerId(2), tenders: [{ offer: tenderHour(sellerId(2), 220) }] },
      { id: sellerId(3), tenders: [{ offer: tenderHour(sellerId(3), 180) }] },
    )
    const { deps: d, checked } = deps(list)
    expect(await planWantTender(d, want)).toBeNull()
    expect(checked.map((o) => o.supplier)).toEqual([sellerId(3)])
  })

  it('posts nothing when fewer than two sellers pass, so the want books as it would', async () => {
    const { deps: d } = deps(market([1, 200], [2, 190]), (o) => o.supplier === sellerId(2))
    expect(await planWantTender(d, want)).toBeNull()
  })

  it('invites at most WANT_TENDER_INVITES_MAX sellers', async () => {
    const bids = Array.from({ length: 8 }, (_, i) => [i + 1, 100 + i * 10] as [number, number])
    const { deps: d } = deps(market(...bids))
    const plan = await planWantTender(d, want)
    expect(plan?.invited).toHaveLength(WANT_TENDER_INVITES_MAX)
  })

  it('checks each tender offer at the top price the ceiling allows, so a cap just under it refuses', async () => {
    // A mandate that lets one commitment's price reach $399.50: past $399.36, which $2.08 a unit
    // for 192 units comes to, and short of the $399.999936 a bid at the ceiling can reach.
    const cap = 399_500_000n
    const { deps: d, checked } = deps(
      market([1, 200], [2, 190]),
      (o) => o.unitPrice * BigInt(want.quantity) > cap,
    )
    expect(await planWantTender(d, want)).toBeNull()
    expect(checked.map((o) => [o.item.name, o.unitPrice])).toEqual([
      ['Test H100 tender hour', 2_083_333n],
      ['Test H100 tender hour', 2_083_333n],
    ])
    expect(ceilingUnitPrice(want) * 192n).toBeLessThanOrEqual(want.maxTotal)
  })

  it("holds the quantity to the person's words before anything is checked", async () => {
    const { deps: d, checked } = deps(market([1, 200], [2, 190]))
    await expect(planWantTender(d, { ...want, words: '8 H100s' })).rejects.toBeInstanceOf(
      WantWordsRefused,
    )
    expect(checked).toEqual([])
  })

  it("posts the tender item's exact name, the want's units and delivery, its budget as the ceiling", async () => {
    const { deps: d } = deps(market([1, 200], [2, 190]))
    const plan = await planWantTender(d, want)
    if (!plan) throw new Error('expected a plan')
    expect(WANT_TENDER_OPEN).toBe(AUCTION_OPEN_MIN)
    expect(wantTenderDraft(plan, want)).toEqual({
      item: 'Test H100 tender hour',
      quantity: 192,
      deliverBy: want.deliverBy,
      suppliers: [sellerId(2), sellerId(1)],
      ceiling: dollars(400),
      openFor: AUCTION_OPEN_MIN,
    })
  })
})

const NOTICE = `0x${'ab'.repeat(32)}` as Hex
const kept: KeptWantTender = {
  want: { ...want, offsetMinutes: 540, words: '192 H100 hours' },
  noticeHash: NOTICE,
  item: 'Test H100 hour',
  startedAt: NOW,
  closesAt: NOW + 300n,
  invited: [{ businessId: sellerId(1), name: 'Seller 0 (test business)', testBusiness: true }],
}

describe('the tender a folder keeps for a want', () => {
  it('reads back what it kept, and nothing once forgotten', async () => {
    const store = memoryStore()
    await saveWantTender(store, kept)
    expect(await loadWantTender(store)).toEqual(kept)
    await saveWantTender(store, null)
    expect(await loadWantTender(store)).toBeNull()
    expect(await store.read('want-tender')).toContain('"tender": null')
  })

  it('reads a tender still posting apart from one posted, and neither as no tender', async () => {
    const store = memoryStore()
    const { noticeHash: _, closesAt: __, ...posting } = kept
    await saveWantTender(store, posting)
    expect(await loadWantTenderRecord(store)).toEqual(posting)
    expect(await loadWantTender(store)).toBeNull()
  })

  it('throws on anything but a tender it can read or an explicit null, saying how to clear it', async () => {
    for (const text of ['{}', '{"want": null}', '{"tender": {"want": {}}}', 'not json']) {
      const store = memoryStore()
      await store.write('want-tender', text)
      await expect(loadWantTenderRecord(store), text).rejects.toThrow(STUCK_TENDER_WORDS)
    }
  })

  it('finds the notice a posting started by its item, units, delivery, ceiling and sellers', () => {
    const notice = (over: Record<string, unknown> = {}) =>
      ({
        kind: 'tender',
        notice: {
          message: {
            item: kept.item,
            quantity: kept.want.quantity,
            postedAt: NOW,
            deliverBy: kept.want.deliverBy,
            ceiling: kept.want.maxTotal,
            suppliers: [sellerId(1)],
            ...over,
          },
        },
      }) as unknown as SignedNotice
    expect(postedFor(kept, notice())).toBe(true)
    // An identical tender posted before this posting started was another want's.
    expect(postedFor(kept, notice({ postedAt: NOW - 1n }))).toBe(false)
    expect(postedFor(kept, notice({ quantity: 1 }))).toBe(false)
    expect(postedFor(kept, notice({ ceiling: null }))).toBe(false)
    expect(postedFor(kept, notice({ suppliers: [sellerId(1), sellerId(2)] }))).toBe(false)
    expect(postedFor(kept, { kind: 'auction' } as SignedNotice)).toBe(false)
  })

  it('counts an order funded once its reserve is on the lock', () => {
    expect(['reserved', 'accepted'].map(tenderOrderFunded)).toEqual([true, true])
    expect(['open', 'agreed', 'closed', undefined].map(tenderOrderFunded)).toEqual([
      false,
      false,
      false,
      false,
    ])
  })
})

const awarded = { state: 'awarded', forYou: {} } as unknown as AuctionOutcome
const ordered = (status: string) => ({ order: { status } }) as unknown as AwardOrdered

/** The calls a tender runs through, answering each read in turn from `reads`. */
function calls(reads: AuctionOutcome[], order: AwardOrdered = ordered('accepted')) {
  const slept: number[] = []
  const orderedOn: Hex[] = []
  return {
    slept,
    orderedOn,
    calls: {
      outcome: async () => {
        const next = reads.shift()
        if (!next) throw new Error('read too often')
        return next
      },
      orderAward: async (hash: Hex) => {
        orderedOn.push(hash)
        return order
      },
      now: () => NOW,
      sleep: async (ms: number) => {
        slept.push(ms)
      },
    },
  }
}

describe("running a want's tender", () => {
  it('waits for the close, reads until the award, orders under it and forgets the tender', async () => {
    const store = memoryStore()
    await saveWantTender(store, kept)
    const run = calls([
      { state: 'bidding', bidding: 'open' },
      { state: 'awarding' } as AuctionOutcome,
      awarded,
    ])
    const end = await runWantTender(run.calls, store, kept, { pollEvery: 10 })
    expect(end.kind).toBe('ordered')
    expect(run.slept).toEqual([300_000, 10, 10])
    expect(run.orderedOn).toEqual([NOTICE])
    expect(await loadWantTender(store)).toBeNull()
  })

  it('keeps the tender when the order under the award funded nothing, for the fallback', async () => {
    const store = memoryStore()
    await saveWantTender(store, kept)
    const run = calls([awarded], ordered('closed'))
    expect((await runWantTender(run.calls, store, kept)).kind).toBe('ordered')
    expect(await loadWantTender(store)).toEqual(kept)
  })

  it('orders nothing when no bid could be awarded or every award ended, and forgets it', async () => {
    for (const state of ['unawarded', 'lapsed'] as const) {
      const store = memoryStore()
      await saveWantTender(store, kept)
      const run = calls([{ state } as AuctionOutcome])
      expect(await runWantTender(run.calls, store, kept)).toEqual({ kind: state })
      expect(run.orderedOn).toEqual([])
      expect(await loadWantTender(store)).toBeNull()
    }
  })

  it('carries on an order that went ahead, and acts on no award for another key', () => {
    expect(tenderStep({ state: 'went_ahead' } as AuctionOutcome)).toBe('order')
    expect(() => tenderStep({ state: 'awarded', forYou: null } as AuctionOutcome)).toThrow(
      "doesn't name this agent's key",
    )
  })
})
