import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  AUCTION_OPEN_BIDS_MAX,
  type AuctionBuyerInput,
  type AuctionCheckBase,
  type AuctionSellerInput,
  auctionSupplierProblem,
  awardMandateChecks,
  bidMandateCheck,
  namesAuctionSeller,
  type OpenBid,
  openBidsProblem,
  passesOver,
} from './auction-authority.js'
import { awardDigest, awardProblem, makeAward, type ReceivedBid } from './auction-award.js'
import { noticeDigest, type PostedNotice } from './auction-notice.js'
import { type BidderView, bidderOutcome, bidderViewProblem } from './auction-outcome.js'
import { dollars } from './demo.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import { bidDigest, type SealedBid } from './sealed-bid.js'
import { offerVersionId, type ServiceOfferVersion } from './service.js'
import {
  ARBITER,
  DOMAIN,
  demoAuction,
  demoGpuHours,
  demoMandate,
  demoSellerMandate,
  demoTender,
  id,
  LOCK,
  NOW,
  PAYEE,
  TOKEN,
} from './test-helpers.js'

const ACCOUNT: Address = '0x00000000000000000000000000000000000a11ce'
const AGENT: Address = '0x0000000000000000000000000000000000000a91'
const KEY: Address = '0x0000000000000000000000000000000000005e11'
const settlement = { arbiter: ARBITER, day90SupplierShareBps: 5000 }
const now = NOW + 31n * 60n

const buyerMandate = {
  ...demoMandate(ACCOUNT, AGENT),
  categories: ['service'],
  suppliers: ['biz_supplier'],
}
const sellerMandate = demoSellerMandate(ACCOUNT, KEY)

const buyer = (change: Partial<AuctionBuyerInput> = {}): AuctionBuyerInput => ({
  mandate: buyerMandate,
  payee: PAYEE,
  token: TOKEN,
  openReserves: 0n,
  committedInPeriod: 0n,
  revoked: false,
  now,
  profile: TESTNET_DEMO_PROFILE,
  ...change,
})
const seller = (change: Partial<AuctionSellerInput> = {}): AuctionSellerInput => ({
  mandate: sellerMandate,
  revoked: false,
  now,
  buyer: { businessId: 'biz_buyer', country: 'JP', passedBusinessCheck: true },
  ledger: { unitsToday: 0, outstanding: 0n },
  approvedSale: null,
  profile: TESTNET_DEMO_PROFILE,
  ...change,
})

const signed = (message: SealedBid) => ({
  type: 'SealedBid' as const,
  schemaVersion: '1',
  chainId: DOMAIN.chainId,
  lock: LOCK,
  message,
  signature: '0x01' as Hex,
})

/** A tender for 4 GPU hours, which the demo seller's mandate sells from $40 an hour. */
const tender: PostedNotice = {
  kind: 'tender',
  notice: { ...demoTender(AGENT), quantity: 4 },
  spec: null,
}
function onTender(offer: ServiceOfferVersion | null): AuctionCheckBase {
  const version = offer ?? demoGpuHours('biz_supplier', dollars(45))
  const bid: ReceivedBid = {
    bid: signed({
      noticeHash: noticeDigest(tender, DOMAIN),
      bidder: 'biz_supplier',
      signer: KEY,
      offer: offerVersionId(version),
      unitPrice: version.unitPrice,
      salt: id('salt'),
      expiry: tender.notice.horizon,
    }),
    offer: version,
    receivedAt: NOW + 60n,
  }
  return { posted: tender, bid, settlement }
}

/** The demo seller auctions 4 GPU hours, and the demo buyer bids `price` an hour. */
const base = demoGpuHours('biz_supplier', dollars(40))
const auction: PostedNotice = { kind: 'auction', notice: demoAuction(KEY, base), base }
function onAuction(price: bigint): AuctionCheckBase {
  const bid: ReceivedBid = {
    bid: signed({
      noticeHash: noticeDigest(auction, DOMAIN),
      bidder: 'biz_buyer',
      signer: AGENT,
      offer: null,
      unitPrice: price,
      salt: id('salt'),
      expiry: auction.notice.horizon,
    }),
    offer: null,
    receivedAt: NOW + 60n,
  }
  return { posted: auction, bid, settlement }
}

