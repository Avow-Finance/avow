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
import type { Want, WantDeps } from './want.js'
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

const sellers = (...offers: ServiceOfferVersion[]): SandboxTestSellers => ({
  listed: true,
  sellers: [...new Set(offers.map((o) => o.supplier))].map((id, i) => ({
    businessId: id,
    name: `Seller ${i} (test business)`,
    offers: offers.filter((o) => o.supplier === id),
  })),
})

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
  }
  return { deps: d, checked }
}

describe('whom a want tenders among', () => {
  it('invites each seller of one item whose fit passes the mandate, best first', async () => {
    const a = h100(sellerId(1), 190)
    const b = h100(sellerId(2), 180)
    const refused = h100(sellerId(3), 150)
    const { deps: d } = deps(sellers(a, b, refused), (o) => o.supplier === refused.supplier)
    const plan = await planWantTender(d, want)
    expect(plan?.item).toBe('Test H100 hour')
    expect(plan?.invited.map((c) => c.version)).toEqual([b, a])
    expect(plan?.invited.every((c) => c.testBusiness)).toBe(true)
  })

  it('tenders for the best item two sellers sell, leaving out one sold by a single seller', async () => {
    const lone = h100(sellerId(1), 100, 'Test H100 spot hour')
    const a = h100(sellerId(2), 190)
    const b = h100(sellerId(3), 200)
    const { deps: d } = deps(sellers(lone, a, b))
    const plan = await planWantTender(d, want)
    expect(plan?.item).toBe('Test H100 hour')
    expect(plan?.invited.map((c) => c.version.supplier)).toEqual([sellerId(2), sellerId(3)])
  })

  it('posts nothing when fewer than two sellers pass, so the want books as it would', async () => {
    const a = h100(sellerId(1), 190)
    const b = h100(sellerId(2), 180)
    const { deps: d } = deps(sellers(a, b), (o) => o.supplier === b.supplier)
    expect(await planWantTender(d, want)).toBeNull()
  })

  it('invites at most WANT_TENDER_INVITES_MAX sellers', async () => {
    const offers = Array.from({ length: 8 }, (_, i) => h100(sellerId(i + 1), 100 + i * 10))
    const { deps: d } = deps(sellers(...offers))
    const plan = await planWantTender(d, want)
    expect(plan?.invited).toHaveLength(WANT_TENDER_INVITES_MAX)
  })

  it('invites a fit that opens its price over the budget, checked at the ceiling unit price', async () => {
    const dear: ServiceOfferVersion = {
      ...h100(sellerId(1), 300),
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const a = h100(sellerId(2), 190)
    const { deps: d, checked } = deps(sellers(dear, a))
    const plan = await planWantTender(d, want)
    expect(checked).not.toContain(dear)
    // Every fit is checked at the top unit price a bid within $400 for 192 units can name.
    expect(checked.map((o) => o.unitPrice)).toEqual([2_083_333n, 2_083_333n])
    expect(plan?.invited.map((c) => c.version)).toEqual([a, dear])
  })

  it('checks each fit at the top price the ceiling allows, so a cap just under it refuses', async () => {
    // A mandate that lets one commitment's price reach $399.50: past $399.36, which $2.08 a unit
    // for 192 units comes to, and short of the $399.999936 a bid at the ceiling can reach.
    const cap = 399_500_000n
    const a = h100(sellerId(1), 190)
    const b = h100(sellerId(2), 200)
    const { deps: d, checked } = deps(
      sellers(a, b),
      (o) => o.unitPrice * BigInt(want.quantity) > cap,
    )
    expect(await planWantTender(d, want)).toBeNull()
    expect(checked.map((o) => o.unitPrice * BigInt(want.quantity))).toEqual([
      399_999_936n,
      399_999_936n,
    ])
    expect(ceilingUnitPrice(want) * 192n).toBeLessThanOrEqual(want.maxTotal)
  })

  it('leaves out a fit that opens its price when the mandate refuses it at the ceiling', async () => {
    const dear: ServiceOfferVersion = {
      ...h100(sellerId(1), 300),
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const a = h100(sellerId(2), 190)
    const { deps: d } = deps(sellers(dear, a), (o) => o.supplier === sellerId(1))
    expect(await planWantTender(d, want)).toBeNull()
  })

  it("holds the quantity to the person's words before anything is checked", async () => {
    const { deps: d, checked } = deps(sellers(h100(sellerId(1), 190), h100(sellerId(2), 180)))
    await expect(planWantTender(d, { ...want, words: '8 H100s' })).rejects.toBeInstanceOf(
      WantWordsRefused,
    )
    expect(checked).toEqual([])
  })

  it("posts the want's units and delivery, its budget as the ceiling, open the spec's minimum", async () => {
    const { deps: d } = deps(sellers(h100(sellerId(1), 190), h100(sellerId(2), 180)))
    const plan = await planWantTender(d, want)
    if (!plan) throw new Error('expected a plan')
    expect(WANT_TENDER_OPEN).toBe(AUCTION_OPEN_MIN)
    expect(wantTenderDraft(plan, want)).toEqual({
      item: 'Test H100 hour',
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
