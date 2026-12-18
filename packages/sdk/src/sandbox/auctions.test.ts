import {
  type AuctionAward,
  awardDigest,
  bidDigest,
  clearingVersion,
  MESSAGE_VERSIONS,
  makeAward,
  noticeDomain,
  offerVersionId,
  type Parsed,
  parseAuctionRead,
  parseBidSubmission,
  parseSignedNotice,
  postedOf,
  type ReceivedBid,
  type SellerMandate,
  type ServiceOfferVersion,
  type Signed,
  type SignedNotice,
  signedNoticeDigest,
  type ThreadOrder,
  type Timestamp,
  timestampTypedData,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, hashTypedData } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import type { BidPreflight } from './agent.js'
import { forgetAuction, keptAuction } from './auction-kept.js'
import { AuctionCopyRefusal, yourBid } from './auction-reading.js'
import {
  AUCTIONS_UNSERVED,
  type AuctionDeps,
  AuctionRefusal,
  type AuctionSide,
  auctionCalls,
  awardReadBefore,
  BidderCooldown,
  readAfterClose,
} from './auctions.js'
import { awardedClearing } from './awarded-sale.js'
import { SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import { memoryStore, type SandboxStore, write } from './store.js'

const HOUR = 3600n
const NOW = 1_800_000_000n
const CHAIN = 42431
const settlement = {
  arbiter: '0x7b7b7e93b9de1b9cba5123f0570b56eb66c53173' as const,
  day90SupplierShareBps: 5_000,
}
const OFF: SellerStanding = { state: 'off', notice: 'off' }
const MISSING: SellerStanding = { state: 'missing', notice: 'missing' }

const lockOf = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address

/** A fixed-price service offer from a supplier, as a tender's bid names one. */
const offerOf = (supplier: string, unitPrice: bigint): ServiceOfferVersion => ({
  supplier,
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice,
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
})

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(toWire(value)))

type Refuse = { status: number; reason: string; definite?: boolean; cooldown?: bigint }

const refusalOf = (r: Refuse) =>
  new AvowApiError(r.reason, {
    status: r.status,
    reason: null,
    requestId: `0x${'00'.repeat(32)}`,
    definite: r.definite ?? true,
    cooldownEndsAt: r.cooldown ?? null,
  })

interface HeldBid {
  business: string
  submission: ReturnType<typeof parseBidSubmission> & { ok: true }
  bidHash: Hex
  receipt: Signed<Timestamp>
}

/**
 * Avow's auction routes, held here as Avow holds them: it records each notice and bid, receipts
 * each bid with its own key, shows nobody another bid before the close, and at the first read after
 * the close awards the best-ranked bid not passed over. `tamper` changes an answer on its way, and
 * `refuse` answers the next request to a path with a refusal.
 */
function fakeAvow() {
  const avowKey = privateKeyToAccount(generatePrivateKey())
  const notices = new Map<string, { signed: SignedNotice; business: string }>()
  const bids = new Map<string, HeldBid[]>()
  const awards = new Map<string, Signed<AuctionAward>>()
  const state = {
    clock: NOW,
    servesOutcome: true,
    passOver: new Set<Hex>(),
    tamper: null as ((json: Record<string, unknown>) => unknown) | null,
    refuse: null as { path: string; refusal: Refuse } | null,
    bidsSent: 0,
    awardKey: null as ReturnType<typeof privateKeyToAccount> | null,
    /** The state a closed notice with an award reads in, which a test moves on. */
    awardedState: 'awarded' as 'awarded' | 'went_ahead' | 'lapsed',
    declines: [] as { business: string; awardHash: string }[],
  }

  async function signed<T>(type: Signed<T>['type'], d: Signed<T>, hash: Hex) {
    return { ...d, signature: await (state.awardKey ?? avowKey).sign({ hash }), type }
  }

  async function award(hash: string): Promise<Signed<AuctionAward> | null> {
    const held = notices.get(hash)
    if (!held) return null
    const posted = postedOf(held.signed)
    if (state.clock < posted.notice.closesAt) return null
    const made = awards.get(hash)
    if (made) return made
    const received = (bids.get(hash) ?? []).map(toReceived)
    if (received.length === 0) return null
    const domain = noticeDomain(held.signed)
    const a = makeAward(posted, domain, received, state.passOver, 0, posted.notice.closesAt)
    if (!a.ok) return null
    const envelope = {
      type: 'AuctionAward' as const,
      schemaVersion: MESSAGE_VERSIONS.AuctionAward,
      chainId: domain.chainId,
      lock: domain.verifyingContract,
      message: a.value,
      signature: '0x' as Hex,
    }
    const done = await signed('AuctionAward', envelope, awardDigest(a.value, domain))
    awards.set(hash, done)
    return done
  }

  const toReceived = (b: HeldBid): ReceivedBid => ({
    bid: b.submission.value.bid,
    offer: b.submission.value.offer,
    receivedAt: b.receipt.message.receivedAt,
  })

  async function handle(business: string, path: string, body: unknown): Promise<unknown> {
    if (path === '/v1/sandbox/auctions/invites') {
      const tenders = [...notices.entries()].flatMap(([noticeHash, held]) => {
        if (held.signed.kind !== 'tender') return []
        const n = held.signed.notice.message
        const open = state.clock >= n.postedAt && state.clock < n.closesAt
        if (!open || !n.suppliers.includes(business)) return []
        const { item, quantity, deliverBy, closesAt } = n
        return [{ noticeHash, item, quantity, deliverBy, closesAt }]
      })
      return { tenders }
    }
    if (path === '/v1/sandbox/auctions/declines') {
      const { awardHash } = body as { awardHash: string }
      state.declines.push({ business, awardHash })
      return { awardHash, end: 'declined' }
    }
    if (path === '/v1/sandbox/auctions/notices') {
      const read = parseSignedNotice(wire(body), { chainId: CHAIN })
      if (!read.ok) throw refusalOf({ status: 400, reason: read.reason })
      const noticeHash = signedNoticeDigest(read.value)
      notices.set(noticeHash, { signed: read.value, business })
      return { noticeHash, notice: read.value }
    }
    if (path === '/v1/sandbox/auctions/bids') {
      const read = parseBidSubmission(wire(body), { chainId: CHAIN })
      if (!read.ok) throw refusalOf({ status: 400, reason: read.reason })
      const hash = read.value.bid.message.noticeHash
      const held = notices.get(hash)
      if (!held) throw refusalOf({ status: 404, reason: 'auction.unknown' })
      const domain = noticeDomain(held.signed)
      const bidHash = bidDigest(read.value.bid.message, domain)
      const list = bids.get(hash) ?? []
      const mine = list.find((b) => b.business === business)
      if (mine) return { bidHash: mine.bidHash, receipt: mine.receipt }
      const timestamp: Timestamp = { requestHash: bidHash, receivedAt: state.clock }
      const receipt = await signed<Timestamp>(
        'Timestamp',
        {
          type: 'Timestamp',
          schemaVersion: MESSAGE_VERSIONS.Timestamp,
          chainId: domain.chainId,
          lock: domain.verifyingContract,
          message: timestamp,
          signature: '0x',
        },
        hashTypedData(timestampTypedData(timestamp, domain)),
      )
      list.push({ business, submission: read, bidHash, receipt })
      bids.set(hash, list)
      state.bidsSent++
      return { bidHash, receipt }
    }
    const hash = path.split('/').at(-1) as string
    const held = notices.get(hash)
    if (!held) throw refusalOf({ status: 404, reason: 'auction.unknown' })
    const n = postedOf(held.signed).notice
    const bidding =
      state.clock < n.postedAt ? 'not_open' : state.clock < n.closesAt ? 'open' : 'closed'
    const list = bids.get(hash) ?? []
    const own = list.find((b) => b.business === business)
    const poster = held.business === business
    const made = await award(hash)
    const winning = made ? list.find((b) => b.bidHash === made.message.bidHash) : undefined
    const outcome =
      bidding !== 'closed' || !(poster || own)
        ? null
        : {
            state: made ? state.awardedState : 'unawarded',
            awards: made ? [made] : [],
            receipts: list.map((b) => ({
              bidHash: b.bidHash,
              receivedAt: b.receipt.message.receivedAt,
            })),
            winning: winning ? toReceived(winning) : null,
            bids: poster ? list.map(toReceived) : null,
          }
    return {
      noticeHash: hash,
      notice: held.signed,
      bidding,
      ownBid: own ? { bidHash: own.bidHash, receipt: own.receipt } : null,
      ...(state.servesOutcome ? { outcome } : {}),
    }
  }

  return {
    state,
    notices,
    bids,
    async request<T>(
      business: string,
      path: string,
      body: unknown,
      read: (json: unknown) => Parsed<T>,
    ): Promise<T> {
      if (state.refuse && path.startsWith(state.refuse.path)) {
        const { refusal } = state.refuse
        state.refuse = null
        throw refusalOf(refusal)
      }
      let json = wire(await handle(business, path, body)) as Record<string, unknown>
      if (state.tamper) json = state.tamper(json) as Record<string, unknown>
      const answer = read(json)
      if (!answer.ok) throw refusalOf({ status: 200, reason: answer.reason })
      return answer.value
    },
  }
}