const approved = { result: 'approved', reason: 'approved' }

describe("an agent's open bids", () => {
  const open = (n: number, closesAt = now + 60n): OpenBid[] =>
    Array.from({ length: n }, (_, i) => ({ noticeHash: id(`notice-${i}`), closesAt }))

  it(`holds at most ${AUCTION_OPEN_BIDS_MAX} open at once`, () => {
    expect(AUCTION_OPEN_BIDS_MAX).toBe(5)
    expect(openBidsProblem(open(4), id('next'), now)).toBeNull()
    expect(openBidsProblem(open(5), id('next'), now)).toBe('auction.bids_max')
  })

  it('stops counting a bid once its notice closes, to the second', () => {
    const fiveClosingNow = open(5, now)
    expect(openBidsProblem(fiveClosingNow, id('next'), now)).toBeNull()
    expect(openBidsProblem(fiveClosingNow, id('next'), now - 1n)).toBe('auction.bids_max')
  })

  it('takes one bid a notice, open or closed, whatever case its digest is written in', () => {
    const closed = open(1, now - 600n)
    expect(openBidsProblem(closed, id('notice-0'), now)).toBe('auction.bid_duplicate')
    const upper = `0x${id('notice-0').slice(2).toUpperCase()}` as Hex
    expect(openBidsProblem(closed, upper, now)).toBe('auction.bid_duplicate')
  })
})

describe("a buyer's mandate naming an auction's seller", () => {
  it('asks an offer auction for its seller among the suppliers, and nothing of a tender', () => {
    const seller = auction.notice.seller
    expect(auctionSupplierProblem(auction, { suppliers: [seller] })).toBeNull()
    expect(auctionSupplierProblem(auction, { suppliers: [] })).toBe('mandate.supplier_not_allowed')
    expect(auctionSupplierProblem(auction, { suppliers: ['biz_other'] })).toBe(
      'mandate.supplier_not_allowed',
    )
    expect(auctionSupplierProblem(tender, { suppliers: [] })).toBeNull()
  })
})

