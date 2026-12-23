import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { type BookedHead, bookedHeadLines } from './booked-report.js'

const TINDERBROOK = `sandbox-${'b2'.repeat(20)}`
const head: BookedHead = {
  reserved: dollars(192),
  seller: 'Tinderbrook Compute (test business)',
  sellerId: TINDERBROOK,
  acceptance: 'awaited',
  receipt: 'https://try.testnet.avow.finance/#receipt=x',
  stop: 'https://console-testnet.avow.finance/#agent-0x0000000000000000000000000000000000000a6e',
  authorized: {
    perCommitment: dollars(200),
    atOnce: dollars(200),
    suppliers: [TINDERBROOK],
    // Sat 16 Jan 2027, 9:00 am UTC.
    until: 1_800_090_000n,
  },
}
const limits = (h: Partial<BookedHead['authorized']>) =>
  bookedHeadLines({ ...head, authorized: { ...head.authorized, ...h } })[3]

describe("the limits a booking's report states", () => {
  it('says what the agent can hold at once, with whom and until when, as the mandate states it', () => {
    expect(limits({})).toBe(
      'This agent can hold at most $200 at once, only with Tinderbrook Compute (test business), until Sat 16 Jan, 9:00 am (UTC).',
    )
  })

  it('names the cap for one commitment apart when it is lower than the cap at once', () => {
    expect(limits({ perCommitment: dollars(100) })).toMatch(
      /^This agent can hold at most \$100 for one commitment and \$200 at once, /,
    )
  })

  it('counts the other suppliers the mandate names, and says when it names none', () => {
    expect(limits({ suppliers: [TINDERBROOK, 'sandbox-a', 'sandbox-b'] })).toContain(
      'with Tinderbrook Compute (test business) and 2 other suppliers its mandate names,',
    )
    expect(limits({ suppliers: [] })).toContain('with any supplier its mandate allows,')
  })

  it('names no daily limit and no total, since the mandate states neither', () => {
    expect(bookedHeadLines(head).join(' ')).not.toMatch(/in total|a day|daily|\$1,000/)
  })
})