type Avow = ReturnType<typeof fakeAvow>

/** One agent's folder: its business, its keys, and the checks its side of the SDK makes. */
function folder(
  avow: Avow,
  businessId: string,
  n: number,
  o: {
    standing?: SellerStanding
    buyerCheck?: BidPreflight
    published?: ServiceOfferVersion[]
    profiles?: Record<string, Address>
  } = {},
) {
  const agent = privateKeyToAccount(generatePrivateKey())
  const signing = privateKeyToAccount(generatePrivateKey())
  const store: SandboxStore = memoryStore()
  const sent: { side: AuctionSide; path: string }[] = []
  const buyerChecks: unknown[] = []
  const ordered: Parameters<AuctionDeps['orderUnderAward']>[0][] = []
  /** Every digest either of the folder's keys signed, so a check can be shown to sign none. */
  const signed: Hex[] = []
  const checkedOrders: Parameters<AuctionDeps['checkUnderAward']>[0][] = []
  const deps: AuctionDeps = {
    businessId,
    store,
    chainId: CHAIN,
    domain: { chainId: CHAIN, verifyingContract: lockOf(n) },
    settlement,
    agentKey: {
      accessKeyAddress: agent.address,
      sign: ({ hash }: { hash: Hex }) => {
        signed.push(hash)
        return agent.sign({ hash })
      },
    } as never,
    signing: () => ({
      address: signing.address,
      sign: ({ hash }) => {
        signed.push(hash)
        return signing.sign({ hash })
      },
    }),
    request: (side, path, body, read) => {
      sent.push({ side, path })
      return avow.request(businessId, path, body, read)
    },
    published: async () => o.published ?? [],
    sellerStanding: async () => o.standing ?? OFF,
    checkBuyerBid: async (base) => {
      buyerChecks.push(base)
      return o.buyerCheck ?? { passes: true }
    },
    supplierProfile: async (id) => {
      const key = o.profiles?.[id]
      return key
        ? { businessId: id, account: lockOf(99), payee: lockOf(98), signingKey: key }
        : null
    },
    // The services' side of an order under an award, which `thread-buying.test.ts` checks.
    orderUnderAward: async (order) => {
      ordered.push(order)
      return {
        orderId: 'f'.repeat(32),
        outcome: null,
        order: { orderId: 'f'.repeat(32), status: 'open' } as never,
        authorized: {} as never,
        agentKey: agent.address,
      }
    },
    // The services' check of an order under an award, which `thread-buying.test.ts` checks.
    checkUnderAward: async (order) => {
      checkedOrders.push(order)
      return {
        proposal: { quantity: order.award.quantity, unitPrice: order.award.unitPrice } as never,
      }
    },
    now: () => avow.state.clock,
  }
  return {
    deps,
    calls: auctionCalls(deps),
    agent,
    signing,
    store,
    sent,
    buyerChecks,
    ordered,
    signed,
    checkedOrders,
  }
}

/** A seller's mandate in force for a business's signing key, with one service line at `minUnitPrice`. */
function sellerMandateOf(businessId: string, key: Address, minUnitPrice: bigint): SellerStanding {
  const message: SellerMandate = {
    mandateId: `0x${'11'.repeat(32)}`,
    businessId,
    account: lockOf(77),
    signingKey: key.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: 'service',
        item: null,
        minUnitPrice,
        maxUnitsPerOrder: 10,
        maxUnitsPerDay: 20,
      },
    ],
    maxOrderValue: 1_000_000_000n,
    maxOutstanding: 2_000_000_000n,
    maxDeliveryHorizon: 7n * 24n * HOUR,
    minLateCancellationBps: 2_000,
    minNoShowBps: 5_000,
    maxFreeCancelWindow: 24n * HOUR,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: [],
    approvalRule: { kind: 'never' },
    expiry: NOW + 30n * 24n * HOUR,
    nonce: 1n,
    replaces: null,
  }
  const chain = {
    current: { signed: { message } as Signed<SellerMandate>, hash: `0x${'22'.repeat(32)}` },
    earlier: [],
  }
  return { state: 'in_force', chain, notice: 'in force' } as never
}

