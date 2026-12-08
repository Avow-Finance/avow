import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  AUCTION_BIDS_MAX,
  type AuctionAward,
  auctionAwardProblem,
  auctionAwardTypedData,
  awardDigest,
  awardProblem,
  bidTotal,
  makeAward,
  parseAuctionAward,
  type ReceivedBid,
  rankBids,
} from './auction-award.js'
import {
  AUCTION_AWARD_WINDOW,
  clearingVersion,
  noticeDigest,
  type PostedNotice,
  type TenderNotice,
} from './auction-notice.js'
import { dollars } from './demo.js'
import { digestOf } from './eip712.js'
import { bidDigest, type SealedBid } from './sealed-bid.js'
import { offerVersionId } from './service.js'
import {
  CHAIN_ID,
  DOMAIN,
  demoAuction,
  demoGpuHours,
  demoTender,
  id,
  LOCK,
} from './test-helpers.js'
import { toWire } from './wire.js'

const AGENT: Address = '0x0000000000000000000000000000000000000a91'
const SELLER_KEY: Address = '0x0000000000000000000000000000000000005e11'
const keyOf = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address

const notice: TenderNotice = {
  ...demoTender(AGENT),
  suppliers: ['biz_a', 'biz_b', 'biz_c', 'biz_d'],
  ceiling: null,
}
const tender: PostedNotice = { kind: 'tender', notice, spec: null }
const { closesAt, postedAt, horizon } = notice

/** A tender bid from `bidder` at `price` an hour, received at `receivedAt`. */
function tenderBid(bidder: string, price: bigint, receivedAt: bigint, salt = bidder): ReceivedBid {
  const offer = demoGpuHours(bidder, price)
  const message: SealedBid = {
    noticeHash: noticeDigest(tender, DOMAIN),
    bidder,
    signer: keyOf(bidder.length + price.toString().length),
    offer: offerVersionId(offer),
    unitPrice: price,
    salt: id(salt),
    expiry: horizon,
  }
  return { bid: signedBid(message), offer, receivedAt }
}

const signedBid = (message: SealedBid) => ({
  type: 'SealedBid' as const,
  schemaVersion: '1',
  chainId: CHAIN_ID,
  lock: LOCK,
  message,
  signature: '0x01' as Hex,
})

const digestOfBid = (b: ReceivedBid) => bidDigest(b.bid.message, DOMAIN)

const a = tenderBid('biz_a', dollars(42), postedAt + 10n)
const b = tenderBid('biz_b', dollars(40), postedAt + 20n)
const c = tenderBid('biz_c', dollars(45), postedAt + 5n)
const bids = [a, b, c]

const base = demoGpuHours('biz_seller', dollars(40))
const auction: PostedNotice = { kind: 'auction', notice: demoAuction(SELLER_KEY, base), base }

/** An auction bid from `bidder` at `price` a unit, received at `receivedAt`. */
function auctionBid(bidder: string, price: bigint, receivedAt: bigint): ReceivedBid {
  const message: SealedBid = {
    noticeHash: noticeDigest(auction, DOMAIN),
    bidder,
    signer: keyOf(bidder.length * 7),
    offer: null,
    unitPrice: price,
    salt: id(bidder),
    expiry: auction.notice.horizon,
  }
  return { bid: signedBid(message), offer: null, receivedAt }
}

const award = (passOver: Hex[] = [], round = 0, at = closesAt, from = bids) => {
  const made = makeAward(tender, DOMAIN, from, new Set(passOver), round, at)
  if (!made.ok) throw new Error(made.reason)
  return made.value
}

