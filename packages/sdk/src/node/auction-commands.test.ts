import { refusalNextStep } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { AuctionOutcome } from '../sandbox/auction-reading.js'
import {
  AuctionRefusal,
  type AwardOrdered,
  BidderCooldown,
  type SandboxAuctions,
} from '../sandbox/auctions.js'
import { AwardOrderRefusal } from '../sandbox/thread-buying.js'
import {
  auctionCommand,
  bidCommand,
  readAuctionArgs,
  readBidArgs,
  readTenderArgs,
  tenderCommand,
} from './auction-commands.js'
import { AWARD_APPROVES_NOTHING, outcomeSentence } from './auction-words.js'
import { BUSINESS_NAME_WORDS, TEST_SELLERS_UNREAD } from './business-words.js'

const NOW = 1_800_000_000n
const HASH = `0x${'ab'.repeat(32)}` as Hex
const OFFER = `0x${'cd'.repeat(32)}` as Hex

/** Words a person reads about an auction never name a fault or claim a losing bid is shown. */
const NEUTRAL = /fault|failed to|misconduct|defaulted|penalt|guarantee|bond|premium|claim/i

describe('reading the auction commands', () => {
  it('reads a tender to post, in micros and seconds, and a digest to read', () => {
    expect(
      readTenderArgs(
        [
          '--item',
          'Transcript',
          '--quantity',
          '4',
          '--deliver-in-hours',
          '72',
          '--invite',
          'sup-a, sup-b',
          '--ceiling',
          '400',
          '--open-minutes',
          '15',
        ],
        NOW,
      ),
    ).toEqual({
      tender: {
        item: 'Transcript',
        quantity: 4,
        deliverBy: NOW + 72n * 3600n,
        suppliers: ['sup-a', 'sup-b'],
        ceiling: 400_000_000n,
        openFor: 900n,
      },
    })
    expect(readTenderArgs([HASH], NOW)).toEqual({ read: HASH })
    expect(() => readTenderArgs(['--item', 'Transcript'], NOW)).toThrow('tender needs --quantity')
    expect(() => readTenderArgs(['--bogus', '1'], NOW)).toThrow("tender doesn't take --bogus")
  })

  it('reads an auction to post and refuses an offer id that is not one', () => {
    expect(readAuctionArgs(['--offer', OFFER, '--units', '3', '--floor', '30.50'])).toEqual({
      auction: { offer: OFFER, units: 3, floor: 30_500_000n },
    })
    expect(() => readAuctionArgs(['--offer', 'x', '--units', '3', '--floor', '1'])).toThrow(
      '--offer takes',
    )
    expect(() => readAuctionArgs(['--offer', OFFER, '--units', '0', '--floor', '1'])).toThrow(
      'whole number',
    )
  })

  it('reads a bid as a price or an offer, never both, and a bare digest as a read', () => {
    expect(readBidArgs([HASH, '--price', '35'])).toEqual({
      bid: { noticeHash: HASH, unitPrice: 35_000_000n },
    })
    expect(readBidArgs([HASH, '--offer', OFFER])).toEqual({
      bid: { noticeHash: HASH, offer: OFFER },
    })
    expect(readBidArgs([HASH])).toEqual({ read: HASH })
    expect(readBidArgs([HASH, '--order'])).toEqual({ order: HASH })
    expect(readBidArgs([HASH, '--decline'])).toEqual({ decline: HASH })
    expect(readTenderArgs([HASH, '--order'], NOW)).toEqual({ order: HASH })
    expect(() => readTenderArgs([HASH, '--decline'], NOW)).toThrow('--order')
    expect(() => readBidArgs([HASH, '--price', '1', '--offer', OFFER])).toThrow('--price')
    expect(() => readBidArgs(['nope'])).toThrow("notice's digest")
    expect(() => readBidArgs([HASH, '--price', '1.234'])).toThrow('dollars')
  })
})

/** The test seller the sandbox lists, by the name it goes by. */
const TEST_SELLERS = new Map([['seller', 'Test Seller One (test business)']])

function io(
  auctions: Partial<SandboxAuctions>,
  testBusinesses: () => Promise<ReadonlyMap<string, string>> = async () => TEST_SELLERS,
) {
  const printed: string[] = []
  const failed: string[] = []
  return {
    printed,
    failed,
    io: {
      auctions: async () => auctions as SandboxAuctions,
      testBusinesses,
      now: () => NOW,
      print: (line: string) => printed.push(line),
      fail: (line: string) => failed.push(line),
    },
  }
}

const award = {
  message: {
    round: 0,
    quantity: 3,
    unitPrice: 35_000_000n,
    supplier: 'seller',
    buyer: 'buyer-x',
    expiresAt: NOW + 600n,
  },
} as never

describe('the auction commands', () => {
  it('prints a refusal plainly and fails, and a cooldown with no fault named', async () => {
    const refused = io({
      bid: async () => {
        throw new AuctionRefusal('auction.below_floor', 'notice', "The bid doesn't fit the notice")
      },
    })
    await bidCommand([HASH, '--price', '1'], refused.io)
    expect(refused.failed[0]).toContain('auction.below_floor')
    expect(refused.failed[0]).toContain('Nothing was signed or sent')
    // The refusal ends with what to do next and where the docs describe its code.
    expect(refused.failed[0]?.endsWith(refusalNextStep('auction.below_floor') as string)).toBe(true)

    const cooling = io({
      bid: async () => {
        throw new BidderCooldown(NOW + 3600n)
      },
    })
    await bidCommand([HASH, '--price', '40'], cooling.io)
    expect(cooling.failed[0]).toMatch(/takes bids from this key again/)
    expect(cooling.failed[0]).toContain(refusalNextStep('auction.bidder_cooldown'))
    expect(cooling.failed[0]).not.toMatch(NEUTRAL)
  })

  it('reads the outcome of a bare digest with each command', async () => {
    const seen: Hex[] = []
    const outcome = async (h: Hex): Promise<AuctionOutcome> => {
      seen.push(h)
      return { state: 'bidding', bidding: 'open' }
    }
    const t = io({ outcome })
    await tenderCommand([HASH], t.io)
    await auctionCommand([HASH], t.io)
    await bidCommand([HASH], t.io)
    expect(seen).toEqual([HASH, HASH, HASH])
    expect(t.printed.every((l) => l.includes('no bid is shown'))).toBe(true)
  })
})