/** A buyer's tender of 4 transcripts, inviting two suppliers, each bidding an offer it publishes. */
async function tenderWithBids(avow: Avow) {
  const offerA = offerOf('sup-a', 48_000_000n)
  const offerB = offerOf('sup-b', 45_000_000n)
  const buyer = folder(avow, 'buyer', 1)
  const a = folder(avow, 'sup-a', 2, { published: [offerA] })
  const b = folder(avow, 'sup-b', 3, { published: [offerB] })
  const posted = await buyer.calls.postTender({
    item: 'Transcript',
    quantity: 4,
    deliverBy: NOW + 3n * 24n * HOUR,
    suppliers: ['sup-b', 'sup-a'],
    ceiling: 400_000_000n,
  })
  avow.state.clock = NOW + 60n
  await a.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offerA) })
  avow.state.clock = NOW + 120n
  await b.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offerB) })
  return { buyer, a, b, posted, offerA, offerB }
}

const closeOf = (posted: { notice: SignedNotice }) => postedOf(posted.notice).notice.closesAt

describe('posting a tender', () => {
  it('signs the tender with the agent key, keeps it, and lists it with no bid', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const posted = await buyer.calls.postTender({
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-b', 'sup-a', 'sup-a'],
    })
    expect(posted.role).toBe('poster')
    expect(buyer.sent).toEqual([{ side: 'agent', path: '/v1/sandbox/auctions/notices' }])
    const notice = posted.notice.notice.message as unknown as {
      suppliers: string[]
      agentKey: Address
    }
    expect(notice.suppliers).toEqual(['sup-a', 'sup-b'])
    expect(notice.agentKey).toBe(buyer.agent.address.toLowerCase())
    expect(avow.notices.has(posted.noticeHash)).toBe(true)
    expect(await buyer.calls.auctions()).toEqual([posted])
  })

  it('refuses a tender Avow would refuse before anything is signed or sent', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const draft = { item: 'Transcript', quantity: 4, deliverBy: NOW + 3n * 24n * HOUR }
    await expect(buyer.calls.postTender({ ...draft, suppliers: ['buyer'] })).rejects.toMatchObject({
      name: 'AuctionRefusal',
      reason: 'auction.own_notice',
    })
    await expect(
      buyer.calls.postTender({ ...draft, suppliers: ['sup-a'], openFor: 60n }),
    ).rejects.toMatchObject({ reason: 'auction.window_out_of_range' })
    expect(buyer.sent).toEqual([])
    expect(await buyer.calls.auctions()).toEqual([])
  })

  it('forgets a notice Avow refused outright, and keeps one whose answer never came', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const draft = {
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-a'],
    }
    avow.state.refuse = {
      path: '/v1/sandbox/auctions/notices',
      refusal: { status: 409, reason: 'auction.notice_taken' },
    }
    await expect(buyer.calls.postTender(draft)).rejects.toBeInstanceOf(AvowApiError)
    expect(await buyer.calls.auctions()).toEqual([])
    avow.state.refuse = {
      path: '/v1/sandbox/auctions/notices',
      refusal: { status: 0, reason: 'lost', definite: false },
    }
    await expect(buyer.calls.postTender(draft)).rejects.toBeInstanceOf(AvowApiError)
    expect(await buyer.calls.auctions()).toHaveLength(1)
  })

  it('says plainly when the sandbox carries no auctions', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    avow.state.refuse = {
      path: '/v1/sandbox/auctions/notices',
      refusal: { status: 404, reason: 'request.invalid' },
    }
    const absent = new AvowApiError('There is no such route', {
      status: 404,
      reason: 'request.invalid',
      requestId: `0x${'00'.repeat(32)}`,
      definite: true,
    })
    buyer.deps.request = async () => {
      throw absent
    }
    const calls = auctionCalls(buyer.deps)
    await expect(
      calls.postTender({
        item: 'Transcript',
        quantity: 4,
        deliverBy: NOW + 3n * 24n * HOUR,
        suppliers: ['sup-a'],
      }),
    ).rejects.toThrow(AUCTIONS_UNSERVED)
  })
})

describe('the tenders that invite a business', () => {
  it('reads them with the enrolled key, and bids on one by the digest it lists', async () => {
    const avow = fakeAvow()
    const offerA = offerOf('sup-a', 48_000_000n)
    const buyer = folder(avow, 'buyer', 1)
    const a = folder(avow, 'sup-a', 2, { published: [offerA] })
    const other = folder(avow, 'sup-c', 4)
    const posted = await buyer.calls.postTender({
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-a', 'sup-b'],
    })
    const invites = await a.calls.invitedTenders()
    expect(invites).toEqual([
      {
        noticeHash: posted.noticeHash,
        item: 'Transcript',
        quantity: 4,
        deliverBy: NOW + 3n * 24n * HOUR,
        closesAt: closeOf(posted),
      },
    ])
    expect(a.sent.at(-1)).toEqual({ side: 'agent', path: '/v1/sandbox/auctions/invites' })
    expect(await other.calls.invitedTenders()).toEqual([])
    const placed = await a.calls.bid({
      noticeHash: invites[0]?.noticeHash as Hex,
      offer: offerVersionId(offerA),
    })
    expect(placed.bid.receipt).not.toBeNull()
  })

  it("refuses a list that isn't one, and says plainly when the sandbox carries no auctions", async () => {
    const avow = fakeAvow()
    const a = folder(avow, 'sup-a', 2)
    avow.state.tamper = () => ({ tenders: [{ noticeHash: '0x12' }] })
    await expect(a.calls.invitedTenders()).rejects.toBeInstanceOf(AvowApiError)
    avow.state.tamper = null
    a.deps.request = async () => {
      throw new AvowApiError('There is no such route', {
        status: 404,
        reason: 'request.invalid',
        requestId: `0x${'00'.repeat(32)}`,
        definite: true,
      })
    }
    await expect(auctionCalls(a.deps).invitedTenders()).rejects.toThrow(AUCTIONS_UNSERVED)
  })
})