describe('ranking bids', () => {
  it('ranks a tender by the lowest total', () => {
    const ranked = rankBids(tender, DOMAIN, bids)
    expect(ranked.ok && ranked.value.map((r) => r.bid.message.bidder)).toEqual([
      'biz_b',
      'biz_a',
      'biz_c',
    ])
    expect(bidTotal(tender, b.bid.message)).toBe(dollars(320))
  })

  it('ranks an auction by the highest total', () => {
    const low = auctionBid('biz_x', dollars(31), auction.notice.postedAt + 1n)
    const high = auctionBid('biz_y', dollars(36), auction.notice.postedAt + 2n)
    const ranked = rankBids(auction, DOMAIN, [low, high])
    expect(ranked.ok && ranked.value.map((r) => r.bid.message.bidder)).toEqual(['biz_y', 'biz_x'])
  })

  it('breaks a tie by the earlier receipt, then by the lower digest', () => {
    const early = tenderBid('biz_a', dollars(40), postedAt + 1n)
    const late = tenderBid('biz_b', dollars(40), postedAt + 2n)
    const first = rankBids(tender, DOMAIN, [late, early])
    expect(first.ok && first.value[0]?.bid.message.bidder).toBe('biz_a')

    const x = tenderBid('biz_a', dollars(40), postedAt + 1n)
    const y = tenderBid('biz_b', dollars(40), postedAt + 1n)
    const lower = BigInt(digestOfBid(x)) < BigInt(digestOfBid(y)) ? x : y
    for (const order of [
      [x, y],
      [y, x],
    ]) {
      const ranked = rankBids(tender, DOMAIN, order)
      expect(ranked.ok && ranked.value[0]?.digest).toBe(digestOfBid(lower))
    }
  })

  it('refuses two bids from one business, or one bid twice', () => {
    const again = tenderBid('biz_a', dollars(41), postedAt + 30n, 'another salt')
    expect(rankBids(tender, DOMAIN, [a, again])).toEqual({
      ok: false,
      reason: 'auction.bid_duplicate',
    })
    expect(rankBids(tender, DOMAIN, [a, a])).toEqual({ ok: false, reason: 'auction.bid_duplicate' })
  })

  it('refuses a bid received outside bidding, or one that does not fit', () => {
    expect(rankBids(tender, DOMAIN, [tenderBid('biz_a', dollars(40), closesAt)])).toEqual({
      ok: false,
      reason: 'auction.closed',
    })
    expect(rankBids(tender, DOMAIN, [tenderBid('biz_a', dollars(40), postedAt - 1n)])).toEqual({
      ok: false,
      reason: 'auction.not_open',
    })
    expect(rankBids(tender, DOMAIN, [tenderBid('biz_z', dollars(40), postedAt)])).toEqual({
      ok: false,
      reason: 'auction.not_invited',
    })
  })

  it(`takes at most ${AUCTION_BIDS_MAX} bids on one notice`, () => {
    const many = Array.from({ length: AUCTION_BIDS_MAX }, (_, i) =>
      auctionBid(`biz_${i}`, dollars(31), auction.notice.postedAt),
    )
    expect(rankBids(auction, DOMAIN, many).ok).toBe(true)
    const more = [...many, auctionBid('biz_more', dollars(31), auction.notice.postedAt)]
    expect(rankBids(auction, DOMAIN, more)).toEqual({ ok: false, reason: 'auction.full' })
  })
})

