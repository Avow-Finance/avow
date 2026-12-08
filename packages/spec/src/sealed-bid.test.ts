import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  noticeDigest,
  noticeUnits,
  type PostedNotice,
  type TenderNotice,
} from './auction-notice.js'
import { dollars } from './demo.js'
import { digestOf, isSignedBy } from './eip712.js'
import { type OfferSpec, offerSpecHash } from './offer-spec.js'
import {
  bidDigest,
  bidParties,
  bidProblem,
  parseBidSubmission,
  parseSealedBid,
  type SealedBid,
  sealedBidProblem,
  sealedBidTypedData,
} from './sealed-bid.js'
import { offerVersionId, type ServiceOfferVersion } from './service.js'
import {
  CHAIN_ID,
  DOMAIN,
  demoAuction,
  demoGpuHours,
  demoTender,
  id,
  LOCK,
  newKey,
  OTHER_LOCK,
} from './test-helpers.js'
import { toWire } from './wire.js'

const AGENT: Address = '0x0000000000000000000000000000000000000a91'
const SUPPLIER_KEY: Address = '0x0000000000000000000000000000000000005e11'
const BUYER_KEY: Address = '0x0000000000000000000000000000000000000b02'

const tender: PostedNotice = { kind: 'tender', notice: demoTender(AGENT), spec: null }
const notice = tender.notice as TenderNotice
/** $40 an hour, so 8 hours come to $320, under the $400 ceiling. */
const offer = demoGpuHours('biz_supplier', dollars(40))
const tenderBid: SealedBid = {
  noticeHash: noticeDigest(tender, DOMAIN),
  bidder: 'biz_supplier',
  signer: SUPPLIER_KEY,
  offer: offerVersionId(offer),
  unitPrice: offer.unitPrice,
  salt: id('salt-1'),
  expiry: notice.horizon,
}

const base = demoGpuHours('biz_supplier', dollars(40))
const auction: PostedNotice = { kind: 'auction', notice: demoAuction(SUPPLIER_KEY, base), base }
const auctionBid: SealedBid = {
  noticeHash: noticeDigest(auction, DOMAIN),
  bidder: 'biz_buyer',
  signer: BUYER_KEY,
  offer: null,
  unitPrice: dollars(35),
  salt: id('salt-2'),
  expiry: auction.notice.horizon,
}

/** A tender bid on `version`, with the bid's id and price taken from it. */
const bidOn = (version: ServiceOfferVersion, change: Partial<SealedBid> = {}): SealedBid => ({
  ...tenderBid,
  offer: offerVersionId(version),
  unitPrice: version.unitPrice,
  ...change,
})
const onTender = (bid: SealedBid, version: ServiceOfferVersion | null = offer) =>
  bidProblem(tender, DOMAIN, bid, version)
const onAuction = (bid: SealedBid) => bidProblem(auction, DOMAIN, bid, null)

describe('a bid on its own', () => {
  it('passes as the tests write them', () => {
    expect(sealedBidProblem(tenderBid)).toBeNull()
    expect(sealedBidProblem(auctionBid)).toBeNull()
  })

  it('refuses a value the signed form cannot carry or would carry two ways', () => {
    const changes: Partial<SealedBid>[] = [
      { noticeHash: `0x${'00'.repeat(32)}` },
      { noticeHash: `0x${'AB'.repeat(32)}` },
      { salt: `0x${'00'.repeat(32)}` },
      { salt: '0x12' },
      // A bid on an auction names no offer as null, never as the zero hash it signs.
      { offer: `0x${'00'.repeat(32)}` },
      { signer: newKey().address },
      { bidder: '' },
      { bidder: 'biz supplier' },
      { unitPrice: 0n },
      { unitPrice: 2n ** 256n },
      { expiry: 0n },
      { expiry: 2n ** 64n },
    ]
    for (const change of changes) {
      expect(sealedBidProblem({ ...tenderBid, ...change }), JSON.stringify(toWire(change))).toBe(
        'message.invalid',
      )
    }
    expect(sealedBidProblem({ ...tenderBid, note: 'x' } as never)).toBe('message.invalid')
    const { salt: _, ...missing } = tenderBid
    expect(sealedBidProblem(missing as never)).toBe('message.invalid')
    for (const value of [null, undefined, 'a bid', 7]) {
      expect(sealedBidProblem(value as never)).toBe('message.invalid')
    }
  })
})