describe('bidding on a tender', () => {
  it("signs each supplier's bid with its signing key and keeps Avow's receipt", async () => {
    const avow = fakeAvow()
    const { a, posted, offerA } = await tenderWithBids(avow)
    const [kept] = await a.calls.auctions()
    expect(kept).toMatchObject({ role: 'bidder', noticeHash: posted.noticeHash })
    if (kept?.role !== 'bidder') throw new Error('a bid')
    expect(kept.bid.submission.bid.message.signer).toBe(a.signing.address.toLowerCase())
    expect(kept.bid.submission.offer).toEqual(offerA)
    expect(kept.bid.receipt?.message.receivedAt).toBe(NOW + 60n)
    expect(a.sent.map((s) => s.side)).toEqual(['supplier', 'supplier'])
  })

  it('refuses a version the folder publishes no copy of, or one over the ceiling, unsigned', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const pricey = offerOf('sup-a', 200_000_000n)
    const a = folder(avow, 'sup-a', 2, { published: [pricey] })
    const posted = await buyer.calls.postTender({
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-a'],
      ceiling: 400_000_000n,
    })
    await expect(
      a.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offerOf('sup-a', 1n)) }),
    ).rejects.toThrow('publishes no service offer version')
    await expect(
      a.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(pricey) }),
    ).rejects.toMatchObject({ reason: 'auction.above_ceiling', by: 'notice' })
    expect(avow.state.bidsSent).toBe(0)
    expect(await a.calls.auctions()).toEqual([])
  })

  it("stops before signing where Avow holds seller's mandates and none for the key", async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const offer = offerOf('sup-a', 45_000_000n)
    const a = folder(avow, 'sup-a', 2, { published: [offer], standing: MISSING })
    const posted = await buyer.calls.postTender({
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-a'],
    })
    await expect(
      a.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offer) }),
    ).rejects.toBeInstanceOf(SellerMandateRefusal)
    expect(avow.state.bidsSent).toBe(0)
  })

  it("holds the bid to the seller's mandate in force with the spec's bid check", async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const offer = offerOf('sup-a', 45_000_000n)
    const signingKey = privateKeyToAccount(generatePrivateKey())
    const mandate = (minUnitPrice: bigint) =>
      sellerMandateOf('sup-a', signingKey.address, minUnitPrice)
    const posted = await buyer.calls.postTender({
      item: 'Transcript',
      quantity: 4,
      deliverBy: NOW + 3n * 24n * HOUR,
      suppliers: ['sup-a'],
    })
    const under = folder(avow, 'sup-a', 2, { published: [offer], standing: mandate(50_000_000n) })
    under.deps.signing = () => ({
      address: signingKey.address,
      sign: ({ hash }) => signingKey.sign({ hash }),
    })
    await expect(
      auctionCalls(under.deps).bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offer) }),
    ).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor', by: 'mandate' })
    expect(avow.state.bidsSent).toBe(0)
    under.deps.sellerStanding = async () => mandate(40_000_000n)
    const placed = await auctionCalls(under.deps).bid({
      noticeHash: posted.noticeHash,
      offer: offerVersionId(offer),
    })
    expect(placed.bid.receipt).not.toBeNull()
  })

  it('refuses a bid of the wrong kind, a bid on a closed notice and a second bid, unsigned', async () => {
    const avow = fakeAvow()
    const { a, posted, offerA } = await tenderWithBids(avow)
    const c = folder(avow, 'sup-a', 4, { published: [offerA] })
    // Another folder of the same business finds the business's bid there already.
    await expect(
      c.calls.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offerA) }),
    ).rejects.toMatchObject({ reason: 'auction.bid_duplicate' })
    await expect(
      c.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 1n }),
    ).rejects.toMatchObject({ reason: 'auction.bid_mismatch' })
    avow.state.clock = closeOf(posted)
    const late = folder(avow, 'sup-z', 5, { published: [offerOf('sup-z', 1_000_000n)] })
    await expect(
      late.calls.bid({
        noticeHash: posted.noticeHash,
        offer: offerVersionId(offerOf('sup-z', 1_000_000n)),
      }),
    ).rejects.toMatchObject({ reason: 'auction.closed' })
    expect(avow.state.bidsSent).toBe(2)
    // The folder's own bid, asked for again, is the one it holds.
    const again = await a.calls.bid({
      noticeHash: posted.noticeHash,
      offer: offerVersionId(offerA),
    })
    expect(again.bid.receipt).not.toBeNull()
    expect(avow.state.bidsSent).toBe(2)
  })
})