describe('making an award', () => {
  it("awards a tender to its best bid, with the buyer's key, the bid's own version and its price", () => {
    const first = award()
    expect(first).toEqual({
      noticeHash: noticeDigest(tender, DOMAIN),
      round: 0,
      bidHash: digestOfBid(b),
      buyer: 'biz_buyer',
      buyerKey: notice.agentKey,
      supplier: 'biz_b',
      clearingOffer: offerVersionId(b.offer as never),
      quantity: 8,
      unitPrice: dollars(40),
      passedOver: [],
      awardedAt: closesAt,
      expiresAt: closesAt + AUCTION_AWARD_WINDOW,
    })
    expect(auctionAwardProblem(first)).toBeNull()
  })

  it("awards an auction to its best bid, with the bidder's key and the base at its price", () => {
    const low = auctionBid('biz_x', dollars(31), auction.notice.postedAt + 1n)
    const high = auctionBid('biz_y', dollars(36), auction.notice.postedAt + 2n)
    const made = makeAward(auction, DOMAIN, [low, high], new Set(), 0, auction.notice.closesAt)
    expect(made.ok && made.value).toMatchObject({
      buyer: 'biz_y',
      buyerKey: high.bid.message.signer,
      supplier: 'biz_seller',
      clearingOffer: offerVersionId(clearingVersion(base, dollars(36))),
      quantity: 4,
      unitPrice: dollars(36),
    })
  })

  it('passes over the bids it is told to, listing every bid ranked above the winner in order', () => {
    const fallback = award([digestOfBid(b)], 1, closesAt + 60n)
    expect(fallback.bidHash).toBe(digestOfBid(a))
    expect(fallback.passedOver).toEqual([digestOfBid(b)])
    // A bid passed over below the winner isn't listed, since the award never reached it.
    const lower = award([digestOfBid(c)])
    expect(lower.bidHash).toBe(digestOfBid(b))
    expect(lower.passedOver).toEqual([])
    const last = award([digestOfBid(a), digestOfBid(b)], 2, closesAt + 120n)
    expect(last.passedOver).toEqual([digestOfBid(b), digestOfBid(a)])
  })

  it('finds no valid bid when every bid is passed over, or none came', () => {
    const all = new Set(bids.map(digestOfBid))
    expect(makeAward(tender, DOMAIN, bids, all, 0, closesAt)).toEqual({
      ok: false,
      reason: 'auction.no_valid_bids',
    })
    expect(makeAward(tender, DOMAIN, [], new Set(), 0, closesAt)).toEqual({
      ok: false,
      reason: 'auction.no_valid_bids',
    })
  })

  it('gives each award one window, cut short at the horizon, between the close and the horizon', () => {
    expect(award([], 0, horizon - 60n).expiresAt).toBe(horizon)
    expect(award([], 0, horizon - AUCTION_AWARD_WINDOW).expiresAt).toBe(horizon)
    for (const at of [closesAt - 1n, horizon]) {
      expect(makeAward(tender, DOMAIN, bids, new Set(), 0, at)).toEqual({
        ok: false,
        reason: 'message.invalid',
      })
    }
  })

  it('makes the first award and two fallbacks, and no more', () => {
    for (const round of [-1, 3, 1.5]) {
      expect(makeAward(tender, DOMAIN, bids, new Set(), round, closesAt)).toEqual({
        ok: false,
        reason: 'message.invalid',
      })
    }
  })
})

describe('replaying an award', () => {
  const first = award()

  it('passes the award the bids make, and a fallback after it', () => {
    expect(awardProblem(tender, DOMAIN, bids, first, null)).toBeNull()
    const fallback = award([digestOfBid(b)], 1, first.expiresAt)
    expect(awardProblem(tender, DOMAIN, bids, fallback, first)).toBeNull()
    // A winner's decline or a refused reserve passes the auction on at once.
    const atOnce = award([digestOfBid(b)], 1, closesAt + 1n)
    expect(awardProblem(tender, DOMAIN, [c, b, a], atOnce, first)).toBeNull()
  })

  it('refuses an award that states anything the notice and the winning bid do not', () => {
    const changes: Partial<AuctionAward>[] = [
      { unitPrice: dollars(39) },
      { quantity: 7 },
      { buyerKey: keyOf(99) },
      { buyer: 'biz_other' },
      { supplier: 'biz_a' },
      { clearingOffer: id('another version') },
      { bidHash: digestOfBid(a) },
      { expiresAt: first.expiresAt + 1n },
      { noticeHash: id('another notice') },
    ]
    for (const change of changes) {
      expect(
        awardProblem(tender, DOMAIN, bids, { ...first, ...change }, null),
        JSON.stringify(toWire(change)),
      ).toBe('auction.award_mismatch')
    }
  })

  it('refuses an award past a bid it does not list, or that lists one it never reached', () => {
    // Awarding to the second-best bid needs the best one listed as passed over.
    const skipped = { ...award([digestOfBid(b)]), passedOver: [] }
    expect(awardProblem(tender, DOMAIN, bids, skipped, null)).toBe('auction.award_mismatch')
    const extra = { ...first, passedOver: [digestOfBid(c)] }
    expect(awardProblem(tender, DOMAIN, bids, extra, null)).toBe('auction.award_mismatch')
    const unknown = { ...first, passedOver: [id('no such bid')] }
    expect(awardProblem(tender, DOMAIN, bids, unknown, null)).toBe('auction.award_mismatch')
    const last = award([digestOfBid(a), digestOfBid(b)], 1, closesAt + 1n)
    const reordered = { ...last, passedOver: [digestOfBid(a), digestOfBid(b)] }
    expect(awardProblem(tender, DOMAIN, bids, reordered, first)).toBe('auction.award_mismatch')
  })

  it('refuses an award whose bids leave out its winner, or hold one no notice could take', () => {
    expect(awardProblem(tender, DOMAIN, [a, c], first, null)).toBe('auction.award_mismatch')
    const late = tenderBid('biz_d', dollars(30), closesAt)
    expect(awardProblem(tender, DOMAIN, [...bids, late], first, null)).toBe('auction.closed')
  })

  it('takes a fallback only after the award before it, passing over all that award did and its winner', () => {
    const fallback = award([digestOfBid(b)], 1, closesAt + 60n)
    expect(awardProblem(tender, DOMAIN, bids, fallback, null)).toBe('auction.award_mismatch')
    expect(awardProblem(tender, DOMAIN, bids, first, first)).toBe('auction.award_mismatch')
    const early = award([digestOfBid(b)], 1, closesAt)
    const later = { ...first, awardedAt: closesAt + 5n, expiresAt: closesAt + 5n + 600n }
    expect(awardProblem(tender, DOMAIN, bids, early, later)).toBe('auction.award_mismatch')
    // A second round that passes over something else than the first award's winner.
    const sideways = award([digestOfBid(b), digestOfBid(a)], 2, closesAt + 120n)
    const second = award([digestOfBid(c)], 1, closesAt + 60n)
    expect(awardProblem(tender, DOMAIN, bids, second, first)).toBe('auction.award_mismatch')
    expect(
      awardProblem(tender, DOMAIN, bids, sideways, award([digestOfBid(b)], 1, closesAt + 60n)),
    ).toBeNull()
  })
})