describe("the bidder's mandate at a bid", () => {
  it("reads a tender's bidder as the seller, on the terms its offer builds", () => {
    expect(bidMandateCheck(onTender(null), { side: 'supplier', seller: seller() })).toEqual(
      approved,
    )
    const cheap = demoGpuHours('biz_supplier', dollars(39))
    expect(bidMandateCheck(onTender(cheap), { side: 'supplier', seller: seller() })).toEqual({
      result: 'denied',
      reason: 'seller_mandate.under_price_floor',
    })
    const revoked = seller({ revoked: true })
    expect(bidMandateCheck(onTender(null), { side: 'supplier', seller: revoked }).reason).toBe(
      'seller_mandate.revoked',
    )
  })

  it("reads an auction's bidder as the buyer, on the base at its price", () => {
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: buyer() })).toEqual(
      approved,
    )
    const elsewhere = buyer({ mandate: { ...buyerMandate, suppliers: ['biz_other'] } })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: elsewhere })).toEqual({
      result: 'denied',
      reason: 'mandate.supplier_not_allowed',
    })
  })

  it("refuses a bid on an offer auction from a mandate that doesn't name the seller", () => {
    // A mandate that lists no suppliers orders from any seller in its categories at a fixed price,
    // and still can't bid on an offer auction.
    const anyone = buyer({ mandate: { ...buyerMandate, suppliers: [] } })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: anyone })).toEqual({
      result: 'denied',
      reason: 'mandate.supplier_not_allowed',
    })
    expect(namesAuctionSeller(auction, { suppliers: [] })).toBe(false)
    expect(namesAuctionSeller(auction, { suppliers: ['biz_other'] })).toBe(false)
    expect(namesAuctionSeller(auction, { suppliers: ['biz_other', 'biz_supplier'] })).toBe(true)
    // A tender names its suppliers in the notice, so it asks nothing of the buyer's list here.
    expect(namesAuctionSeller(tender, { suppliers: [] })).toBe(true)
  })

  it("refuses the side that isn't the notice's bidder", () => {
    expect(bidMandateCheck(onTender(null), { side: 'buyer', buyer: buyer() })).toEqual({
      result: 'denied',
      reason: 'message.invalid',
    })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'supplier', seller: seller() })).toEqual(
      { result: 'denied', reason: 'message.invalid' },
    )
  })

  it('counts no open bid against a limit, reading only what each side holds now', () => {
    // Six units sold today and four bid make ten, the most the line allows in a day.
    const six = seller({ ledger: { unitsToday: 6, outstanding: 0n } })
    expect(bidMandateCheck(onTender(null), { side: 'supplier', seller: six })).toEqual(approved)
    const seven = seller({ ledger: { unitsToday: 7, outstanding: 0n } })
    expect(bidMandateCheck(onTender(null), { side: 'supplier', seller: seven }).reason).toBe(
      'seller_mandate.over_daily_units',
    )
    // Four hours at $45 reserve $90 for a no-show, which fits $2,000 open with $1,910 reserved.
    const full = buyer({ openReserves: dollars(1910) })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: full })).toEqual(
      approved,
    )
    const over = buyer({ openReserves: dollars(1911) })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: over }).reason).toBe(
      'mandate.over_open_reserves_cap',
    )
  })

  it("refuses a bid within the mandate's limits that the bidder's live headroom can't take", () => {
    // Four hours at $45 come to $180, within a $1,000 limit over a day when $820 is committed.
    const daily = { ...buyerMandate, pricePeriodLimit: { amount: dollars(1000), period: 86_400n } }
    const quiet = buyer({ mandate: daily, committedInPeriod: 0n })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: quiet })).toEqual(
      approved,
    )
    const room = buyer({ mandate: daily, committedInPeriod: dollars(820) })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: room })).toEqual(
      approved,
    )
    const spent = buyer({ mandate: daily, committedInPeriod: dollars(821) })
    expect(bidMandateCheck(onAuction(dollars(45)), { side: 'buyer', buyer: spent })).toEqual({
      result: 'denied',
      reason: 'mandate.over_price_period_limit',
    })
    // The same reserves refuse the same bid at the award, where the check runs again.
    const atAward = awardMandateChecks(onAuction(dollars(45)), {
      buyer: buyer({ openReserves: dollars(1911) }),
      seller: seller(),
    })
    expect(atAward.buyer.reason).toBe('mandate.over_open_reserves_cap')
    expect(passesOver(atAward)).toBe(true)
  })

  it("refuses a tender's bid with no offer beside it, and never throws", () => {
    const bare = onTender(null)
    const missing = { ...bare, bid: { ...bare.bid, offer: null } }
    expect(bidMandateCheck(missing, { side: 'supplier', seller: seller() })).toEqual({
      result: 'denied',
      reason: 'terms.template_invalid',
    })
    expect(
      bidMandateCheck(onTender(null), { side: 'supplier', seller: null as never }).result,
    ).toBe('denied')
  })
})