describe('bidding on an auction', () => {
  async function auction(avow: Avow, buyerCheck?: BidPreflight) {
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const profiles = { seller: seller.signing.address }
    const x = folder(avow, 'buyer-x', 2, { profiles, ...(buyerCheck ? { buyerCheck } : {}) })
    const y = folder(avow, 'buyer-y', 3, { profiles })
    return { base, seller, posted, x, y, profiles }
  }

  it("posts from the seller's signing key, and refuses a version the folder doesn't publish", async () => {
    const avow = fakeAvow()
    const { seller, posted } = await auction(avow)
    expect(seller.sent).toEqual([{ side: 'supplier', path: '/v1/sandbox/auctions/notices' }])
    expect(posted.notice.notice.message).toMatchObject({
      signingKey: seller.signing.address.toLowerCase(),
    })
    await expect(
      seller.calls.postAuction({ offer: `0x${'ab'.repeat(32)}`, units: 1, floor: 1n }),
    ).rejects.toThrow('publishes no service offer version')
  })

  it("stops posting before signing where Avow holds seller's mandates and none for the key", async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base], standing: MISSING })
    await expect(
      seller.calls.postAuction({ offer: offerVersionId(base), units: 3, floor: 30_000_000n }),
    ).rejects.toBeInstanceOf(SellerMandateRefusal)
    expect(seller.sent).toEqual([])
  })

  it("holds the version at the floor to the seller's mandate in force before signing", async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    seller.deps.sellerStanding = async () =>
      sellerMandateOf('seller', seller.signing.address, 35_000_000n)
    const calls = auctionCalls(seller.deps)
    const refused = await calls
      .postAuction({ offer: offerVersionId(base), units: 3, floor: 30_000_000n })
      .catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(SellerMandateRefusal)
    expect(refused).toMatchObject({ reason: 'seller_mandate.under_price_floor' })
    expect(seller.sent).toEqual([])
    expect(await calls.auctions()).toEqual([])
    const posted = await calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 35_000_000n,
    })
    expect(posted.role).toBe('poster')
  })

  it("checks the buyer's mandate on the bid's terms before signing with the agent key", async () => {
    const avow = fakeAvow()
    const { x, posted, base } = await auction(avow)
    const placed = await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
    expect(placed.bid.submission.bid.message.signer).toBe(x.agent.address.toLowerCase())
    expect(x.sent.map((s) => s.side)).toEqual(['agent', 'agent'])
    expect(x.buyerChecks).toHaveLength(1)
    expect(x.buyerChecks[0]).toMatchObject({
      bid: { bid: { message: { unitPrice: 35_000_000n } } },
    })
    expect(clearingVersion(base, 35_000_000n).unitPrice).toBe(35_000_000n)
  })

  it("refuses a bid the buyer's mandate refuses, and one below the floor, with nothing sent", async () => {
    const avow = fakeAvow()
    const refused: BidPreflight = {
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'sdk',
    }
    const { x, y, posted } = await auction(avow, refused)
    await expect(
      x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n }),
    ).rejects.toMatchObject({
      name: 'AuctionRefusal',
      reason: 'mandate.over_open_reserves_cap',
      by: 'mandate',
    })
    await expect(
      y.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 1_000_000n }),
    ).rejects.toMatchObject({ reason: 'auction.below_floor' })
    expect(avow.state.bidsSent).toBe(0)
    expect(await x.calls.auctions()).toEqual([])
  })

  it('refuses an auction not signed by the signing key Avow registered for its seller', async () => {
    const avow = fakeAvow()
    const { posted } = await auction(avow)
    const stranger = folder(avow, 'buyer-z', 4, { profiles: { seller: lockOf(5) } })
    await expect(
      stranger.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n }),
    ).rejects.toMatchObject({ reason: 'supplier.unknown', by: 'notice' })
  })

  it('throws a cooldown with when the key takes bids again, and forgets the bid', async () => {
    const avow = fakeAvow()
    const { x, posted } = await auction(avow)
    avow.state.refuse = {
      path: '/v1/sandbox/auctions/bids',
      refusal: { status: 429, reason: 'auction.bidder_cooldown', cooldown: NOW + 86_400n },
    }
    const thrown = await x.calls
      .bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
      .catch((e: unknown) => e)
    expect(thrown).toBeInstanceOf(BidderCooldown)
    expect((thrown as BidderCooldown).retryAt).toBe(NOW + 86_400n)
    expect((thrown as Error).message).not.toMatch(/fault|failed to|misconduct/i)
    expect(await x.calls.auctions()).toEqual([])
  })

  it('sends a bid whose answer never came again unchanged', async () => {
    const avow = fakeAvow()
    const { x, posted } = await auction(avow)
    avow.state.refuse = {
      path: '/v1/sandbox/auctions/bids',
      refusal: { status: 0, reason: 'lost', definite: false },
    }
    await expect(
      x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n }),
    ).rejects.toBeInstanceOf(AvowApiError)
    const [kept] = await x.calls.auctions()
    if (kept?.role !== 'bidder') throw new Error('a kept bid')
    expect(kept.bid.receipt).toBeNull()
    const again = await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 99_000_000n })
    expect(again.bid.bidHash).toBe(kept.bid.bidHash)
    expect(again.bid.receipt).not.toBeNull()
    expect(x.buyerChecks).toHaveLength(1)
  })
})

describe('the bids a folder keeps', () => {
  it('sends one bid when two calls bid on the same notice at once', async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const x = folder(avow, 'buyer-x', 2, { profiles: { seller: seller.signing.address } })
    const [one, two] = await Promise.all([
      x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n }),
      x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 36_000_000n }),
    ])
    expect(one.bid.bidHash).toBe(two.bid.bidHash)
    expect(avow.state.bidsSent).toBe(1)
    const kept = await x.calls.auctions()
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ bid: { bidHash: one.bid.bidHash } })
    expect(kept[0]?.role === 'bidder' && kept[0].bid.receipt).not.toBeNull()
  })

  it('forgets only the bid Avow refused, never another kept under the same notice', async () => {
    const avow = fakeAvow()
    const { a, posted } = await tenderWithBids(avow)
    const [held] = await a.calls.auctions()
    if (held?.role !== 'bidder') throw new Error('a kept bid')
    const other = { ...held, bid: { ...held.bid, bidHash: `0x${'ee'.repeat(32)}` as Hex } }
    await forgetAuction(a.store, CHAIN, other)
    expect(await keptAuction(a.store, CHAIN, posted.noticeHash)).toMatchObject({
      bid: { bidHash: held.bid.bidHash },
    })
    await forgetAuction(a.store, CHAIN, held)
    expect(await keptAuction(a.store, CHAIN, posted.noticeHash)).toBeNull()
  })

  it("refuses a kept bid whose digest isn't its own message's", async () => {
    const avow = fakeAvow()
    const { a } = await tenderWithBids(avow)
    const text = (await a.store.read('auctions')) as string
    const json = JSON.parse(text) as { auctions: { bid: { bidHash: string } }[] }
    const first = json.auctions[0]
    if (!first) throw new Error('a kept bid')
    first.bid.bidHash = `0x${'ee'.repeat(32)}`
    await a.store.write('auctions', JSON.stringify(json))
    await expect(a.calls.auctions()).rejects.toThrow("auctions file isn't readable")
  })
})

