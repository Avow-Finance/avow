import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  AUCTION_OPEN_BIDS_MAX,
  type AuctionBuyerInput,
  type AuctionCheckBase,
  type AuctionSellerInput,
  awardMandateChecks,
  bidMandateCheck,
  type OpenBid,
  openBidsProblem,
  passesOver,
} from './auction-authority.js'
import type { ReceivedBid } from './auction-award.js'
import { noticeDigest, type PostedNotice } from './auction-notice.js'
import { dollars } from './demo.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import type { SealedBid } from './sealed-bid.js'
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
const tender: PostedNotice = { kind: 'tender', notice: { ...demoTender(AGENT), quantity: 4 } }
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

  it('leaves a sale a mandate hands to a person for the reserve, and passes over nothing for it', () => {
    // Four hours at $80 come to $320, above the $300 the demo seller's mandate decides alone.
    const checks = awardMandateChecks(onAuction(dollars(80)), { buyer: buyer(), seller: seller() })
    expect(checks.seller.result).toBe('needs_human')
    expect(passesOver(checks)).toBe(false)
  })
})
