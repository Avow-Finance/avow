import { describe, expect, it } from 'vitest'
import { momentWords, nearMomentWords, utcOffsetOf, zoneWords } from './time-words.js'

const at = (iso: string) => BigInt(Date.parse(iso) / 1000)

describe('a moment in words', () => {
  it("reads an exact time's offset, and nothing from a time with none", () => {
    expect(utcOffsetOf('2026-12-11T17:00:00+09:00')).toBe(540)
    expect(utcOffsetOf('2026-12-11T17:00:00-03:30')).toBe(-210)
    expect(utcOffsetOf('2026-12-11T08:00:00.000Z')).toBe(0)
    expect(utcOffsetOf('2026-12-11T17:00:00')).toBeNull()
    expect(utcOffsetOf('2026-12-11T17:00:00+19:00')).toBeNull()
  })

  it('names the zone as a person reads it', () => {
    expect(zoneWords(0)).toBe('UTC')
    expect(zoneWords(540)).toBe('UTC+9')
    expect(zoneWords(330)).toBe('UTC+5:30')
    expect(zoneWords(-210)).toBe('UTC-3:30')
  })

  it("says a moment in the person's time, with no milliseconds", () => {
    const friday = at('2026-12-11T08:00:00Z')
    expect(momentWords(friday, 540)).toBe('Fri 11 Dec, 5:00 pm (UTC+9)')
    expect(momentWords(friday)).toBe('Fri 11 Dec, 8:00 am (UTC)')
    expect(momentWords(at('2026-12-10T04:07:25.000Z'))).toBe('Thu 10 Dec, 4:07 am (UTC)')
    expect(momentWords(at('2026-12-10T12:30:00Z'))).toBe('Thu 10 Dec, 12:30 pm (UTC)')
    expect(momentWords(at('2026-12-10T00:05:00Z'))).toBe('Thu 10 Dec, 12:05 am (UTC)')
  })

  it("says the last second of a day as that day's end, and the same moment elsewhere as it is", () => {
    const end = at('2026-12-12T23:59:59Z')
    expect(momentWords(end)).toBe('the end of Sat 12 Dec (UTC)')
    // A mandate that ends with the UTC day still ends at that moment in Japan.
    expect(momentWords(end, 540)).toBe('Sun 13 Dec, 8:59 am (UTC+9)')
  })

  it("names the zone of a moment near now, since the clock may change before the want's day", () => {
    // New York shows 12:10 pm then, and the want's day after the change gave UTC-4.
    const now = at('2027-03-13T17:00:00Z')
    expect(nearMomentWords(at('2027-03-13T17:10:00Z'), now, -240)).toBe('1:10 pm today (UTC-4)')
    expect(nearMomentWords(at('2027-03-14T21:00:00Z'), now, -240)).toBe('5:00 pm tomorrow (UTC-4)')
    expect(nearMomentWords(at('2027-03-19T21:00:00Z'), now)).toBe('9:00 pm on Fri 19 Mar (UTC)')
  })
})