describe('reading an outcome', () => {
  it('shows nothing but where bidding stands before the close', async () => {
    const avow = fakeAvow()
    const { a, buyer, posted } = await tenderWithBids(avow)
    expect(await a.calls.outcome(posted.noticeHash)).toEqual({ state: 'bidding', bidding: 'open' })
    expect(await buyer.calls.outcome(posted.noticeHash)).toEqual({
      state: 'bidding',
      bidding: 'open',
    })
  })

  it('says a deployment serves no outcome yet, once the notice has closed', async () => {
    const avow = fakeAvow()
    const { a, posted } = await tenderWithBids(avow)
    avow.state.servesOutcome = false
    avow.state.clock = closeOf(posted)
    expect(await a.calls.outcome(posted.noticeHash)).toEqual({ state: 'unserved' })
  })

  it("replays the award for the poster and hands the order to the tender's buyer", async () => {
    const avow = fakeAvow()
    const { buyer, posted, offerB } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    const seen = await buyer.calls.outcome(posted.noticeHash)
    if (!('role' in seen)) throw new Error('an outcome')
    expect(seen).toMatchObject({ state: 'awarded', role: 'poster', you: null })
    expect(seen.award?.message.supplier).toBe('sup-b')
    expect(seen.winner).toEqual({ version: offerB, total: 180_000_000n })
    expect(seen.forYou).toMatchObject({ version: offerB, quantity: 4, total: 180_000_000n })
    expect(seen.forYou?.expiresAt).toBe(seen.award?.message.expiresAt)
  })

  it('tells the winning supplier it won and the other it was outbid, at the winning price only', async () => {
    const avow = fakeAvow()
    const { a, b, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    const won = await b.calls.outcome(posted.noticeHash)
    expect(won).toMatchObject({
      state: 'awarded',
      role: 'bidder',
      you: { won: true },
      forYou: null,
    })
    const lost = await a.calls.outcome(posted.noticeHash)
    expect(lost).toMatchObject({
      you: { won: false, reason: 'auction.outbid', unitPrice: 45_000_000n, total: 180_000_000n },
      forYou: null,
    })
  })

  it('says a bid won an earlier award that ended, once the next award went to another bid', () => {
    const own = `0x${'aa'.repeat(32)}` as Hex
    const other = `0x${'bb'.repeat(32)}` as Hex
    const award = (round: number, bidHash: Hex) =>
      ({ message: { round, bidHash } }) as never as Signed<AuctionAward>
    const outbid = { won: false, reason: 'auction.outbid', unitPrice: 1n, total: 3n } as const
    expect(yourBid(outbid, [award(0, own), award(1, other)], own)).toEqual({
      won: 'ended',
      round: 0,
    })
    expect(yourBid(outbid, [award(0, other)], own)).toEqual(outbid)
    expect(yourBid({ won: true }, [award(0, own)], own)).toEqual({ won: true })
  })

  it('hands an auction award to the winning bidder, at the clearing version', async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const profiles = { seller: seller.signing.address }
    const x = folder(avow, 'buyer-x', 2, { profiles })
    const y = folder(avow, 'buyer-y', 3, { profiles })
    await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
    await y.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 33_000_000n })
    avow.state.clock = closeOf(posted)
    const won = await x.calls.outcome(posted.noticeHash)
    expect(won).toMatchObject({
      you: { won: true },
      forYou: { version: clearingVersion(base, 35_000_000n), quantity: 3, total: 105_000_000n },
    })
    expect(await y.calls.outcome(posted.noticeHash)).toMatchObject({
      you: { won: false },
      forYou: null,
    })
    // The seller sees the award replayed and orders nothing.
    expect(await seller.calls.outcome(posted.noticeHash)).toMatchObject({
      state: 'awarded',
      role: 'poster',
      forYou: null,
    })
  })

  it("refuses an answer that leaves the agent's own bid out", async () => {
    const avow = fakeAvow()
    const { a, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    avow.state.tamper = (json) => ({ ...json, ownBid: null })
    await expect(a.calls.outcome(posted.noticeHash)).rejects.toMatchObject({
      name: 'AuctionCopyRefusal',
      reason: 'auction.bid_omitted',
    })
    avow.state.tamper = (json) => {
      const outcome = json.outcome as { receipts: { bidHash: string }[] }
      const kept = outcome.receipts.filter((r) => r.bidHash !== outcome.receipts[0]?.bidHash)
      return { ...json, outcome: { ...outcome, receipts: kept } }
    }
    await expect(a.calls.outcome(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.bid_omitted',
    })
  })

  it("refuses an award signed by another key than the one that receipted the agent's bid", async () => {
    const avow = fakeAvow()
    const { a, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    avow.state.awardKey = privateKeyToAccount(generatePrivateKey())
    await expect(a.calls.outcome(posted.noticeHash)).rejects.toMatchObject({
      reason: 'message.signature_invalid',
    })
  })

  it('refuses an award that passes over a better bid without saying so', async () => {
    const avow = fakeAvow()
    const { a, buyer, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    // Award to sup-a while sup-b's lower bid is left off the passed-over list.
    const bHash = avow.bids.get(posted.noticeHash)?.[1]?.bidHash as Hex
    avow.state.passOver = new Set([bHash])
    await buyer.calls.outcome(posted.noticeHash)
    avow.state.tamper = (json) => {
      const outcome = json.outcome as { awards: { message: { passedOver: string[] } }[] }
      const awards = outcome.awards.map((w) => ({
        ...w,
        message: { ...w.message, passedOver: [] },
      }))
      return { ...json, outcome: { ...outcome, awards } }
    }
    await expect(buyer.calls.outcome(posted.noticeHash)).rejects.toBeInstanceOf(AuctionCopyRefusal)
    await expect(a.calls.outcome(posted.noticeHash)).rejects.toBeInstanceOf(AuctionCopyRefusal)
  })

  it('reads no outcome of a notice the folder never posted or bid on', async () => {
    const avow = fakeAvow()
    const outsider = folder(avow, 'outsider', 9)
    await expect(outsider.calls.outcome(`0x${'cd'.repeat(32)}`)).rejects.toThrow(
      'posted no notice and placed no bid',
    )
    expect(outsider.sent).toEqual([])
  })
})

describe('an AuctionRefusal', () => {
  it('says nothing was signed or sent', () => {
    expect(new AuctionRefusal('auction.closed', 'notice', 'Closed').message).toBe(
      'Closed (auction.closed). Nothing was signed or sent.',
    )
  })
})

describe('ordering under an award', () => {
  it("orders under the tender's award once it replays, at the award's terms and the winning version", async () => {
    const avow = fakeAvow()
    const { buyer, posted, offerB } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    const done = await buyer.calls.orderAward(posted.noticeHash)
    const [order] = buyer.ordered
    const domain = noticeDomain(posted.notice)
    expect(order?.offer).toEqual(offerB)
    expect(order?.award).toEqual(done.award.message)
    expect(order?.awardHash).toBe(awardDigest(done.award.message, domain).toLowerCase())
    expect(done).toMatchObject({ noticeHash: posted.noticeHash, version: offerB })
    expect(done.award.message).toMatchObject({ supplier: 'sup-b', quantity: 4 })
  })

  it('orders under an auction award as its winning bidder, on the clearing version', async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const profiles = { seller: seller.signing.address }
    const x = folder(avow, 'buyer-x', 2, { profiles })
    const y = folder(avow, 'buyer-y', 3, { profiles })
    await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
    await y.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 33_000_000n })
    avow.state.clock = closeOf(posted)
    await x.calls.orderAward(posted.noticeHash)
    expect(x.ordered.map((o) => o.offer)).toEqual([clearingVersion(base, 35_000_000n)])
    // The award lets no other key order, the seller's and the outbid buyer's among them.
    for (const other of [y, seller]) {
      await expect(other.calls.orderAward(posted.noticeHash)).rejects.toMatchObject({
        name: 'AuctionRefusal',
        reason: 'auction.award_mismatch',
      })
      expect(other.ordered).toEqual([])
    }
  })

  it('orders nothing before an award, or under one that no longer stands', async () => {
    const avow = fakeAvow()
    const { buyer, posted } = await tenderWithBids(avow)
    await expect(buyer.calls.orderAward(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.award_mismatch',
    })
    avow.state.clock = closeOf(posted)
    avow.state.awardedState = 'lapsed'
    await expect(buyer.calls.orderAward(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.award_lapsed',
    })
    expect(buyer.ordered).toEqual([])
    await expect(folder(avow, 'outsider', 9).calls.orderAward(posted.noticeHash)).rejects.toThrow(
      'holds no award there',
    )
  })

  it('carries on the order this folder already placed under the award, whatever it stands at now', async () => {
    const avow = fakeAvow()
    const { buyer, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    const seen = await buyer.calls.outcome(posted.noticeHash)
    if (!('award' in seen) || !seen.award) throw new Error('an award')
    const awardHash = awardDigest(seen.award.message, noticeDomain(posted.notice)).toLowerCase()
    await write(buyer.store, 'award-orders', { orders: [{ awardHash, orderId: 'e'.repeat(32) }] })
    avow.state.awardedState = 'went_ahead'
    await buyer.calls.orderAward(posted.noticeHash)
    expect(buyer.ordered.map((o) => o.awardHash)).toEqual([awardHash])
  })
})