describe('a bid on a tender', () => {
  it("fits with the bidder's own fixed-price offer for the item, travelling whole", () => {
    expect(onTender(tenderBid)).toBeNull()
  })

  it('names the exact notice, under its lock and chain, and holds until its horizon exactly', () => {
    const otherLock = noticeDigest(tender, { ...DOMAIN, verifyingContract: OTHER_LOCK })
    const otherNotice = noticeDigest(
      { kind: 'tender', notice: { ...notice, quantity: 9 }, spec: null },
      DOMAIN,
    )
    const changes: Partial<SealedBid>[] = [
      { noticeHash: otherLock },
      { noticeHash: otherNotice },
      { expiry: notice.horizon - 1n },
      { expiry: notice.horizon + 1n },
      { expiry: notice.closesAt },
    ]
    for (const change of changes) {
      expect(onTender({ ...tenderBid, ...change })).toBe('auction.bid_mismatch')
    }
  })

  it('takes bids only from the suppliers invited, and never from the buyer', () => {
    const outsider = demoGpuHours('biz_outsider', dollars(40))
    expect(onTender(bidOn(outsider, { bidder: 'biz_outsider' }), outsider)).toBe(
      'auction.not_invited',
    )
    const own = demoGpuHours('biz_buyer', dollars(40))
    expect(onTender(bidOn(own, { bidder: 'biz_buyer' }), own)).toBe('auction.own_notice')
  })

  it("refuses an offer that isn't the bidder's own fixed-price version of the item and price", () => {
    const others: ServiceOfferVersion[] = [
      demoGpuHours('biz_supplier_b', dollars(40)),
      { ...offer, item: { ...offer.item, name: 'H100 GPU hours' } },
      { ...offer, negotiation: { open: ['unitPrice'], leadTime: null } },
      // A version that takes fewer units than the tender asks for in one order.
      { ...offer, rules: { ...offer.rules, maxPerBooking: 7 } },
    ]
    for (const other of others) expect(onTender(bidOn(other), other)).toBe('auction.bid_mismatch')
    // The bid restates its version's price and names it by its id.
    expect(onTender({ ...tenderBid, unitPrice: dollars(39) })).toBe('auction.bid_mismatch')
    expect(onTender({ ...tenderBid, offer: id('another version') })).toBe('auction.bid_mismatch')
    expect(onTender(tenderBid, null)).toBe('auction.bid_mismatch')
    expect(onTender({ ...tenderBid, offer: null })).toBe('auction.bid_mismatch')
  })

  it('delivers by the latest delivery when ordered at the horizon, to the second', () => {
    const latest = notice.deliverBy - notice.horizon
    const justInTime = { ...offer, rules: { ...offer.rules, leadTime: latest } }
    expect(onTender(bidOn(justInTime), justInTime)).toBeNull()
    const late = { ...offer, rules: { ...offer.rules, leadTime: latest + 1n } }
    expect(onTender(bidOn(late), late)).toBe('auction.bid_mismatch')
  })

  it('totals within the ceiling it shows, to the micro, or anything without one', () => {
    // 8 hours at $50 is the $400 ceiling.
    const atCeiling = demoGpuHours('biz_supplier', dollars(50))
    expect(onTender(bidOn(atCeiling), atCeiling)).toBeNull()
    const over = demoGpuHours('biz_supplier', dollars(50) + 1n)
    expect(onTender(bidOn(over), over)).toBe('auction.above_ceiling')
    const open: PostedNotice = { kind: 'tender', notice: { ...notice, ceiling: null }, spec: null }
    const bid = bidOn(over, { noticeHash: noticeDigest(open, DOMAIN) })
    expect(bidProblem(open, DOMAIN, bid, over)).toBeNull()
  })
})

