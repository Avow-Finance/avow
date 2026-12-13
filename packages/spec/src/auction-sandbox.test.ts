import { type Hex, hashTypedData } from 'viem'
import { describe, expect, it } from 'vitest'
import { noticeDigest, tenderNoticeTypedData } from './auction-notice.js'
import {
  parseAuctionRead,
  parseAwardDeclined,
  parseBidderCooldown,
  parseBidReceipt,
  parsePostedNoticeAnswer,
  parseSignedNotice,
  parseTenderInvites,
  postedOf,
  type SignedNotice,
  signedByPoster,
  signedNoticeDigest,
  TENDER_INVITES_LISTED_MAX,
} from './auction-sandbox.js'
import { timestampTypedData } from './eip712.js'
import { REASON_CODES } from './reasons.js'
import { SANDBOX_PATHS } from './sandbox.js'
import { CHAIN_ID, DOMAIN, demoTender, id, LOCK, newKey } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(toWire(v)))

async function signedTender(): Promise<Extract<SignedNotice, { kind: 'tender' }>> {
  const key = newKey()
  const message = demoTender(key.address)
  const signature = await key.sign({ hash: hashTypedData(tenderNoticeTypedData(message, DOMAIN)) })
  return {
    kind: 'tender',
    notice: {
      type: 'TenderNotice',
      schemaVersion: MESSAGE_VERSIONS.TenderNotice,
      chainId: CHAIN_ID,
      lock: LOCK,
      message,
      signature,
    },
    spec: null,
  }
}

async function receiptFor(bidHash: Hex) {
  const key = newKey()
  const message = { requestHash: bidHash, receivedAt: 1_800_000_000n }
  return {
    type: 'Timestamp' as const,
    schemaVersion: MESSAGE_VERSIONS.Timestamp,
    chainId: CHAIN_ID,
    lock: LOCK,
    message,
    signature: await key.sign({ hash: hashTypedData(timestampTypedData(message, DOMAIN)) }),
  }
}

describe('a notice as the sandbox carries it', () => {
  it('reads back as it was signed, under the digest its poster signed', async () => {
    const signed = await signedTender()
    const read = parseSignedNotice(wire(signed), { chainId: CHAIN_ID })
    expect(read).toEqual({ ok: true, value: signed })
    expect(signedByPoster(signed)).toBe(true)
    expect(signedNoticeDigest(signed)).toBe(noticeDigest(postedOf(signed), DOMAIN))
  })

  it('is refused on another chain, with another kind, or signed by another key', async () => {
    const signed = await signedTender()
    expect(parseSignedNotice(wire(signed), { chainId: 1 }).ok).toBe(false)
    expect(
      parseSignedNotice({ ...(wire(signed) as object), kind: 'auction' }, { chainId: CHAIN_ID }).ok,
    ).toBe(false)
    const other = await signedTender()
    expect(
      signedByPoster({
        ...signed,
        notice: { ...signed.notice, signature: other.notice.signature },
      }),
    ).toBe(false)
  })

  it("is Avow's answer to a post only when it's exactly the notice sent", async () => {
    const signed = await signedTender()
    const noticeHash = signedNoticeDigest(signed)
    expect(parsePostedNoticeAnswer(wire({ noticeHash, notice: signed }), signed).ok).toBe(true)
    const other = await signedTender()
    expect(parsePostedNoticeAnswer(wire({ noticeHash, notice: other }), signed).ok).toBe(false)
    expect(parsePostedNoticeAnswer(wire({ noticeHash: id('x'), notice: signed }), signed).ok).toBe(
      false,
    )
  })
})

describe("Avow's receipt for a bid", () => {
  it('names the bid it receipts under the notice domain, and nothing else', async () => {
    const bidHash = id('bid')
    const receipt = await receiptFor(bidHash)
    expect(parseBidReceipt(wire({ bidHash, receipt }), { domain: DOMAIN, bidHash }).ok).toBe(true)
    expect(
      parseBidReceipt(wire({ bidHash, receipt }), { domain: DOMAIN, bidHash: id('other') }).ok,
    ).toBe(false)
    const elsewhere = { ...DOMAIN, verifyingContract: `0x${'99'.repeat(20)}` as const }
    expect(parseBidReceipt(wire({ bidHash, receipt }), { domain: elsewhere, bidHash }).ok).toBe(
      false,
    )
  })
})

describe("Avow's answer to a read", () => {
  it('reads the notice asked for, with an outcome left undefined where none is served', async () => {
    const signed = await signedTender()
    const noticeHash = signedNoticeDigest(signed)
    const bare = { noticeHash, notice: signed, bidding: 'open', ownBid: null }
    const read = parseAuctionRead(wire(bare), { chainId: CHAIN_ID, noticeHash })
    expect(read).toMatchObject({ ok: true, value: { bidding: 'open', ownBid: null } })
    expect(read.ok && read.value.outcome).toBeUndefined()
    const withNull = parseAuctionRead(wire({ ...bare, outcome: null }), {
      chainId: CHAIN_ID,
      noticeHash,
    })
    expect(withNull.ok && withNull.value.outcome).toBeNull()
    expect(parseAuctionRead(wire(bare), { chainId: CHAIN_ID, noticeHash: id('other') }).ok).toBe(
      false,
    )
  })

  it('reads an outcome and refuses one in a state it does not know', async () => {
    const signed = await signedTender()
    const noticeHash = signedNoticeDigest(signed)
    const bidHash = id('bid')
    const ownBid = { bidHash, receipt: await receiptFor(bidHash) }
    const outcome = {
      state: 'unawarded',
      awards: [],
      receipts: [{ bidHash, receivedAt: 1_800_000_000n }],
      winning: null,
      bids: null,
    }
    const answer = { noticeHash, notice: signed, bidding: 'closed', ownBid, outcome }
    const read = parseAuctionRead(wire(answer), { chainId: CHAIN_ID, noticeHash })
    expect(read).toMatchObject({
      ok: true,
      value: { outcome: { state: 'unawarded' }, ownBid: { bidHash } },
    })
    const odd = { ...answer, outcome: { ...outcome, state: 'forfeited' } }
    expect(parseAuctionRead(wire(odd), { chainId: CHAIN_ID, noticeHash }).ok).toBe(false)
  })
})