describe('the signed form of an award', () => {
  const first = award()

  it("hashes one way, pinned so a change to the signed fields can't pass unseen", () => {
    expect(digestOf(auctionAwardTypedData(first, DOMAIN))).toBe(awardDigest(first, DOMAIN))
    expect(
      awardDigest(
        { ...first, noticeHash: id('n'), bidHash: id('b'), clearingOffer: id('o') },
        DOMAIN,
      ),
    ).toBe('0xa16efee14c913e7809c6c8ef41e169e66d5c7ef7173b2c4528e7cb93262e8f7e')
  })

  it('refuses a value the signed form cannot carry or would carry two ways', () => {
    const changes: Partial<AuctionAward>[] = [
      { round: 3 },
      { round: -1 },
      { quantity: 0 },
      { unitPrice: 0n },
      { buyerKey: '0x00000000000000000000000000000000000000AB' },
      { passedOver: [id('x'), id('x')] },
      { passedOver: Array.from({ length: AUCTION_BIDS_MAX + 1 }, (_, i) => id(`bid-${i}`)) },
      { expiresAt: first.awardedAt },
      { buyer: '' },
      { noticeHash: '0x12' },
    ]
    for (const change of changes) {
      expect(auctionAwardProblem({ ...first, ...change }), JSON.stringify(toWire(change))).toBe(
        'message.invalid',
      )
    }
    expect(auctionAwardProblem({ ...first, note: 'x' } as never)).toBe('message.invalid')
  })

  it('reads back what was written, and refuses another version or an unknown field', () => {
    const envelope = (message: unknown, change: Record<string, unknown> = {}) =>
      toWire({
        type: 'AuctionAward',
        schemaVersion: '1',
        chainId: CHAIN_ID,
        lock: LOCK,
        message,
        signature: '0x01',
        ...change,
      })
    const expected = { chainId: CHAIN_ID, lock: LOCK }
    const read = parseAuctionAward(envelope(first), expected)
    expect(read.ok && read.value.message).toEqual(first)
    expect(parseAuctionAward(envelope(first, { schemaVersion: '2' }), expected)).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
    expect(parseAuctionAward(envelope({ ...first, reason: 'x' }), expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
    expect(parseAuctionAward(envelope({ ...first, round: 4 }), expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })
})
