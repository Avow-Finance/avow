import {
  dollars,
  type Mandate,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  serviceOfferTerms,
  type TenderNotice,
  toWire,
} from '@avow-finance/spec'
import { type Hex, zeroAddress, zeroHash } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import type { KeptAuction } from './auction-kept.js'
import type { AuctionOutcome } from './auction-reading.js'
import type { AwardOrdered, TenderDraft } from './auctions.js'
import type { SandboxStore } from './store.js'
import { loadWantTender, loadWantTenderRecord, saveWantTender } from './want-tender.js'

/**
 * A want's tender through `sandboxServices`, against a stand-in for Avow's auction calls: the
 * stand-in keeps every notice it's asked to post, as the folder's auction store does, reads each
 * outcome as the test says and answers the order under the award.
 */

const ONE = `sandbox-${'a1'.repeat(20)}`
const TWO = `sandbox-${'b2'.repeat(20)}`
const BUYER = 'sandbox-buyer'

/** A fixed-price GPU hour from `supplier`, as a stand-in test seller lists one. */
const gpuHour = (supplier: string, price: number, name = 'Test GPU hour'): ServiceOfferVersion => ({
  supplier,
  item: { name, summary: 'An example hour of GPU time. Nothing is billed.' },
  currency: 'USD',
  unitPrice: dollars(price),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 900n,
    maxPerBooking: 10,
    dailyCapacity: 100,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
})

const sellers = [
  { businessId: ONE, name: 'Example One (test business)', offers: [toWire(gpuHour(ONE, 2))] },
  { businessId: TWO, name: 'Example Two (test business)', offers: [toWire(gpuHour(TWO, 3))] },
]

/**
 * The fixed-price tender hour each seller bids with on tenders for its standing hour, under the
 * file's own key beside the sellers, where an SDK from before them never looks.
 */
const testSellerTenderOffers = [ONE, TWO].map((id, i) => ({
  businessId: id,
  tendersFor: 'Test GPU hour',
  offer: toWire(gpuHour(id, 2 + i, 'Test GPU tender hour')),
}))

const settlement = {
  arbiter: deployment.arbiter,
  day90SupplierShareBps: deployment.day90SupplierShareBps,
}
const now = () => BigInt(Math.floor(Date.now() / 1000))

const mandate: Mandate = {
  mandateId: zeroHash,
  businessId: BUYER,
  agentId: 'agt_buyer',
  account: zeroAddress,
  agentKey: zeroAddress,
  actions: ['reserve'],
  currency: 'USD',
  capPerCommitment: dollars(50),
  capOpenReserves: dollars(100),
  suppliers: [ONE, TWO],
  categories: [SERVICE_CATEGORY],
  paymentLimits: [{ token: zeroAddress, amount: dollars(100), period: 86_400n }],
  approvalRule: { kind: 'never' },
  expiry: 4_000_000_000n,
  nonce: 1n,
}

const stand = vi.hoisted(() => ({
  notices: [] as unknown[],
  posts: 0,
  again: [] as string[],
  reads: [] as unknown[],
  ordered: [] as string[],
}))

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({
    checkOrder: async (o: { offer: ServiceOfferVersion; quantity: number; builtAt: bigint }) => ({
      passes: true,
      authorized: { perCommitment: dollars(50), atOnce: dollars(100), suppliers: [], until: 0n },
      price: dollars(8),
      amounts: null,
      terms: serviceOfferTerms(o.offer, o.quantity, o.builtAt, settlement),
    }),
    mandate: { message: { ...mandate, agentKey: '0x00000000000000000000000000000000000a6e47' } },
    searchOffers: async () => ({ ok: false, reason: 'offer.listing_unavailable', notice: '' }),
  }),
}))
vi.mock('./auctions.js', async (original) => ({
  ...(await original<typeof import('./auctions.js')>()),
  sandboxAuctions: async () => ({
    businessId: BUYER,
    postTender: async (t: TenderDraft) => {
      stand.posts += 1
      const message: Partial<TenderNotice> = {
        buyer: BUYER,
        item: t.item,
        quantity: t.quantity,
        deliverBy: t.deliverBy,
        suppliers: [...new Set(t.suppliers)].sort(),
        ceiling: t.ceiling ?? null,
        postedAt: now(),
        closesAt: now() - 1n,
      }
      const kept = {
        role: 'poster',
        noticeHash: `0x${String(stand.posts).padStart(64, '0')}`,
        notice: { kind: 'tender', spec: null, notice: { message } },
      }
      stand.notices.push(kept)
      return kept
    },
    auctions: async () => stand.notices,
    postAgain: async (hash: Hex) => {
      stand.again.push(hash)
      return stand.notices.find((n) => (n as KeptAuction).noticeHash === hash)
    },
    outcome: async () => stand.reads.shift(),
    orderAward: async (hash: Hex) => {
      stand.ordered.push(hash)
      return { order: { status: 'accepted' } } as unknown as AwardOrdered
    },
  }),
}))

const { sandboxServices } = await import('./services.js')

const want = { what: 'GPU hour', quantity: 4, deliverBy: now() + 86_400n, maxTotal: dollars(20) }

async function buyer(wrap: (store: SandboxStore) => SandboxStore = (s) => s) {
  const { store } = await folderWithAgent(BUYER, {
    suppliers: [ONE, TWO],
    categories: [SERVICE_CATEGORY],
  })
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json')
      return json({ ...wire(deployment), testSellers: sellers, testSellerTenderOffers })
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  const held = wrap(store)
  return { services: await sandboxServices({ store: held, fetch }), store }
}

