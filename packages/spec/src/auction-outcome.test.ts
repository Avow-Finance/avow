import { type Address, type Hex, zeroHash } from 'viem'
import { describe, expect, it } from 'vitest'
import { type AuctionAward, makeAward, type ReceivedBid } from './auction-award.js'
import { noticeDigest, type PostedNotice, type TenderNotice } from './auction-notice.js'
import { awardedOrderProblem } from './auction-order.js'
import {
  BIDDER_HEARS,
  type BidderView,
  bidderFacingReason,
  bidderOutcome,
  bidderViewProblem,
  parseBidderView,
} from './auction-outcome.js'
import { dollars } from './demo.js'
import type { Signed } from './eip712.js'
import { bidDigest, type SealedBid } from './sealed-bid.js'
import { offerVersionId, type ServiceOfferVersion } from './service.js'
import { SERVICE_ORDER_CLOCK_SKEW } from './service-order.js'
import { CHAIN_ID, DOMAIN, demoGpuHours, demoTender, id, LOCK } from './test-helpers.js'
import { openingProposal, type ThreadOrderRequest } from './thread-order.js'
import { toWire } from './wire.js'

const AGENT: Address = '0x0000000000000000000000000000000000000a91'
const keyOf = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address

const notice: TenderNotice = { ...demoTender(AGENT), suppliers: ['biz_a', 'biz_b', 'biz_c'] }
const tender: PostedNotice = { kind: 'tender', notice, spec: null }
const { postedAt, closesAt, horizon } = notice

const envelope = <T>(type: Signed<T>['type'], message: T): Signed<T> => ({
  type,
  schemaVersion: '1',
  chainId: CHAIN_ID,
  lock: LOCK,
  message,
  signature: '0x01' as Hex,
})

function tenderBid(bidder: string, price: bigint, receivedAt: bigint, n: number): ReceivedBid {
  const offer = demoGpuHours(bidder, price)
  const message: SealedBid = {
    noticeHash: noticeDigest(tender, DOMAIN),
    bidder,
    signer: keyOf(n),
    offer: offerVersionId(offer),
    unitPrice: price,
    salt: id(bidder),
    expiry: horizon,
  }
  return { bid: envelope('SealedBid', message), offer, receivedAt }
}

const hash = (b: ReceivedBid) => bidDigest(b.bid.message, DOMAIN)
const a = tenderBid('biz_a', dollars(42), postedAt + 10n, 1)
const b = tenderBid('biz_b', dollars(40), postedAt + 20n, 2)
const c = tenderBid('biz_c', dollars(45), postedAt + 5n, 3)
const bids = [a, b, c]
const receipts = [c, a, b].map((r) => ({ bidHash: hash(r), receivedAt: r.receivedAt }))

function viewOf(passOver: Hex[] = [], winning = b): BidderView {
  const made = makeAward(tender, DOMAIN, bids, new Set(passOver), passOver.length, closesAt)
  if (!made.ok) throw new Error(made.reason)
  return { receipts, award: envelope('AuctionAward', made.value), winning }
}
const view = viewOf()
const withAward = (change: Partial<AuctionAward>): BidderView => ({
  ...view,
  award: { ...view.award, message: { ...view.award.message, ...change } },
})