describe('a bid on a tender that asks for a spec', () => {
  const spec: OfferSpec = { gpu: 'H100-80GB', region: 'us-east', tier: 'dedicated', sla: '99.9%' }
  const asking: PostedNotice = {
    kind: 'tender',
    notice: { ...notice, specHash: offerSpecHash(spec) },
    spec,
  }
  const onAsking = (version: ServiceOfferVersion) =>
    bidProblem(
      asking,
      DOMAIN,
      bidOn(version, { noticeHash: noticeDigest(asking, DOMAIN) }),
      version,
    )

  it('fits with an offer that carries exactly that spec, in any key order', () => {
    expect(onAsking({ ...offer, spec })).toBeNull()
    expect(
      onAsking({
        ...offer,
        spec: { sla: '99.9%', tier: 'dedicated', region: 'us-east', gpu: 'H100-80GB' },
      }),
    ).toBeNull()
  })

  it('refuses an offer without the spec, or with any key or value different', () => {
    const others: (OfferSpec | undefined)[] = [
      undefined,
      { ...spec, sla: '99.90%' },
      { ...spec, region: 'us-west' },
      { ...spec, zone: 'a' },
      { gpu: 'H100-80GB', region: 'us-east', tier: 'dedicated' },
    ]
    for (const other of others) {
      expect(onAsking({ ...offer, spec: other }), JSON.stringify(other)).toBe(
        'auction.bid_mismatch',
      )
    }
  })

  it('leaves a tender without a spec as it was, taking an offer with or without one', () => {
    expect(onTender(tenderBid)).toBeNull()
    const specified = { ...offer, spec }
    expect(onTender(bidOn(specified), specified)).toBeNull()
  })
})

describe('a bid on an auction', () => {
  it('fits with a unit price at or above the floor and no offer of its own', () => {
    expect(onAuction(auctionBid)).toBeNull()
    expect(onAuction({ ...auctionBid, unitPrice: auction.notice.floor })).toBeNull()
    expect(onAuction({ ...auctionBid, unitPrice: auction.notice.floor - 1n })).toBe(
      'auction.below_floor',
    )
  })

  it('refuses an offer beside it, a bid from the seller, or another notice', () => {
    expect(onAuction({ ...auctionBid, offer: offerVersionId(base) })).toBe('auction.bid_mismatch')
    expect(bidProblem(auction, DOMAIN, auctionBid, base)).toBe('auction.bid_mismatch')
    expect(onAuction({ ...auctionBid, bidder: 'biz_supplier' })).toBe('auction.own_notice')
    expect(onAuction({ ...auctionBid, noticeHash: tenderBid.noticeHash })).toBe(
      'auction.bid_mismatch',
    )
    expect(onAuction({ ...auctionBid, expiry: auction.notice.horizon + 1n })).toBe(
      'auction.bid_mismatch',
    )
  })

  it('refuses a malformed bid before anything about its notice', () => {
    expect(onAuction({ ...auctionBid, unitPrice: 0n })).toBe('message.invalid')
  })
})

describe('who buys and who supplies if a bid wins', () => {
  it("reads a tender's poster as the buyer and its bidder as the supplier", () => {
    expect(bidParties(tender, tenderBid)).toEqual({
      buyer: 'biz_buyer',
      buyerKey: notice.agentKey,
      supplier: 'biz_supplier',
      signingKey: SUPPLIER_KEY,
    })
    expect(noticeUnits(tender)).toBe(notice.quantity)
  })

  it("reads an auction's bidder as the buyer and its poster as the supplier", () => {
    expect(bidParties(auction, auctionBid)).toEqual({
      buyer: 'biz_buyer',
      buyerKey: BUYER_KEY,
      supplier: 'biz_supplier',
      signingKey: SUPPLIER_KEY.toLowerCase(),
    })
    expect(noticeUnits(auction)).toBe(4)
  })
})