describe('both mandates at the award', () => {
  it('reads both sides of a tender and of an auction', () => {
    const tenderChecks = awardMandateChecks(onTender(null), { buyer: buyer(), seller: seller() })
    expect(tenderChecks).toEqual({ buyer: approved, seller: approved })
    expect(passesOver(tenderChecks)).toBe(false)
    const auctionChecks = awardMandateChecks(onAuction(dollars(45)), {
      buyer: buyer(),
      seller: seller(),
    })
    expect(auctionChecks).toEqual({ buyer: approved, seller: approved })
  })

  it("passes over a bid either side's mandate refuses at the award", () => {
    const poster = buyer({ mandate: { ...buyerMandate, capPerCommitment: dollars(50) } })
    const byBuyer = awardMandateChecks(onTender(null), { buyer: poster, seller: seller() })
    expect(byBuyer.buyer.result).toBe('denied')
    expect(passesOver(byBuyer)).toBe(true)
    const blocked = seller({ mandate: { ...sellerMandate, excludedBuyers: ['biz_buyer'] } })
    const bySeller = awardMandateChecks(onAuction(dollars(45)), { buyer: buyer(), seller: blocked })
    expect(bySeller.seller).toEqual({ result: 'denied', reason: 'counterparty.not_eligible' })
    expect(passesOver(bySeller)).toBe(true)
  })

  it("reads the seller's rules on whom it sells to only against the buyer the notice and bid name", () => {
    const other = seller({
      buyer: { businessId: 'biz_friend', country: 'JP', passedBusinessCheck: true },
    })
    for (const c of [onTender(null), onAuction(dollars(45))]) {
      expect(awardMandateChecks(c, { buyer: buyer(), seller: other }).seller).toEqual({
        result: 'denied',
        reason: 'message.invalid',
      })
    }
    expect(bidMandateCheck(onTender(null), { side: 'supplier', seller: other })).toEqual({
      result: 'denied',
      reason: 'message.invalid',
    })
  })

  it('passes over a bid whose mandate was replaced after it with one that names no seller', () => {
    // The bid passed with a mandate naming the seller. At the award the agent's mandate lists no
    // suppliers, and the award reads the mandate as it stands then.
    const c = onAuction(dollars(45))
    expect(bidMandateCheck(c, { side: 'buyer', buyer: buyer() })).toEqual(approved)
    const swapped = buyer({ mandate: { ...buyerMandate, suppliers: [] } })
    const checks = awardMandateChecks(c, { buyer: swapped, seller: seller() })
    expect(checks.buyer).toEqual({ result: 'denied', reason: 'mandate.supplier_not_allowed' })
    expect(passesOver(checks)).toBe(true)
    // A tender's poster is read as before, since its notice names the suppliers it invites.
    const tenderChecks = awardMandateChecks(onTender(null), {
      buyer: buyer({ mandate: { ...buyerMandate, suppliers: [] } }),
      seller: seller(),
    })
    expect(tenderChecks.buyer).toEqual(approved)
  })

  it('passes over a bid either side hands to a person', () => {
    // Four hours at $80 come to $320, above the $300 the demo seller's mandate decides alone.
    const checks = awardMandateChecks(onAuction(dollars(80)), { buyer: buyer(), seller: seller() })
    expect(checks.buyer).toEqual(approved)
    expect(checks.seller).toEqual({ result: 'needs_human', reason: 'approval.human_required' })
    expect(passesOver(checks)).toBe(true)
    const person = { result: 'needs_human', reason: 'approval.human_required' } as const
    expect(passesOver({ buyer: person, seller: approved as never })).toBe(true)
    expect(passesOver({ buyer: approved as never, seller: person })).toBe(true)
  })
})

