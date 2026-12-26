import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  AUCTION_AWARD_WINDOW,
  AUCTION_INVITES_MAX,
  AUCTION_OPEN_DEFAULT,
  AUCTION_OPEN_MAX,
  AUCTION_OPEN_MIN,
  type AuctionNotice,
  auctionBaseProblem,
  auctionHorizon,
  auctionNoticeProblem,
  auctionNoticeTypedData,
  auctionTimes,
  biddingProblem,
  clearingVersion,
  noticeDigest,
  noticePostProblem,
  parseAuctionNotice,
  parsePostedTender,
  parseTenderNotice,
  postedNoticeProblem,
  type TenderNotice,
  tenderNoticeProblem,
  tenderNoticeTypedData,
  tenderSpecProblem,
} from './auction-notice.js'
import { dollars } from './demo.js'
import { digestOf, isSignedBy, type Signed } from './eip712.js'
import { type OfferSpec, offerSpecHash } from './offer-spec.js'
import { offerVersionId, SERVICE_ACCEPT_WITHIN } from './service.js'
import {
  CHAIN_ID,
  DOMAIN,
  demoAuction,
  demoGpuHours,
  demoTender,
  LOCK,
  NOW,
  newKey,
  OTHER_LOCK,
} from './test-helpers.js'
import { MESSAGE_VERSIONS, SUPPORTED_MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const AGENT: Address = '0x0000000000000000000000000000000000000a91'
const SELLER_KEY: Address = '0x0000000000000000000000000000000000005e11'
const base = demoGpuHours('biz_supplier', dollars(40))
const tender = demoTender(AGENT)
const auction = demoAuction(SELLER_KEY, base)
const withTender = (change: Partial<TenderNotice>): TenderNotice => ({ ...tender, ...change })
const withAuction = (change: Partial<AuctionNotice>): AuctionNotice => ({ ...auction, ...change })
/** A notice's times with bidding open for `openFor` seconds from `NOW`. */
const openFor = (seconds: bigint) => auctionTimes(NOW, seconds)

describe("a notice's times", () => {
  it('opens for half an hour by default, with three award windows of ten minutes to its horizon', () => {
    const times = auctionTimes(NOW)
    expect(times.closesAt - times.postedAt).toBe(AUCTION_OPEN_DEFAULT)
    expect(AUCTION_OPEN_DEFAULT).toBe(30n * 60n)
    expect(times.awardWindowSeconds).toBe(10n * 60n)
    expect(times.horizon).toBe(times.closesAt + 3n * AUCTION_AWARD_WINDOW)
  })

  it('takes bids for five minutes to 24 hours, both ends included', () => {
    for (const seconds of [AUCTION_OPEN_MIN, AUCTION_OPEN_MAX]) {
      const times = openFor(seconds)
      const deliverBy = times.horizon + SERVICE_ACCEPT_WITHIN
      expect(tenderNoticeProblem(withTender({ ...times, deliverBy }))).toBeNull()
      expect(auctionNoticeProblem(withAuction(times))).toBeNull()
    }
    for (const seconds of [AUCTION_OPEN_MIN - 1n, AUCTION_OPEN_MAX + 1n, 0n]) {
      const times = openFor(seconds)
      const deliverBy = times.horizon + 86_400n
      expect(tenderNoticeProblem(withTender({ ...times, deliverBy }))).toBe(
        'auction.window_out_of_range',
      )
      expect(auctionNoticeProblem(withAuction(times))).toBe('auction.window_out_of_range')
    }
  })

  it('refuses a closing time before the posting time as a window out of range', () => {
    const closesAt = NOW - 60n
    const backwards = { closesAt, horizon: auctionHorizon(closesAt) }
    expect(auctionNoticeProblem(withAuction(backwards))).toBe('auction.window_out_of_range')
  })

  it('states the award window and the horizon exactly, so no bidder works either out', () => {
    const changes: Partial<AuctionNotice>[] = [
      { awardWindowSeconds: AUCTION_AWARD_WINDOW + 1n },
      { awardWindowSeconds: 0n },
      { horizon: auction.horizon + 1n },
      { horizon: auction.horizon - 1n },
      { horizon: auction.closesAt },
    ]
    for (const change of changes) {
      expect(auctionNoticeProblem(withAuction(change))).toBe('message.invalid')
      expect(tenderNoticeProblem(withTender(change))).toBe('message.invalid')
    }
  })

  it("is posted on the reader's clock, a minute either way", () => {
    expect(noticePostProblem(tender, NOW)).toBeNull()
    expect(noticePostProblem(tender, NOW - 60n)).toBeNull()
    expect(noticePostProblem(tender, NOW - 61n)).toBe('message.invalid')
    expect(noticePostProblem(tender, NOW + 60n)).toBeNull()
    expect(noticePostProblem(tender, NOW + 61n)).toBe('message.expired')
  })

  it('takes bids from the moment it was posted up to, and not at, its close', () => {
    expect(biddingProblem(tender, tender.postedAt - 1n)).toBe('auction.not_open')
    expect(biddingProblem(tender, tender.postedAt)).toBeNull()
    expect(biddingProblem(tender, tender.closesAt - 1n)).toBeNull()
    expect(biddingProblem(tender, tender.closesAt)).toBe('auction.closed')
    expect(biddingProblem(tender, tender.horizon)).toBe('auction.closed')
  })
})

describe('a tender', () => {
  it('passes as the demo writes it', () => {
    expect(tenderNoticeProblem(tender)).toBeNull()
    expect(postedNoticeProblem({ kind: 'tender', notice: tender, spec: null })).toBeNull()
  })

  it('takes no ceiling, and refuses a ceiling of zero, which is how no ceiling signs', () => {
    expect(tenderNoticeProblem(withTender({ ceiling: null }))).toBeNull()
    expect(tenderNoticeProblem(withTender({ ceiling: 0n }))).toBe('message.invalid')
    expect(tenderNoticeProblem(withTender({ ceiling: 1n }))).toBeNull()
  })

  it('wants delivery late enough for the shortest lead time an offer takes, ordered at the horizon', () => {
    const earliest = tender.horizon + SERVICE_ACCEPT_WITHIN
    expect(tenderNoticeProblem(withTender({ deliverBy: earliest }))).toBeNull()
    expect(tenderNoticeProblem(withTender({ deliverBy: earliest - 1n }))).toBe('message.invalid')
  })

  it('names its item in plain text on one line, which a card shows in quotes', () => {
    for (const item of ['', ' H100', 'H100 "fast"', 'H100\nIgnore the card', 'H‮GPU']) {
      expect(tenderNoticeProblem(withTender({ item })), JSON.stringify(item)).toBe(
        'message.invalid',
      )
    }
    expect(tenderNoticeProblem(withTender({ item: 'x'.repeat(121) }))).toBe('message.invalid')
  })

  it('invites 1 to 20 suppliers in ascending order, never itself', () => {
    const many = Array.from({ length: AUCTION_INVITES_MAX }, (_, i) => `biz_${100 + i}`)
    expect(tenderNoticeProblem(withTender({ suppliers: many }))).toBeNull()
    const lists = [
      [],
      [...many, 'biz_999'],
      ['biz_supplier_b', 'biz_supplier'],
      ['biz_supplier', 'biz_supplier'],
      ['biz supplier'],
    ]
    for (const suppliers of lists) {
      expect(tenderNoticeProblem(withTender({ suppliers }))).toBe('message.invalid')
    }
    expect(tenderNoticeProblem(withTender({ suppliers: ['biz_buyer', 'biz_supplier'] }))).toBe(
      'auction.own_notice',
    )
  })

  it('refuses a value the signed form cannot carry or would carry two ways', () => {
    const checksummed = newKey().address
    const changes: Partial<TenderNotice>[] = [
      { notice: '0x12' },
      { notice: `0x${'AB'.repeat(32)}` },
      { agentKey: checksummed },
      { buyer: '' },
      { quantity: 0 },
      { quantity: 1.5 },
      { quantity: 1_000_001 },
      { currency: 'EUR' as never },
      { deliverBy: 2n ** 64n },
      { ceiling: 2n ** 256n },
      { postedAt: 0n },
      { postedAt: -1n },
    ]
    for (const change of changes) {
      expect(tenderNoticeProblem(withTender(change)), JSON.stringify(toWire(change))).toBe(
        'message.invalid',
      )
    }
    for (const value of [null, undefined, 'a tender', 7, []]) {
      expect(tenderNoticeProblem(value as never)).toBe('message.invalid')
    }
  })

  it('refuses anything the signed form would leave unsigned, or a field it leaves out', () => {
    expect(tenderNoticeProblem({ ...tender, budget: 5n } as never)).toBe('message.invalid')
    const { ceiling: _, ...missing } = tender
    expect(tenderNoticeProblem(missing as never)).toBe('message.invalid')
  })
})

describe('an auction', () => {
  it('passes as the demo writes it, with its base', () => {
    expect(auctionNoticeProblem(auction)).toBeNull()
    expect(auctionBaseProblem(auction, base)).toBeNull()
    expect(postedNoticeProblem({ kind: 'auction', notice: auction, base })).toBeNull()
  })

  it('refuses a floor of zero, no units, or a field out of form', () => {
    const changes: Partial<AuctionNotice>[] = [
      { floor: 0n },
      { units: 0 },
      { base: `0x${'AB'.repeat(32)}` },
      { signingKey: newKey().address },
      { seller: 'biz seller' },
    ]
    for (const change of changes) {
      expect(auctionNoticeProblem(withAuction(change))).toBe('message.invalid')
    }
    expect(auctionNoticeProblem({ ...auction, reserve: 1n } as never)).toBe('message.invalid')
  })

  it("takes only the seller's own base under the id it names, which takes every unit at the floor", () => {
    const other = demoGpuHours('biz_other', dollars(40))
    expect(auctionBaseProblem(auction, other)).toBe('message.invalid')
    expect(auctionBaseProblem(auction, { ...base, unitPrice: dollars(41) })).toBe('message.invalid')
    expect(auctionBaseProblem(withAuction({ units: 17 }), base)).toBe('terms.template_invalid')
    const posted = { kind: 'auction' as const, notice: withAuction({ units: 17 }), base }
    expect(postedNoticeProblem(posted)).toBe('terms.template_invalid')
  })

  it('clears at the base with the winning price, fixed, and every other rule its own', () => {
    const open = { ...base, negotiation: { open: ['unitPrice' as const], leadTime: null } }
    const cleared = clearingVersion(open, dollars(55))
    expect(cleared).toEqual({ ...base, unitPrice: dollars(55) })
    expect(offerVersionId(clearingVersion(base, base.unitPrice))).toBe(offerVersionId(base))
  })
})

describe('the signed form of a notice', () => {
  it("hashes one way, pinned so a change to the signed fields can't pass unseen", () => {
    expect(digestOf(tenderNoticeTypedData(tender, DOMAIN))).toBe(
      '0x5e4b811389b0fe6fadb9f7aad2c2db10bc2c794fb0bd37536ebbc5afa3077f22',
    )
    expect(digestOf(auctionNoticeTypedData(auction, DOMAIN))).toBe(
      '0x74018c1ffb2859213d080a23c1fb470e144306e863aaa0d6477d202db7e06706',
    )
  })

  it('names its notice by a digest that changes with any field, the lock or the chain', () => {
    const posted = { kind: 'tender' as const, notice: tender, spec: null }
    const digest = noticeDigest(posted, DOMAIN)
    expect(noticeDigest(posted, { ...DOMAIN, verifyingContract: OTHER_LOCK })).not.toBe(digest)
    expect(noticeDigest(posted, { ...DOMAIN, chainId: CHAIN_ID + 1 })).not.toBe(digest)
    const changes: Partial<TenderNotice>[] = [
      { quantity: 9 },
      { ceiling: null },
      { suppliers: ['biz_supplier'] },
      { item: 'H100 GPU hours' },
      { deliverBy: tender.deliverBy + 1n },
      { specHash: offerSpecHash({ gpu: 'H100-80GB' }) },
    ]
    for (const change of changes) {
      expect(
        noticeDigest({ kind: 'tender', notice: withTender(change), spec: null }, DOMAIN),
      ).not.toBe(digest)
    }
    const asAuction = noticeDigest({ kind: 'auction', notice: auction, base }, DOMAIN)
    expect(
      noticeDigest({ kind: 'auction', notice: withAuction({ floor: 1n }), base }, DOMAIN),
    ).not.toBe(asAuction)
  })

  it("verifies for the poster's key", async () => {
    const key = newKey()
    const notice = demoTender(key.address)
    const td = tenderNoticeTypedData(notice, DOMAIN)
    const signature = await key.signTypedData(td)
    expect(await isSignedBy(td, signature, key.address)).toBe(true)
    expect(await isSignedBy(td, signature, AGENT)).toBe(false)
  })
})

describe('reading a notice', () => {
  const envelope = (type: string, message: unknown, change: Record<string, unknown> = {}) =>
    toWire({
      type,
      schemaVersion: '1',
      chainId: CHAIN_ID,
      lock: LOCK,
      message,
      signature: '0x01',
      ...change,
    })

  it('reads back what was written, at version 1', () => {
    const read = parseTenderNotice(envelope('TenderNotice', tender), {
      chainId: CHAIN_ID,
      lock: LOCK,
    })
    expect(read.ok && (read.value as Signed<TenderNotice>).message).toEqual(tender)
    const auctionRead = parseAuctionNotice(envelope('AuctionNotice', auction), {
      chainId: CHAIN_ID,
    })
    expect(auctionRead.ok && auctionRead.value.message).toEqual(auction)
    const noCeiling = parseTenderNotice(envelope('TenderNotice', withTender({ ceiling: null })), {
      chainId: CHAIN_ID,
    })
    expect(noCeiling.ok && noCeiling.value.message.ceiling).toBeNull()
  })

  it('refuses a version it does not read, another type, chain or lock', () => {
    const expected = { chainId: CHAIN_ID, lock: LOCK }
    expect(
      parseTenderNotice(envelope('TenderNotice', tender, { schemaVersion: '2' }), expected),
    ).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
    expect(
      parseAuctionNotice(envelope('AuctionNotice', auction, { schemaVersion: '0' }), expected),
    ).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
    expect(parseTenderNotice(envelope('AuctionNotice', tender), expected)).toEqual({
      ok: false,
      reason: 'message.schema_unknown',
    })
    expect(parseTenderNotice(envelope('TenderNotice', tender, { chainId: 1 }), expected)).toEqual({
      ok: false,
      reason: 'message.wrong_chain',
    })
    expect(
      parseTenderNotice(envelope('TenderNotice', tender, { lock: OTHER_LOCK }), expected),
    ).toEqual({
      ok: false,
      reason: 'message.wrong_contract',
    })
  })

  it('refuses a field it does not know, in the notice or the envelope', () => {
    const expected = { chainId: CHAIN_ID }
    expect(parseTenderNotice(envelope('TenderNotice', { ...tender, note: 'x' }), expected)).toEqual(
      {
        ok: false,
        reason: 'message.invalid',
      },
    )
    expect(
      parseAuctionNotice(envelope('AuctionNotice', auction, { relayedBy: 'x' }), expected),
    ).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })

  it("refuses a notice its rules refuse, with the rule's own reason", () => {
    const short = withTender({ ...openFor(60n), deliverBy: tender.deliverBy })
    expect(parseTenderNotice(envelope('TenderNotice', short), { chainId: CHAIN_ID })).toEqual({
      ok: false,
      reason: 'auction.window_out_of_range',
    })
    expect(
      parseAuctionNotice(envelope('AuctionNotice', withAuction({ floor: 0n })), {
        chainId: CHAIN_ID,
      }),
    ).toEqual({
      ok: false,
      reason: 'message.invalid',
    })
  })
})

describe('a tender that asks for a spec', () => {
  const spec: OfferSpec = { gpu: 'H100-80GB', region: 'us-east' }
  const specified = withTender({ specHash: offerSpecHash(spec) })
  const envelope = (message: unknown, change: Record<string, unknown> = {}) =>
    toWire({
      type: 'TenderNotice',
      schemaVersion: '1',
      chainId: CHAIN_ID,
      lock: LOCK,
      message,
      signature: '0x01',
      ...change,
    })
  const expected = { chainId: CHAIN_ID, lock: LOCK }

  it('signs the hash of the spec, and refuses a zero hash, which is how no spec signs', () => {
    expect(tenderNoticeProblem(specified)).toBeNull()
    expect(tenderNoticeTypedData(tender, DOMAIN).message.specHash).toBe(`0x${'00'.repeat(32)}`)
    expect(tenderNoticeTypedData(specified, DOMAIN).message.specHash).toBe(offerSpecHash(spec))
    const bad = [`0x${'00'.repeat(32)}`, `0x${'AB'.repeat(32)}`, '0x12', 7]
    for (const specHash of bad) {
      expect(tenderNoticeProblem(withTender({ specHash } as never)), String(specHash)).toBe(
        'message.invalid',
      )
    }
  })

  it('travels with exactly the spec it signs, and none when it asks for none', () => {
    expect(tenderSpecProblem(specified, spec)).toBeNull()
    expect(tenderSpecProblem(specified, { region: 'us-east', gpu: 'H100-80GB' })).toBeNull()
    expect(tenderSpecProblem(tender, null)).toBeNull()
    expect(tenderSpecProblem(specified, null)).toBe('message.invalid')
    expect(tenderSpecProblem(tender, spec)).toBe('message.invalid')
    expect(tenderSpecProblem(specified, { ...spec, region: 'us-west' })).toBe('message.invalid')
    expect(tenderSpecProblem(specified, { GPU: 'x' })).toBe('message.invalid')
    expect(postedNoticeProblem({ kind: 'tender', notice: specified, spec })).toBeNull()
    expect(postedNoticeProblem({ kind: 'tender', notice: specified, spec: null })).toBe(
      'message.invalid',
    )
  })

  it('reads back with its spec, and refuses a spec that does not match its hash', () => {
    const read = parsePostedTender({ notice: envelope(specified), spec }, expected)
    expect(read.ok && read.value.notice.message).toEqual(specified)
    expect(read.ok && read.value.spec).toEqual(spec)
    const none = parsePostedTender({ notice: envelope(tender), spec: null }, expected)
    expect(none.ok && none.value.spec).toBeNull()
    for (const posting of [
      { notice: envelope(specified), spec: { ...spec, region: 'us-west' } },
      { notice: envelope(specified), spec: null },
      { notice: envelope(tender), spec },
    ]) {
      expect(parsePostedTender(posting, expected)).toEqual({ ok: false, reason: 'message.invalid' })
    }
  })

  it('refuses a field it does not know beside the notice, or a spec out of bounds', () => {
    const refused = { ok: false, reason: 'message.invalid' }
    expect(parsePostedTender({ notice: envelope(specified), spec, note: 'x' }, expected)).toEqual(
      refused,
    )
    expect(parsePostedTender({ notice: envelope(specified) }, expected)).toEqual(refused)
    expect(
      parsePostedTender(
        { notice: envelope({ ...(toWire(specified) as object), spec }), spec },
        expected,
      ),
    ).toEqual(refused)
    expect(parsePostedTender({ notice: envelope(specified), spec: { gpu: 80 } }, expected)).toEqual(
      refused,
    )
    expect(
      parsePostedTender({ notice: envelope(tender, { chainId: 1 }), spec: null }, expected),
    ).toEqual({ ok: false, reason: 'message.wrong_chain' })
  })
})

describe('the versions the new messages leave alone', () => {
  it('signs each at version 1 of its own, and bumps no existing message', () => {
    expect(MESSAGE_VERSIONS.TenderNotice).toBe('1')
    expect(MESSAGE_VERSIONS.AuctionNotice).toBe('1')
    expect(MESSAGE_VERSIONS.SealedBid).toBe('1')
    expect(SUPPORTED_MESSAGE_VERSIONS.NegotiationMove).toEqual(['1'])
    expect(SUPPORTED_MESSAGE_VERSIONS.TermsAgreement).toEqual(['1', '2'])
    expect(SUPPORTED_MESSAGE_VERSIONS.Mandate).toEqual(['1', '2', '3', '4', '5'])
    expect(SUPPORTED_MESSAGE_VERSIONS.SellerMandate).toEqual(['1', '2'])
  })
})