describe('declining an award', () => {
  it('lets the winning bidder decline its own award, signed with the key that signed its bid', async () => {
    const avow = fakeAvow()
    const { b, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    const declined = await b.calls.declineAward(posted.noticeHash)
    expect(declined.award.message.supplier).toBe('sup-b')
    expect(avow.state.declines).toEqual([
      {
        business: 'sup-b',
        awardHash: awardDigest(declined.award.message, noticeDomain(posted.notice)).toLowerCase(),
      },
    ])
    expect(b.sent.at(-1)).toEqual({ side: 'supplier', path: '/v1/sandbox/auctions/declines' })
  })

  it('declines nothing for the poster, an outbid bidder, or a winner whose award no longer stands', async () => {
    const avow = fakeAvow()
    const { a, b, buyer, posted } = await tenderWithBids(avow)
    avow.state.clock = closeOf(posted)
    await expect(buyer.calls.declineAward(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.own_notice',
    })
    await expect(a.calls.declineAward(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.award_mismatch',
    })
    avow.state.awardedState = 'went_ahead'
    await expect(b.calls.declineAward(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.award_lapsed',
    })
    expect(avow.state.declines).toEqual([])
  })

  it('leaves an auction winner that already ordered to withdraw that order instead', async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const x = folder(avow, 'buyer-x', 2, { profiles: { seller: seller.signing.address } })
    await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
    avow.state.clock = closeOf(posted)
    const seen = await x.calls.outcome(posted.noticeHash)
    if (!('award' in seen) || !seen.award) throw new Error('an award')
    const awardHash = awardDigest(seen.award.message, noticeDomain(posted.notice)).toLowerCase()
    await write(x.store, 'award-orders', { orders: [{ awardHash, orderId: 'e'.repeat(32) }] })
    await expect(x.calls.declineAward(posted.noticeHash)).rejects.toThrow('withdraw that order')
    expect(avow.state.declines).toEqual([])
  })
})

describe("the seller's side of an order under its auction's award", () => {
  async function awardedAuction() {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const x = folder(avow, 'buyer-x', 2, { profiles: { seller: seller.signing.address } })
    await x.calls.bid({ noticeHash: posted.noticeHash, unitPrice: 35_000_000n })
    avow.state.clock = closeOf(posted)
    const deps = (acceptable: ServiceOfferVersion[] = [base]) => ({
      store: seller.store,
      chainId: CHAIN,
      agentKey: seller.agent.address,
      acceptable: async () => acceptable,
      readNotice: (noticeHash: Hex) =>
        avow.request('seller', `/v1/sandbox/auctions/notices/${noticeHash}`, {}, (json) =>
          parseAuctionRead(json, { chainId: CHAIN, noticeHash }),
        ),
    })
    const orderOn = (
      version: ServiceOfferVersion,
      buyer = 'buyer-x',
      quantity = 3,
      sellerMoved = false,
    ) =>
      ({
        thread: {
          base: version,
          moves: [
            { move: { quantity, side: 'buyer' } },
            ...(sellerMoved ? [{ move: { quantity, side: 'supplier' } }] : []),
          ],
        },
        buyer: { businessId: buyer },
      }) as never as ThreadOrder
    return { avow, base, deps, orderOn }
  }

  it('takes the clearing version the standing award names, for that buyer and quantity', async () => {
    const { avow, base, deps, orderOn } = await awardedAuction()
    const clearing = clearingVersion(base, 35_000_000n)
    expect(await awardedClearing(deps(), orderOn(clearing))).toEqual(clearing)
    avow.state.awardedState = 'went_ahead'
    expect(await awardedClearing(deps(), orderOn(clearing, 'buyer-x', 3, true))).toEqual(clearing)
  })

  it('takes no fresh thread on the clearing version once the award went ahead', async () => {
    const { avow, base, deps, orderOn } = await awardedAuction()
    const clearing = clearingVersion(base, 35_000_000n)
    avow.state.awardedState = 'went_ahead'
    expect(await awardedClearing(deps(), orderOn(clearing))).toBeNull()
  })

  it('takes no other buyer, quantity, price, lapsed award or offer the folder withdrew', async () => {
    const { avow, base, deps, orderOn } = await awardedAuction()
    const clearing = clearingVersion(base, 35_000_000n)
    expect(await awardedClearing(deps(), orderOn(clearing, 'buyer-y'))).toBeNull()
    expect(await awardedClearing(deps(), orderOn(clearing, 'buyer-x', 2))).toBeNull()
    expect(await awardedClearing(deps(), orderOn(clearingVersion(base, 36_000_000n)))).toBeNull()
    expect(await awardedClearing(deps([]), orderOn(clearing))).toBeNull()
    avow.state.awardedState = 'lapsed'
    expect(await awardedClearing(deps(), orderOn(clearing))).toBeNull()
  })
})