describe("a bidder's view", () => {
  it('passes for every bidder when its bid is listed and the winner beats it', () => {
    for (const own of bids) expect(bidderViewProblem(tender, DOMAIN, view, own)).toBeNull()
  })

  it("is a bid omitted when the bidder's digest isn't listed at its receipt's time", () => {
    const without = { ...view, receipts: receipts.filter((r) => r.bidHash !== hash(c)) }
    expect(bidderViewProblem(tender, DOMAIN, without, c)).toBe('auction.bid_omitted')
    const moved = receipts.map((r) =>
      r.bidHash === hash(c) ? { ...r, receivedAt: r.receivedAt + 1n } : r,
    )
    expect(bidderViewProblem(tender, DOMAIN, { ...view, receipts: moved }, c)).toBe(
      'auction.bid_omitted',
    )
  })

  it("refuses an award to a bid that doesn't beat the bidder's, unless it lists the bid as passed over", () => {
    // Awarded to biz_a while biz_b's lower bid is left out of the passed-over list.
    const passed = viewOf([hash(b)], a)
    const unfair = {
      ...passed,
      award: { ...passed.award, message: { ...passed.award.message, passedOver: [] } },
    }
    expect(bidderViewProblem(tender, DOMAIN, unfair, b)).toBe('auction.award_mismatch')
    // Said plainly, the same award checks out for biz_b, whose bid it passed over.
    expect(bidderViewProblem(tender, DOMAIN, viewOf([hash(b)], a), b)).toBeNull()
    expect(bidderViewProblem(tender, DOMAIN, viewOf([hash(b)], a), c)).toBeNull()
  })

  it("refuses a winning bid that isn't the one the award names or states", () => {
    expect(bidderViewProblem(tender, DOMAIN, { ...view, winning: a }, c)).toBe(
      'auction.award_mismatch',
    )
    for (const change of [{ unitPrice: dollars(41) }, { supplier: 'biz_a' }, { quantity: 9 }]) {
      expect(bidderViewProblem(tender, DOMAIN, withAward(change), c)).toBe('auction.award_mismatch')
    }
    const late = { ...view, winning: { ...b, receivedAt: b.receivedAt + 1n } }
    expect(bidderViewProblem(tender, DOMAIN, late, c)).toBe('auction.award_mismatch')
  })

  it('refuses a passed-over bid nobody receipted, a receipt listed twice, or another notice', () => {
    const passed = viewOf([hash(b)], a)
    const ghost = {
      ...passed,
      award: { ...passed.award, message: { ...passed.award.message, passedOver: [id('ghost')] } },
    }
    expect(bidderViewProblem(tender, DOMAIN, ghost, c)).toBe('auction.award_mismatch')
    const twice = { ...view, receipts: [...receipts, receipts[0] as never] }
    expect(bidderViewProblem(tender, DOMAIN, twice, c)).toBe('auction.award_mismatch')
    expect(bidderViewProblem(tender, DOMAIN, withAward({ noticeHash: id('other') }), c)).toBe(
      'auction.award_mismatch',
    )
  })

  it('refuses receipts out of the order they came in, or received outside bidding', () => {
    const shuffled = { ...view, receipts: [receipts[1], receipts[0], receipts[2]] as never }
    expect(bidderViewProblem(tender, DOMAIN, shuffled, c)).toBe('auction.award_mismatch')
    const late = { bidHash: id('late'), receivedAt: closesAt }
    expect(bidderViewProblem(tender, DOMAIN, { ...view, receipts: [...receipts, late] }, c)).toBe(
      'auction.award_mismatch',
    )
    const early = { bidHash: id('early'), receivedAt: postedAt - 1n }
    expect(bidderViewProblem(tender, DOMAIN, { ...view, receipts: [early, ...receipts] }, c)).toBe(
      'auction.award_mismatch',
    )
  })

  it('refuses an award that lists a bid as passed over when the bid ranked below its winner', () => {
    // biz_c bid $45 and biz_b won at $40, so biz_c's bid was never above the winner.
    const below = withAward({ passedOver: [hash(c)] })
    expect(bidderViewProblem(tender, DOMAIN, below, c)).toBe('auction.award_mismatch')
  })

  it('reads back from JSON, and refuses a field it does not know', () => {
    const expected = { chainId: CHAIN_ID, lock: LOCK }
    const read = parseBidderView(toWire(view), expected)
    expect(read).toEqual({ ok: true, value: view })
    expect(parseBidderView(toWire({ ...view, bids: [] }), expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
    const versioned = toWire({ ...view, award: { ...view.award, schemaVersion: '2' } })
    expect(parseBidderView(versioned, expected)).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
  })
})

describe('what a bidder hears', () => {
  it('hears it won, or only that it was outbid and the winning price', () => {
    expect(bidderOutcome(tender, view, hash(b))).toEqual({ won: true })
    expect(bidderOutcome(tender, view, hash(c))).toEqual({
      won: false,
      reason: 'auction.outbid',
      unitPrice: dollars(40),
      total: dollars(320),
    })
  })

  it("hears outbid for any reason the award went past its bid, so no poster's limit reaches it", () => {
    expect(BIDDER_HEARS).toEqual(['auction.outbid'])
    for (const reason of [
      'mandate.over_commitment_cap',
      'seller_mandate.under_price_floor',
      'counterparty.not_eligible',
      'auction.award_lapsed',
    ] as const) {
      expect(bidderFacingReason(reason)).toBe('auction.outbid')
    }
  })
})

describe('an order under an award', () => {
  const award = view.award.message
  const winner = b.offer as ServiceOfferVersion
  const order = (base: ServiceOfferVersion = winner, change: object = {}): ThreadOrderRequest => ({
    orderId: 'ord_1',
    base,
    proposal: {
      move: {
        ...openingProposal({
          thread: id('thread'),
          commitmentId: id('commitment'),
          base,
          quantity: award.quantity,
          builtAt: closesAt + 30n,
          expiry: closesAt + 300n,
        }),
        ...change,
      },
      signature: '0x01',
      quote: null,
      current: null,
    },
  })
  const at = closesAt + 30n

  it("lets through the buyer key's order for the awarded version, units and price", () => {
    expect(awardedOrderProblem(award, order(), AGENT, at)).toBeNull()
  })

  it('lapses at the end of its window', () => {
    expect(awardedOrderProblem(award, order(), AGENT, award.expiresAt - 1n)).toBeNull()
    expect(awardedOrderProblem(award, order(), AGENT, award.expiresAt)).toBe('auction.award_lapsed')
  })

  it('binds the signer, the version, the units and the price', () => {
    expect(awardedOrderProblem(award, order(), keyOf(2), at)).toBe('auction.award_mismatch')
    const other = demoGpuHours('biz_b', dollars(39))
    expect(awardedOrderProblem(award, order(other), AGENT, at)).toBe('auction.award_mismatch')
    const open = { ...winner, negotiation: { open: ['unitPrice' as const], leadTime: null } }
    expect(awardedOrderProblem(award, order(open), AGENT, at)).toBe('auction.award_mismatch')
    expect(awardedOrderProblem(award, order(winner, { quantity: 7 }), AGENT, at)).toBe(
      'auction.award_mismatch',
    )
    expect(
      awardedOrderProblem(award, order(winner, { seq: 1, previous: zeroHash }), AGENT, at),
    ).toBe('auction.award_mismatch')
  })
  it("is built inside the award's window, so a tender's delivery stays within its latest", () => {
    const built = (builtAt: bigint) => order(winner, { builtAt, expiry: builtAt + 300n })
    const now = award.expiresAt - 1n
    expect(awardedOrderProblem(award, built(award.expiresAt), AGENT, now)).toBeNull()
    expect(awardedOrderProblem(award, built(award.expiresAt + 1n), AGENT, now)).toBe(
      'auction.award_mismatch',
    )
    const early = award.awardedAt - SERVICE_ORDER_CLOCK_SKEW
    expect(awardedOrderProblem(award, built(early), AGENT, at)).toBeNull()
    expect(awardedOrderProblem(award, built(early - 1n), AGENT, at)).toBe('auction.award_mismatch')
  })
})
