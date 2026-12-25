import { dollars, type RailState } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { BusinessBookingRecord } from '../sandbox/business-bookings.js'
import { cancellationStanding } from '../sandbox/cancellation.js'
import { offsetsOf } from '../sandbox/time-words.js'
import { type BusinessAsked, businessReport } from './business-report.js'
import { businessNamer } from './business-words.js'
import type { Allowance } from './commitments-allowance.js'

/** Fri 25 Dec 2026, 3:00 pm in Tokyo. */
const at = (iso: string) => BigInt(Date.parse(iso) / 1000)
const NOW = at('2026-12-25T06:00:00Z')
const CLAUDE = { key: `0x${'a1'.repeat(20)}`, name: 'Claude Desktop' } as const
const CURSOR = { key: `0x${'c2'.repeat(20)}`, name: 'Cursor' } as const
const OPEN: Allowance = {
  at: 'open',
  until: at('2027-01-01T00:00:00Z'),
  atOnce: 500,
  left: 120,
  dailyLeft: null,
  oneTimeLeft: null,
  period: null,
  asksFirst: false,
}
let made = 0
function booking(
  agent: BusinessBookingRecord['agent'],
  item: string,
  due: bigint,
  o: { state?: RailState | 'none' | 'unread'; free?: bigint; held?: number; late?: boolean } = {},
): BusinessBookingRecord {
  made += 1
  const { state = 'accepted', free = NOW - 60n, held = 40 } = o
  const read = state !== 'none' && state !== 'unread'
  return {
    commitmentId: `0x${made.toString(16).padStart(64, '0')}`,
    agent,
    supplier: 'sandbox-dana',
    state,
    acceptBy: read ? NOW + 300n : null,
    reported: read ? false : null,
    held: state === 'unread' ? null : read ? held : 0,
    releaseDate: read ? due + 86_400n : null,
    cancellation: read
      ? cancellationStanding(
          {
            state,
            hasReport: false,
            amount: dollars(held),
            freeCancelBy: free,
            chargeDeadline: due + 3600n,
            releaseDate: due + 86_400n,
            contestWindow: 600n,
            charges: [],
          },
          NOW,
        )
      : null,
    bought: read
      ? { said: `1 unit of "${item}"`, name: item, quantity: 1, due, dueIs: 'delivery' }
      : null,
    lateCancellation: o.late ? { seen: 'cancelled', at: NOW - 5n, from: 'avow' } : { seen: 'none' },
  }
}
const answer = (
  bookings: BusinessBookingRecord[],
  read: { more?: boolean; unlisted?: number | null } = {},
  o: Partial<BusinessAsked> = {},
) => {
  const told = businessReport({
    read: { seen: 'all', bookings, more: false, unlisted: 0, ...read },
    allowance: OPEN,
    now: NOW,
    offsetAt: offsetsOf('Asia/Tokyo'),
    clockFrom: 'call',
    named: businessNamer(new Map([['sandbox-dana', 'Dana Compute (test business)']])),
    after: null,
    ...o,
  })
  return {
    ...told,
    ...(told.structured as unknown as {
      answers: Record<'committed' | 'dueTomorrow' | 'cancelFree' | 'heldAndLeft', string>
      commitments: Record<string, unknown>[]
      next: string | null
      more: number
    }),
  }
}
const five = () => [
  booking(CLAUDE, 'Test H100 hour', at('2026-12-26T08:00:00Z')),
  booking(CURSOR, 'Test courier', at('2026-12-26T00:00:00Z'), { free: at('2026-12-25T09:15:00Z') }),
  booking(CLAUDE, 'Test GPU slot', at('2026-12-28T08:00:00Z'), {
    free: at('2026-12-27T09:15:00Z'),
  }),
  booking(CLAUDE, 'Test image', at('2026-12-29T08:00:00Z')),
  booking(CURSOR, 'Test ping', at('2026-12-30T08:00:00Z')),
]
const words = (s: string) => s.split(/\s+/).length