describe('the auction refusals the sandbox answers', () => {
  it('reads when a cooling key takes bids again, and nothing from any other refusal', () => {
    const body = {
      error: { reason: 'auction.bidder_cooldown', retryAt: '1800086400', message: 'm' },
    }
    expect(parseBidderCooldown(body)).toBe(1_800_086_400n)
    expect(parseBidderCooldown({ error: { reason: 'auction.closed', message: 'm' } })).toBeNull()
  })

  it('names each reason with a sentence of its own', () => {
    for (const reason of [
      'auction.unknown',
      'auction.registered_after_notice',
      'auction.bidder_cooldown',
      'auction.notice_taken',
    ] as const) {
      expect(REASON_CODES[reason].length).toBeGreaterThan(20)
    }
  })

  it("puts a notice's path only on a lower-case digest", () => {
    const hash = id('n')
    expect(SANDBOX_PATHS.auctionNotice(hash)).toBe(`/v1/sandbox/auctions/notices/${hash}`)
    expect(() => SANDBOX_PATHS.auctionNotice(hash.toUpperCase())).toThrow()
  })
})

describe('the open tenders that invite a business', () => {
  const invite = (n: string, over: Record<string, unknown> = {}) => ({
    noticeHash: id(n),
    item: 'H100 hour',
    quantity: 8,
    deliverBy: '1800259200',
    closesAt: '1800001800',
    ...over,
  })

  it('reads each tender with only what a bidder needs to choose it', () => {
    const read = parseTenderInvites({ tenders: [invite('a'), invite('b')] })
    expect(read).toEqual({
      ok: true,
      value: [
        {
          noticeHash: id('a'),
          item: 'H100 hour',
          quantity: 8,
          deliverBy: 1_800_259_200n,
          closesAt: 1_800_001_800n,
        },
        expect.objectContaining({ noticeHash: id('b') }),
      ],
    })
    expect(parseTenderInvites({ tenders: [] })).toEqual({ ok: true, value: [] })
  })

  it('refuses another invitee, a bid, the buyer or any field it does not name', () => {
    for (const extra of [
      { suppliers: ['sandbox-other'] },
      { bids: [] },
      { buyer: 'sandbox-buyer' },
      { ceiling: '1' },
    ]) {
      expect(parseTenderInvites({ tenders: [invite('a', extra)] }).ok).toBe(false)
    }
    expect(parseTenderInvites({ tenders: [], more: true }).ok).toBe(false)
  })

  it("holds the item and quantity to a tender's own rules, and lists a digest once", () => {
    for (const bad of [
      { item: 'two\nlines' },
      { item: 'x'.repeat(500) },
      { quantity: 0 },
      { quantity: 1.5 },
      { noticeHash: '0x12' },
      { closesAt: -1 },
    ]) {
      expect(parseTenderInvites({ tenders: [invite('a', bad)] }), JSON.stringify(bad)).toEqual({
        ok: false,
        reason: 'message.invalid',
      })
    }
    expect(parseTenderInvites({ tenders: [invite('a'), invite('a')] }).ok).toBe(false)
  })

  it('takes no more than the most one read lists', () => {
    const many = Array.from({ length: TENDER_INVITES_LISTED_MAX + 1 }, (_, i) => invite(`n${i}`))
    expect(parseTenderInvites({ tenders: many }).ok).toBe(false)
    expect(parseTenderInvites({ tenders: many.slice(1) }).ok).toBe(true)
  })

  it('has a path of its own beside the other auction routes', () => {
    expect(SANDBOX_PATHS.auctionInvites).toBe('/v1/sandbox/auctions/invites')
  })
})

describe("Avow's answer to an award's winner declining it", () => {
  const awardHash = `0x${'ab'.repeat(32)}` as Hex

  it('names the award declined and says it ended as declined', () => {
    expect(parseAwardDeclined({ awardHash, end: 'declined' }, awardHash)).toEqual({
      ok: true,
      value: { awardHash, end: 'declined' },
    })
    const upper = `0x${'AB'.repeat(32)}` as Hex
    expect(parseAwardDeclined({ awardHash: upper, end: 'declined' }, upper).ok).toBe(true)
  })

  it('refuses another award, another end or any field it does not name', () => {
    const other = `0x${'cd'.repeat(32)}`
    expect(parseAwardDeclined({ awardHash: other, end: 'declined' }, awardHash).ok).toBe(false)
    expect(parseAwardDeclined({ awardHash, end: 'lapsed' }, awardHash).ok).toBe(false)
    expect(parseAwardDeclined({ awardHash, end: 'declined', next: 1 }, awardHash).ok).toBe(false)
  })

  it('has a path of its own beside the other auction routes', () => {
    expect(SANDBOX_PATHS.auctionDeclines).toBe('/v1/sandbox/auctions/declines')
  })
})
