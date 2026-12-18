import { describe, expect, it } from 'vitest'
import type { Want } from './want.js'
import {
  askedNumbers,
  plainPlural,
  readAskedQuantity,
  timeUnitOf,
  wantReading,
} from './want-reading.js'

const SENTENCE = '8 H100s for 24 hours by Friday, no more than $400'

/** Fri 18 Dec 2026, 11:59 pm in Japan, as the founder's agent read "by Friday". */
const FRIDAY_JST = BigInt(Date.parse('2026-12-18T23:59:00+09:00') / 1000)

const want = (what: string, quantity: number): Want => ({
  what,
  quantity,
  deliverBy: FRIDAY_JST,
  maxTotal: 400_000_000n,
  offsetMinutes: 540,
})

const minutesOf = (words: string) => askedNumbers(words).durations.map((d) => d.minutes)

const passes = (what: string, quantity: number, words: string) =>
  'split' in readAskedQuantity({ what, quantity }, words)

describe('askedNumbers', () => {
  it('reads the count and the length of use, and sets the money aside', () => {
    expect(askedNumbers(SENTENCE)).toEqual({
      counts: [8],
      durations: [{ minutes: 1440, words: '24 hours' }],
    })
  })

  it('reads lengths written every common way', () => {
    expect(minutesOf('8 GPUs for 24h')).toEqual([1440])
    expect(minutesOf('8 GPUs for a day')).toEqual([1440])
    expect(minutesOf('8 GPUs for half a day')).toEqual([720])
    expect(minutesOf('8 GPUs for 1.5 days')).toEqual([2160])
    expect(minutesOf('24 hours of 8 H100s')).toEqual([1440])
    expect(minutesOf('8 x H100 × 2 weeks')).toEqual([20_160])
    expect(minutesOf('two A100s for an hour')).toEqual([60])
    expect(askedNumbers('eight H100s for the next 24 hours').counts).toEqual([8])
  })

  it('reads a hyphened length as part of the thing bought, never a length of use', () => {
    expect(minutesOf('one 30-minute call with a consultant')).toEqual([])
    expect(minutesOf('a 24-hour run on 8 H100s')).toEqual([])
  })

  it('reads a deadline as no length of use', () => {
    expect(minutesOf('3 transcripts within 24 hours')).toEqual([])
    expect(minutesOf('3 transcripts in 2 days')).toEqual([])
    expect(minutesOf('3 transcripts delivered 2 days from now')).toEqual([])
    expect(minutesOf('3 transcripts, 48 hours notice')).toEqual([])
    expect(minutesOf('one GPU hour per day')).toEqual([])
    // The deadline's number counts nothing either.
    expect(askedNumbers('3 transcripts within 24 hours').counts).toEqual([3])
  })

  it('sets aside money, clock times, dates and percentages', () => {
    const read = askedNumbers(
      '2 GPUs by 5pm on 18 Dec 2026, or Dec 19 at 17:30, ¥50,000 max, 400 USD, 10% off, the 3rd',
    )
    expect(read).toEqual({ counts: [2], durations: [] })
    expect(askedNumbers('by 2026-12-18T23:59:00+09:00 or 12/19').counts).toEqual([])
  })

  it('never reads the digits of a model name as a count', () => {
    expect(askedNumbers('8 H100s and A100s').counts).toEqual([8])
    expect(askedNumbers('8xH100').counts).toEqual([8])
  })
})

describe('timeUnitOf', () => {
  it('reads the unit of time what ends in, and none for a bare model name', () => {
    expect(timeUnitOf('H100 hour')).toBe(60)
    expect(timeUnitOf('GPU-hour')).toBe(60)
    expect(timeUnitOf('H100 hours')).toBe(60)
    expect(timeUnitOf('A100 day')).toBe(1440)
    expect(timeUnitOf('H100')).toBeNull()
    expect(timeUnitOf('transcript')).toBeNull()
    // A word that merely ends in the letters of a unit names none.
    expect(timeUnitOf('Thursday')).toBeNull()
  })
})

describe('readAskedQuantity', () => {
  it("refuses the founder's run, 8 for 24 hours booked as 8 of a bare model name", () => {
    const read = readAskedQuantity({ what: 'H100', quantity: 8 }, SENTENCE)
    expect(read).toMatchObject({ problem: { code: 'want.unit_missing' } })
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.detail).toContain('24 hours')
    expect(read.problem.detail).toContain('H100 hour')
    expect(read.problem.detail).toContain('192')
    expect(read.problem.detail).toContain('Nothing was booked or sent.')
  })

  it('refuses 8 H100 hours for 8 H100s for 24 hours, and says the 192 it meant', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 8 }, SENTENCE)
    expect(read).toMatchObject({ problem: { code: 'want.quantity_unaccounted' } })
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.detail).toContain('8 for 24 hours is 8 × 24 hours = 192 H100 hours.')
  })

  it('takes 192 H100 hours and splits it as 8 × 24', () => {
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, SENTENCE)).toEqual({
      split: { count: 8, length: 24, unit: 60 },
    })
  })

  it('counts a length in days against a unit of hours, and against a unit of days', () => {
    expect(passes('H100 hour', 384, '8 H100s for 2 days')).toBe(true)
    expect(passes('H100 day', 16, '8 H100s for 2 days')).toBe(true)
    expect(passes('H100 day', 8, '8 H100s for 2 days')).toBe(false)
  })

  it('takes any whole number of lengths when the words hold no count', () => {
    expect(passes('H100 hour', 24, 'an H100 for 24 hours')).toBe(true)
    expect(passes('H100 hour', 48, 'H100s for 24 hours')).toBe(true)
    expect(passes('H100 hour', 30, 'H100s for 24 hours')).toBe(false)
  })

  it('takes a product of counts, such as 2 nodes of 8', () => {
    expect(passes('H100 hour', 384, '2 nodes of 8 H100s for 24 hours')).toBe(true)
    expect(passes('H100', 16, '2 nodes of 8 H100s')).toBe(true)
  })

  it('reads a count with no length as the quantity, or one of them', () => {
    expect(passes('transcript', 3, '3 transcripts within 24 hours, under $20')).toBe(true)
    expect(passes('transcript', 2, '3 transcripts within 24 hours, under $20')).toBe(false)
    // A number it can't tell from a count only adds a way through.
    expect(passes('transcript', 3, '3 transcripts, no more than 400')).toBe(true)
  })

  it('passes words with no number at all, since there is nothing to check', () => {
    expect(passes('H100 hour', 5, 'some H100 time by Friday')).toBe(true)
  })
})

describe('plainPlural', () => {
  it('adds a plain s and guesses at no other plural', () => {
    expect(plainPlural(192, 'H100 hour')).toBe('192 H100 hours')
    expect(plainPlural(1, 'H100 hour')).toBe('1 H100 hour')
    expect(plainPlural(3, 'batch')).toBeNull()
    expect(plainPlural(3, 'H100 hours')).toBeNull()
    expect(plainPlural(3, 'pony')).toBeNull()
  })
})

describe('wantReading', () => {
  it("says the founder's want back in one line, with the split, the deadline and the most", () => {
    const w = want('H100 hour', 192)
    const read = readAskedQuantity(w, SENTENCE)
    if (!('split' in read)) throw new Error('expected a split')
    expect(wantReading(w, read.split)).toBe(
      '8 H100s × 24 hours = 192 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
  })

  it('says the units alone with no split, and quotes what a plain s would get wrong', () => {
    expect(wantReading(want('transcript', 3), null)).toBe(
      '3 transcripts, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('GPU batch', 2), null)).toMatch(/^2 × .GPU batch., by /)
  })
})