describe("what all of a person's agents committed them to", () => {
  it('answers the four questions for two agents with five bookings', () => {
    expect(answer(five()).answers).toEqual({
      committed:
        '2 agents have committed you to 5 open bookings, 3 by "Claude Desktop" and 2 by "Cursor". The next due is 1 unit of "Test courier" from "Cursor", Sat 26 Dec, 9:00 am (UTC+9).',
      dueTomorrow:
        '2 bookings are due tomorrow, Sat 26 Dec (UTC+9), 1 unit of "Test courier" from "Cursor" by 9:00 am and 1 unit of "Test H100 hour" from "Claude Desktop" by 5:00 pm.',
      cancelFree:
        'You can still cancel 2 bookings free. The first is 1 unit of "Test courier" from "Cursor", until Fri 25 Dec, 6:15 pm (UTC+9). You do that in Avow\'s console.',
      heldAndLeft:
        "Your lock holds $200 for your agents' bookings. This agent can reserve up to $120 more. I can't see what your other agents have left.",
    })
  })

  it('says nothing is open only when everything was read and accounted for', () => {
    expect(answer([]).answers.committed).toBe('Nothing your agents booked is still open.')
    const doubts: [Parameters<typeof answer>[0], Parameters<typeof answer>[1], string][] = [
      [
        [booking(CURSOR, 'A', NOW, { state: 'unread' })],
        { unlisted: null },
        "I don't know where 1 more stands.",
      ],
      [[], { more: true, unlisted: null }, "There are more I couldn't read."],
      [[], { unlisted: 40 }, "Your lock holds $40 more that I can't account for."],
      [[], { unlisted: null }, "I couldn't check this against your lock."],
    ]
    for (const [records, read, why] of doubts) {
      const { answers } = answer(records, read)
      for (const said of [answers.committed, answers.dueTomorrow, answers.cancelFree]) {
        expect(said).not.toMatch(/^Nothing/)
        expect(said).toContain(why)
      }
    }
    // The held answer never says nothing, or gives a figure, for a check that failed.
    const failed = [
      answer([], { unlisted: null }),
      answer([booking(CURSOR, 'A', NOW)], { unlisted: null }),
      answer([booking(CURSOR, 'A', NOW, { state: 'unread' })], { unlisted: null }),
      answer([booking(CURSOR, 'A', NOW)], { more: true, unlisted: null }),
    ]
    for (const { answers, structured } of failed) {
      expect(answers.heldAndLeft).toMatch(/^I couldn't read how much your lock holds/)
      expect(answers.heldAndLeft).not.toMatch(/nothing for|\$40/)
      expect(structured).toMatchObject({ held: { amount: null } })
    }
    expect(answer([], { unlisted: 40 }).answers.heldAndLeft).toMatch(
      /^Your lock holds \$40 that I can't account for\./,
    )
    expect(answer([]).answers.heldAndLeft).toMatch(/^Your lock holds nothing for your agents/)
  })

  it('says it covers every agent only when it read the whole list', () => {
    expect(answer(five()).text).toContain('This covers every agent of your business')
    const cut = answer(five(), { more: true, unlisted: null })
    expect(cut.text).toContain('This covers some of what every agent')
    expect(cut.text).not.toContain('This covers every agent')
  })

  it('tells apart two agents that go by one name, and names one with none by its key', () => {
    const again = { key: `0x${'d4'.repeat(20)}`, name: 'Cursor' } as const
    const none = { key: `0x${'e5'.repeat(20)}`, name: null } as const
    const { text } = answer([
      booking(CURSOR, 'A', NOW + 9n),
      booking(again, 'B', NOW + 9n),
      booking(none, 'C', NOW + 9n),
    ])
    expect(text).toContain('booked by "Cursor" (key ending c2c2)')
    expect(text).toContain('booked by "Cursor" (key ending d4d4)')
    expect(text).toContain('booked by the agent with the key ending e5e5')
  })

  it('leaves one cancelled late out of what is due, and says so', () => {
    const { answers, commitments } = answer([
      booking(CURSOR, 'A', at('2026-12-26T00:00:00Z'), { late: true }),
    ])
    expect(answers.dueTomorrow).toBe(
      'Nothing your agents booked is due tomorrow, Sat 26 Dec (UTC+9). Avow recorded 1 cancelled late.',
    )
    expect(commitments[0]).toMatchObject({ cancelledLate: 'yes', open: true })
  })

  it('carries no price and no reason, and lists ten at a time', () => {
    const many = Array.from({ length: 13 }, (_, i) => booking(CURSOR, `Item ${i}`, NOW + 9n))
    const first = answer(many)
    expect(JSON.stringify(first.structured)).not.toMatch(/price|why|chosen|reason/i)
    expect(first).toMatchObject({ more: 3 })
    const rest = answer(many, {}, { after: first.next })
    expect([...first.commitments, ...rest.commitments]).toHaveLength(13)
    expect(rest.next).toBeNull()
    expect(() => answer(many, {}, { after: 'x' })).toThrow(RangeError)
  })

  it('stays under 40 words whatever was read', () => {
    const long = { key: CURSOR.key, name: 'A name of many words that runs on and on for a while' }
    const item = 'A very long name of an item '.repeat(6).trim()
    const due = at('2026-12-26T00:00:00Z')
    const kinds = [
      () => booking(long, item, due),
      () => booking(CLAUDE, item, due, { free: NOW + 60n }),
      () => booking(CLAUDE, 'Short', due, { late: true }),
      () => booking(long, 'Short', due, { state: 'reserved' }),
      () => booking(CURSOR, 'Short', due, { state: 'charge_pending' }),
      () => booking(CLAUDE, 'Short', due, { state: 'unread' }),
      () => booking(CLAUDE, 'Short', due, { state: 'released' }),
      () => ({ ...booking(CLAUDE, 'Short', due), bought: null }),
    ]
    for (let mix = 0; mix < 2 ** kinds.length; mix++) {
      const records = kinds.flatMap((k, i) => (mix & (1 << i) ? [k(), k()] : []))
      const lost = records.some((r) => r.state === 'unread')
      const reads = lost
        ? [{ unlisted: null }, { more: true, unlisted: null }]
        : [{}, { unlisted: 40 }, { unlisted: null }, { more: true, unlisted: null }]
      for (const read of reads) {
        for (const [q, said] of Object.entries(answer(records, read).answers)) {
          expect(words(said), `${q}: ${said}`).toBeLessThan(40)
        }
      }
    }
  })
})
