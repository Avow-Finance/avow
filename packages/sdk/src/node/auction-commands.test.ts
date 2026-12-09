import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import type { AuctionOutcome } from '../sandbox/auction-reading.js'
import { AuctionRefusal, BidderCooldown, type SandboxAuctions } from '../sandbox/auctions.js'
import {
  auctionCommand,
  bidCommand,
  readAuctionArgs,
  readBidArgs,
  readTenderArgs,
  tenderCommand,
} from './auction-commands.js'
import { AWARD_ORDER_LATER, outcomeSentence } from './auction-words.js'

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
    expect(() => readBidArgs([HASH, '--price', '1', '--offer', OFFER])).toThrow('--price')
    expect(() => readBidArgs(['nope'])).toThrow("notice's digest")
    expect(() => readBidArgs([HASH, '--price', '1.234'])).toThrow('dollars')
  })
})

function io(auctions: Partial<SandboxAuctions>) {
  const printed: string[] = []
  const failed: string[] = []
  return {
    printed,
    failed,
    io: {
      auctions: async () => auctions as SandboxAuctions,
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

    const cooling = io({
      bid: async () => {
        throw new BidderCooldown(NOW + 3600n)
      },
    })
    await bidCommand([HASH, '--price', '40'], cooling.io)
    expect(cooling.failed[0]).toMatch(/takes bids from this key again/)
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

  it('hands the award to the agent it names, and says ordering comes later', () => {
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
    expect(said).toContain(AWARD_ORDER_LATER)
    expect(said).toContain('An award approves nothing')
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