describe('checking without signing or sending', () => {
  const NOTICE_READ = /^\/v1\/sandbox\/auctions\/notices\/0x[0-9a-f]{64}$/

  it('checks a tender as posting does, and signs, keeps and sends nothing', async () => {
    const avow = fakeAvow()
    const buyer = folder(avow, 'buyer', 1)
    const draft = { item: 'Transcript', quantity: 4, deliverBy: NOW + 3n * 24n * HOUR }
    const notice = await buyer.calls.checkTender({ ...draft, suppliers: ['sup-b', 'sup-a'] })
    expect(notice).toMatchObject({ item: 'Transcript', quantity: 4, suppliers: ['sup-a', 'sup-b'] })
    await expect(buyer.calls.checkTender({ ...draft, suppliers: ['buyer'] })).rejects.toMatchObject(
      {
        name: 'AuctionRefusal',
        reason: 'auction.own_notice',
      },
    )
    expect(buyer.sent).toEqual([])
    expect(buyer.signed).toEqual([])
    expect(await buyer.calls.auctions()).toEqual([])
    expect(avow.notices.size).toBe(0)
  })

  it("checks an auction against the seller's mandate, and signs, keeps and sends nothing", async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    // The mandate holds a unit to $35 at least, so a floor of $30 is refused and $36 passes.
    seller.deps.sellerStanding = async () =>
      sellerMandateOf('seller', seller.signing.address, 35_000_000n)
    const calls = auctionCalls(seller.deps)
    const draft = { offer: offerVersionId(base), units: 3 }
    await expect(calls.checkAuction({ ...draft, floor: 30_000_000n })).rejects.toBeInstanceOf(
      SellerMandateRefusal,
    )
    const notice = await calls.checkAuction({ ...draft, floor: 36_000_000n })
    expect(notice).toMatchObject({ units: 3, floor: 36_000_000n, base: offerVersionId(base) })
    expect(seller.sent).toEqual([])
    expect(seller.signed).toEqual([])
    expect(await calls.auctions()).toEqual([])
    expect(avow.notices.size).toBe(0)
  })

  it('checks a bid as bidding does, reads the notice alone, and signs and keeps nothing', async () => {
    const avow = fakeAvow()
    const base = offerOf('seller', 40_000_000n)
    const seller = folder(avow, 'seller', 1, { published: [base] })
    const posted = await seller.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    const profiles = { seller: seller.signing.address }
    const x = folder(avow, 'buyer-x', 2, { profiles })
    const bid = { noticeHash: posted.noticeHash, unitPrice: 35_000_000n }
    const checked = await x.calls.checkBid(bid)
    expect(checked).toMatchObject({
      kept: false,
      bid: { unitPrice: 35_000_000n, bidder: 'buyer-x' },
    })
    expect(x.buyerChecks).toHaveLength(1)
    expect(x.sent.map((s) => s.path)).toEqual([expect.stringMatching(NOTICE_READ)])
    expect(x.signed).toEqual([])
    expect(await x.calls.auctions()).toEqual([])
    // The same refusals a bid meets, from the notice's rules and from the bidder's own mandate.
    await expect(x.calls.checkBid({ ...bid, unitPrice: 1n })).rejects.toMatchObject({
      name: 'AuctionRefusal',
      by: 'notice',
    })
    const refused = folder(avow, 'buyer-y', 3, {
      profiles,
      buyerCheck: { passes: false, code: 'mandate.supplier_not_allowed', layer: 'sdk' },
    })
    await expect(refused.calls.checkBid(bid)).rejects.toMatchObject({
      reason: 'mandate.supplier_not_allowed',
      by: 'mandate',
    })
    expect(refused.signed).toEqual([])
    // A refusal before the close says nothing of the read, and one after it says the read came
    // after the close, since Avow settles a closed notice on any reader's read.
    const early = await x.calls.checkBid({ ...bid, unitPrice: 1n }).catch((e: unknown) => e)
    expect(readAfterClose(early)).toBe(false)
    const closed = fakeAvow()
    const late = folder(closed, 'seller', 1, { published: [base] })
    const ended = await late.calls.postAuction({
      offer: offerVersionId(base),
      units: 3,
      floor: 30_000_000n,
    })
    closed.state.clock = closeOf(ended) + 1n
    const z = folder(closed, 'buyer-z', 4, { profiles: { seller: late.signing.address } })
    const tooLate = await z.calls
      .checkBid({ noticeHash: ended.noticeHash, unitPrice: 35_000_000n })
      .catch((e: unknown) => e)
    expect(tooLate).toMatchObject({ name: 'AuctionRefusal', by: 'notice' })
    expect(readAfterClose(tooLate)).toBe(true)
    expect(z.signed).toEqual([])
    expect(await z.calls.auctions()).toEqual([])
    // A bid the folder keeps is reported, and the check sends and signs nothing more.
    await x.calls.bid(bid)
    const after = { sent: x.sent.length, signed: x.signed.length }
    expect(await x.calls.checkBid(bid)).toMatchObject({ kept: true, received: true })
    expect({ sent: x.sent.length, signed: x.signed.length }).toEqual(after)
  })

  it('checks an order under an award with one read of the notice, and orders nothing', async () => {
    const avow = fakeAvow()
    const { buyer, a, posted } = await tenderWithBids(avow)
    await expect(buyer.calls.checkAwardOrder(posted.noticeHash)).rejects.toMatchObject({
      reason: 'auction.award_mismatch',
    })
    avow.state.clock = closeOf(posted)
    const before = { sent: buyer.sent.length, signed: buyer.signed.length }
    const checked = await buyer.calls.checkAwardOrder(posted.noticeHash)
    expect(checked).toMatchObject({ noticeHash: posted.noticeHash, proposal: { quantity: 4 } })
    // The check says what the signed award says: when it was made and that its window runs.
    expect(checked.read).toEqual({
      awardedAt: checked.award.message.awardedAt,
      expiresAt: checked.award.message.expiresAt,
      windowRunning: true,
    })
    expect(checked.read.expiresAt).toBeGreaterThan(checked.read.awardedAt)
    expect(buyer.checkedOrders).toHaveLength(1)
    expect(buyer.ordered).toEqual([])
    expect(buyer.sent.slice(before.sent).map((s) => s.path)).toEqual([
      expect.stringMatching(NOTICE_READ),
    ])
    expect(buyer.signed.length).toBe(before.signed)
    // A later read says the same of the same award, whoever's read made it.
    avow.state.clock += 5n
    const again = await buyer.calls.checkAwardOrder(posted.noticeHash)
    expect(again.read).toEqual(checked.read)
    // The award names the buyer's key, so a supplier's check orders nothing under it either, and
    // its refusal still carries what its own read showed of the award.
    const refused = await a.calls.checkAwardOrder(posted.noticeHash).catch((e: unknown) => e)
    expect(refused).toMatchObject({ reason: 'auction.award_mismatch' })
    expect(awardReadBefore(refused)).toEqual(checked.read)
    expect(a.checkedOrders).toEqual([])
    // A refusal that came before any read carries nothing.
    expect(awardReadBefore(new AuctionRefusal('auction.own_notice', 'notice', 'x'))).toBeNull()
  })
})