describe('an award made from the checks at the award', () => {
  /** An auction bid from `bidder` at `price` an hour, signed by the demo buyer's agent key. */
  function bidFrom(bidder: string, price: bigint, receivedAt: bigint): ReceivedBid {
    return {
      bid: signed({
        noticeHash: noticeDigest(auction, DOMAIN),
        bidder,
        signer: AGENT,
        offer: null,
        unitPrice: price,
        salt: id(bidder),
        expiry: auction.notice.horizon,
      }),
      offer: null,
      receivedAt,
    }
  }
  const seen = (bidder: string) => ({
    businessId: bidder,
    country: 'JP',
    passedBusinessCheck: true,
  })
  /** The demo seller's mandate, which won't sell to the businesses in `excluded`. */
  const sellingTo = (bidder: string, excluded: string[]) =>
    seller({ buyer: seen(bidder), mandate: { ...sellerMandate, excludedBuyers: excluded } })

  /** The bids the award passes over, each read with both mandates as they stand at the award. */
  function passOverFor(bids: readonly ReceivedBid[], excluded: string[] = []): Set<Hex> {
    const passed = new Set<Hex>()
    for (const bid of bids) {
      const c: AuctionCheckBase = { posted: auction, bid, settlement }
      const bidder = bid.bid.message.bidder
      const checks = awardMandateChecks(c, { buyer: buyer(), seller: sellingTo(bidder, excluded) })
      if (passesOver(checks)) passed.add(bidDigest(bid.bid.message, DOMAIN))
    }
    return passed
  }
  const award = (bids: readonly ReceivedBid[], passOver: Set<Hex>) =>
    makeAward(auction, DOMAIN, bids, passOver, 0, auction.notice.closesAt)
  const hashOf = (b: ReceivedBid) => bidDigest(b.bid.message, DOMAIN)

  const { postedAt } = auction.notice
  // $80 an hour hands the sale to a person, and $70 and $60 are within what the seller decides.
  const person = bidFrom('biz_person', dollars(80), postedAt + 1n)
  const next = bidFrom('biz_next', dollars(70), postedAt + 2n)
  const last = bidFrom('biz_last', dollars(60), postedAt + 3n)
  const bids = [person, next, last]

  it('passes over the bid handed to a person, and the next bid wins', () => {
    const passOver = passOverFor(bids)
    expect([...passOver]).toEqual([hashOf(person)])
    const made = award(bids, passOver)
    if (!made.ok) throw new Error(made.reason)
    expect(made.value.bidHash).toBe(hashOf(next))
    expect(made.value.unitPrice).toBe(dollars(70))
    expect(made.value.passedOver).toEqual([hashOf(person)])
  })

  it('replays the same award, byte for byte, for the poster and for every bidder', () => {
    const made = award(bids, passOverFor(bids))
    if (!made.ok) throw new Error(made.reason)
    expect(awardProblem(auction, DOMAIN, bids, made.value, null)).toBeNull()
    const remade = makeAward(
      auction,
      DOMAIN,
      bids,
      new Set(made.value.passedOver),
      0,
      made.value.awardedAt,
    )
    expect(remade.ok && awardDigest(remade.value, DOMAIN)).toBe(awardDigest(made.value, DOMAIN))

    const view: BidderView = {
      receipts: bids.map((b) => ({ bidHash: hashOf(b), receivedAt: b.receivedAt })),
      award: {
        type: 'AuctionAward',
        schemaVersion: '1',
        chainId: DOMAIN.chainId,
        lock: LOCK,
        message: made.value,
        signature: '0x01',
      },
      winning: next,
    }
    for (const own of bids) expect(bidderViewProblem(auction, DOMAIN, view, own)).toBeNull()
    expect(bidderOutcome(auction, view, hashOf(person))).toEqual({
      won: false,
      reason: 'auction.outbid',
      unitPrice: dollars(70),
      total: dollars(280),
    })
    expect(bidderOutcome(auction, view, hashOf(next))).toEqual({ won: true })
  })

  it('still passes over a bid either side refuses', () => {
    const passOver = passOverFor(bids, ['biz_next'])
    expect(passOver).toEqual(new Set([hashOf(person), hashOf(next)]))
    const made = award(bids, passOver)
    if (!made.ok) throw new Error(made.reason)
    expect(made.value.bidHash).toBe(hashOf(last))
    expect(made.value.passedOver).toEqual([hashOf(person), hashOf(next)])
    expect(awardProblem(auction, DOMAIN, bids, made.value, null)).toBeNull()
  })

  it('awards nothing when the one bid no side refuses is handed to a person', () => {
    const passOver = passOverFor(bids, ['biz_next', 'biz_last'])
    expect(passOver.size).toBe(3)
    expect(award(bids, passOver)).toEqual({ ok: false, reason: 'auction.no_valid_bids' })
  })
})