describe('the signed form of a bid', () => {
  it("hashes one way, pinned so a change to the signed fields can't pass unseen", () => {
    expect(digestOf(sealedBidTypedData(auctionBid, DOMAIN))).toBe(
      '0x11755afed0e6891dc577cc61e6f90925fdba12317807cd2fa22aaf884df9594c',
    )
  })

  it('changes its digest with any field, the lock or the chain, so the salt hides its price', () => {
    const digest = bidDigest(tenderBid, DOMAIN)
    expect(bidDigest(tenderBid, { ...DOMAIN, verifyingContract: OTHER_LOCK })).not.toBe(digest)
    expect(bidDigest(tenderBid, { ...DOMAIN, chainId: CHAIN_ID + 1 })).not.toBe(digest)
    expect(bidDigest({ ...tenderBid, salt: id('salt-3') }, DOMAIN)).not.toBe(digest)
    expect(bidDigest({ ...tenderBid, unitPrice: 1n }, DOMAIN)).not.toBe(digest)
    expect(bidDigest({ ...tenderBid, offer: null }, DOMAIN)).not.toBe(digest)
  })

  it("verifies for the bidder's key", async () => {
    const key = newKey()
    const bid = { ...auctionBid, signer: key.address.toLowerCase() as Address }
    const td = sealedBidTypedData(bid, DOMAIN)
    const signature = await key.signTypedData(td)
    expect(await isSignedBy(td, signature, key.address)).toBe(true)
    expect(await isSignedBy(td, signature, BUYER_KEY)).toBe(false)
  })
})

describe('reading a bid', () => {
  const signed = (bid: unknown, change: Record<string, unknown> = {}) => ({
    type: 'SealedBid',
    schemaVersion: '1',
    chainId: CHAIN_ID,
    lock: LOCK,
    message: bid,
    signature: '0x01',
    ...change,
  })
  const expected = { chainId: CHAIN_ID, lock: LOCK }

  it('reads back what was written, with the offer beside a tender bid', () => {
    const read = parseSealedBid(toWire(signed(auctionBid)), expected)
    expect(read.ok && read.value.message).toEqual(auctionBid)
    const submission = parseBidSubmission(toWire({ bid: signed(tenderBid), offer }), expected)
    expect(submission.ok && submission.value.offer).toEqual(offer)
    expect(submission.ok && submission.value.bid.message).toEqual(tenderBid)
    const bare = parseBidSubmission(toWire({ bid: signed(auctionBid), offer: null }), expected)
    expect(bare.ok && bare.value.offer).toBeNull()
  })

  it('refuses a version it does not read, or a field it does not know', () => {
    expect(parseSealedBid(toWire(signed(auctionBid, { schemaVersion: '2' })), expected)).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
    expect(parseSealedBid(toWire(signed({ ...auctionBid, quantity: 4 })), expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
    const extra = toWire({ bid: signed(auctionBid), offer: null, note: 'x' })
    expect(parseBidSubmission(extra, expected)).toEqual({ ok: false, reason: 'message.invalid' })
    expect(parseBidSubmission(toWire({ offer: null }), expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })

  it('refuses a bid its rules refuse, and an offer its rules refuse', () => {
    const zero = toWire(signed({ ...auctionBid, unitPrice: 0n }))
    expect(parseSealedBid(zero, expected)).toEqual({ ok: false, reason: 'message.invalid' })
    const unsound = { ...offer, rules: { ...offer.rules, leadTime: 1n } }
    const withUnsound = toWire({ bid: signed(tenderBid), offer: unsound })
    expect(parseBidSubmission(withUnsound, expected)).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })
})
