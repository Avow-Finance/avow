import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  BUSINESS_BOOKINGS_MAX,
  type BusinessBooking,
  parseBusinessBookings,
} from './business-bookings.js'
import { testnetDemoTerms } from './demo.js'
import { discloseSection, termsHash } from './terms.js'
import { ARBITER, id, newKey, START } from './test-helpers.js'
import { toWire } from './wire.js'

const SALT = `0x${'44'.repeat(32)}` as Hex
const terms = testnetDemoTerms(START, ARBITER)
const key = newKey().address.toLowerCase() as Hex

const booking = (n: string, change: Partial<BusinessBooking> = {}): BusinessBooking => ({
  commitmentId: id(n),
  termsHash: termsHash(terms, SALT),
  fundedBy: key,
  agent: { key, name: 'Claude Desktop' },
  supplier: 'biz_supplier',
  approvalExpiry: START,
  subject: discloseSection(terms, SALT, 'subject'),
  cancelledAt: null,
  ...change,
})
const read = (bookings: unknown[], rest: object = { next: null }) =>
  parseBusinessBookings(JSON.parse(JSON.stringify(toWire({ bookings, ...rest }))))

describe("what all of a business's agents booked", () => {
  it('reads each booking, one with nothing to show and one cancelled late among them', () => {
    const bookings = [
      booking('a'),
      booking('b', { subject: null, agent: { key, name: null }, cancelledAt: START + 5n }),
    ]
    const next = { asOf: START, releaseDate: START + 9n, commitmentId: id('b') }
    expect(read(bookings, { next })).toEqual({ ok: true, value: { bookings, next } })
    expect(read([])).toEqual({ ok: true, value: { bookings: [], next: null } })
  })

  it('refuses the whole list when one booking is wrong, listed twice or carries more', () => {
    const wrong: unknown[] = [
      booking('a'),
      { ...booking('b'), price: 5n },
      { ...booking('b'), words: 'my want' },
      { ...booking('b'), subject: discloseSection(terms, SALT, 'consideration') },
      { ...booking('b'), subject: {} },
      { ...booking('b'), fundedBy: '0x12' },
      { ...booking('b'), agent: { key, name: 'two\nlines' } },
    ]
    for (const b of wrong) expect(read([booking('a'), b]).ok).toBe(false)
    expect(read([booking('a')], {}).ok).toBe(false)
    expect(read([booking('a')], { next: 'more' }).ok).toBe(false)
    const many = Array.from({ length: BUSINESS_BOOKINGS_MAX + 1 }, (_, i) => booking(`${i}`))
    expect(read(many).ok).toBe(false)
  })
})