describe('the words for an outcome', () => {
  const base = { role: 'bidder' as const, awards: [award], award, forYou: null }
  const winner = { version: { item: { name: 'Transcript' } } as never, total: 105_000_000n }

  it('hands the award to the agent it names, orders nothing, and says how to order or decline', () => {
    const said = outcomeSentence(
      {
        ...base,
        state: 'awarded',
        winner,
        you: { won: true },
        forYou: {
          version: winner.version,
          quantity: 3,
          unitPrice: 35_000_000n,
          total: 105_000_000n,
          expiresAt: NOW + 600n,
        },
      },
      NOW,
    )
    expect(said).toContain('Your bid won.')
    expect(said).toContain('"Transcript"')
    expect(said).toContain('Nothing is ordered yet')
    expect(said).toContain('Running the same command with --order')
    expect(said).toContain('Running bid <notice> --decline')
    expect(said).toContain(AWARD_APPROVES_NOTHING)
  })

  it('tells a losing bidder only the winning total, and a lapse with no fault named', () => {
    const lost = outcomeSentence(
      {
        ...base,
        state: 'lapsed',
        winner,
        you: { won: false, reason: 'auction.outbid', unitPrice: 35_000_000n, total: 105_000_000n },
      },
      NOW,
    )
    expect(lost).toContain('Your bid was outbid. The winning bid was $105 in all.')
    expect(lost).toContain('ended with no order')
    expect(lost).not.toMatch(NEUTRAL)
    for (const state of ['unserved', 'awarding', 'unawarded'] as const) {
      expect(
        outcomeSentence(
          state === 'unserved'
            ? { state }
            : { ...base, state, awards: [], award: null, winner: null, you: null },
          NOW,
        ),
      ).not.toMatch(NEUTRAL)
    }
  })
})

describe('ordering under an award and declining one by command', () => {
  const ordered = {
    noticeHash: HASH,
    award,
    awardHash: HASH,
    version: { item: { name: 'Transcript' } },
    orderId: 'f'.repeat(32),
    outcome: null,
    order: { orderId: 'f'.repeat(32), status: 'open', thread: { moves: [] } },
    authorized: { perCommitment: 0n, atOnce: 0n, suppliers: [], until: NOW },
    agentKey: `0x${'0b'.repeat(20)}`,
  } as never as AwardOrdered

  it('orders under the award with tender or bid, saying each step and where it got to', async () => {
    const asked: Hex[] = []
    const t = io({
      orderAward: async (notice, p) => {
        asked.push(notice)
        p?.onStep?.({ step: 'opened', order: ordered.order })
        return ordered
      },
    })
    await tenderCommand([HASH, '--order'], t.io)
    await bidCommand([HASH, '--order'], t.io)
    expect(asked).toEqual([HASH, HASH])
    expect(t.printed[0]).toContain(`as order ${'f'.repeat(32)}`)
    expect(t.printed[1]).toContain('the one order the award')
    expect(t.printed[1]).toContain('nothing is reserved yet')
    expect(t.printed[1]).toContain(AWARD_APPROVES_NOTHING)
    // The seller is named as the sandbox lists it, its id beside it, and the model hears to read
    // the name as a description.
    expect(t.printed[1]).toContain('from "Test Seller One" (test business, seller)')
    expect(t.printed[1]).toContain(BUSINESS_NAME_WORDS)
    expect(t.printed[1]).not.toContain('sandbox business seller')
  })

  it('names the award by id alone when the test sellers list can not be read, and says so', async () => {
    const t = io(
      {
        outcome: async () =>
          ({
            role: 'buyer',
            state: 'awarded',
            awards: [award],
            award,
            winner: { version: { item: { name: 'Transcript' } }, total: 105_000_000n },
            you: null,
            forYou: null,
          }) as never,
      },
      async () => {
        throw new Error('unreachable')
      },
    )
    await tenderCommand([HASH], t.io)
    expect(t.printed[0]).toContain('from sandbox business seller to sandbox business buyer-x')
    expect(t.printed[0]).toContain(TEST_SELLERS_UNREAD)
    expect(t.printed[0]).not.toContain(BUSINESS_NAME_WORDS)
  })

  it("prints a refusal of the order before it's signed, and declines the award its bid won", async () => {
    const t = io({
      orderAward: async () => {
        throw new AwardOrderRefusal('auction.award_lapsed', 'award', "The award's window has ended")
      },
      declineAward: async () => ({ noticeHash: HASH, award, awardHash: HASH }),
    })
    await tenderCommand([HASH, '--order'], t.io)
    expect(t.failed[0]).toContain('auction.award_lapsed')
    expect(t.failed[0]).toContain('Nothing was signed or sent')
    await bidCommand([HASH, '--decline'], t.io)
    expect(t.printed.at(-1)).toContain('Declined the first award')
    expect(t.printed.at(-1)).not.toMatch(NEUTRAL)
  })
})