beforeEach(() => {
  stand.notices.length = 0
  stand.posts = 0
  stand.again.length = 0
  stand.reads.length = 0
  stand.ordered.length = 0
})

describe('a want with a tender, through sandboxServices', () => {
  it('posts one tender among both sellers, keeps it, and orders under the award', async () => {
    const { services, store } = await buyer()
    stand.reads.push({ state: 'awarded', forYou: {} } as unknown as AuctionOutcome)
    const posted: unknown[] = []
    const outcome = await services.want(want, {
      tender: true,
      pollEvery: 1,
      onTender: (t) => posted.push(t),
    })
    expect(stand.posts).toBe(1)
    expect(posted).toMatchObject([
      {
        carried: false,
        tender: {
          item: 'Test GPU tender hour',
          invited: [{ businessId: ONE }, { businessId: TWO }],
        },
      },
    ])
    const notice = (stand.notices[0] as KeptAuction).notice.notice.message as TenderNotice
    // The tender names the tender offers' item exactly, which no plain want reads.
    expect(notice).toMatchObject({
      item: 'Test GPU tender hour',
      suppliers: [ONE, TWO].sort(),
      ceiling: dollars(20),
      quantity: 4,
    })
    expect(stand.ordered).toEqual([(stand.notices[0] as KeptAuction).noticeHash])
    expect(outcome).toMatchObject({ kind: 'tendered', end: { kind: 'ordered' } })
    // Funded, so the folder forgets the tender.
    expect(await loadWantTender(store)).toBeNull()
  })

  it('keeps the tender it posted, and carries it on for the same want without posting again', async () => {
    const { services, store } = await buyer()
    const first = await services.tenderForWant(want)
    expect(first?.carried).toBe(false)
    expect(await loadWantTender(store)).toEqual(first?.tender)
    const again = await services.tenderForWant(want)
    expect(again).toEqual({ tender: first?.tender, carried: true })
    expect(stand.posts).toBe(1)
  })

  it('posts once when two calls ask for the same tender at once', async () => {
    const { services } = await buyer()
    const [a, b] = await Promise.all([services.tenderForWant(want), services.tenderForWant(want)])
    expect(stand.posts).toBe(1)
    expect(a?.tender.noticeHash).toBe(b?.tender.noticeHash)
  })

  it('finds the notice again after a run stopped between posting it and keeping it', async () => {
    let crash = true
    const { services, store } = await buyer((s) => ({
      ...s,
      write: async (item, text) => {
        // The run stops as it keeps what it posted, after the notice was posted.
        if (item === 'want-tender' && crash && text.includes('noticeHash')) {
          crash = false
          throw new Error('stopped')
        }
        return s.write(item, text)
      },
    }))
    // An identical tender this folder posted earlier, for an earlier want, which a resumed
    // posting never takes for its own.
    const earlier = {
      role: 'poster',
      noticeHash: `0x${'ee'.repeat(32)}`,
      notice: {
        kind: 'tender',
        spec: null,
        notice: {
          message: {
            buyer: BUYER,
            item: 'Test GPU tender hour',
            quantity: want.quantity,
            deliverBy: want.deliverBy,
            suppliers: [ONE, TWO].sort(),
            ceiling: want.maxTotal,
            postedAt: now() - 600n,
            closesAt: now() - 300n,
          },
        },
      },
    }
    stand.notices.push(earlier)
    await expect(services.tenderForWant(want)).rejects.toThrow('stopped')
    // What it kept before posting says a tender was being posted for this want.
    expect(await loadWantTenderRecord(store)).toMatchObject({ item: 'Test GPU tender hour' })
    expect(await loadWantTender(store)).toBeNull()
    // Another want is refused while it's unresolved.
    await expect(services.tenderForWant({ ...want, quantity: 3 })).rejects.toThrow(
      'was being posted',
    )
    const resumed = await services.tenderForWant(want)
    const hash = (stand.notices[1] as KeptAuction).noticeHash
    expect(hash).not.toBe(earlier.noticeHash)
    expect(stand.posts).toBe(1)
    expect(stand.again).toEqual([hash])
    expect(resumed).toMatchObject({ carried: true, tender: { noticeHash: hash } })
    expect((await loadWantTender(store))?.noticeHash).toBe(hash)
  })

  it('posts afresh when the only matching notice was posted before this posting started', async () => {
    const { services, store } = await buyer()
    stand.notices.push({
      role: 'poster',
      noticeHash: `0x${'ee'.repeat(32)}`,
      notice: {
        kind: 'tender',
        spec: null,
        notice: {
          message: {
            buyer: BUYER,
            item: 'Test GPU tender hour',
            quantity: want.quantity,
            deliverBy: want.deliverBy,
            suppliers: [ONE, TWO].sort(),
            ceiling: want.maxTotal,
            postedAt: now() - 600n,
            closesAt: now() - 300n,
          },
        },
      },
    })
    // A posting this folder started, which stopped before anything was signed.
    await saveWantTender(store, {
      want,
      item: 'Test GPU tender hour',
      invited: [
        { businessId: ONE, name: 'Example One (test business)', testBusiness: true },
        { businessId: TWO, name: 'Example Two (test business)', testBusiness: true },
      ],
      startedAt: now(),
    })
    const started = await services.tenderForWant(want)
    expect(stand.again).toEqual([])
    expect(stand.posts).toBe(1)
    expect(started?.carried).toBe(false)
    expect(started?.tender.noticeHash).not.toBe(`0x${'ee'.repeat(32)}`)
  })
})
