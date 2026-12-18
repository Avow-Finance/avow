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

const minutesOf = (words: string) => askedNumbers(words).lengths.map((l) => l.minutes)
const kindsOf = (words: string) => askedNumbers(words).lengths.map((l) => l.kind)

/** `pass`, or the reason the check refuses with. */
type Verdict = 'pass' | 'want.unit_missing' | 'want.quantity_unaccounted'

const verdict = (words: string, what: string, quantity: number): Verdict => {
  const read = readAskedQuantity({ what, quantity }, words)
  return 'problem' in read ? read.problem.code : 'pass'
}

/**
 * Ways a person asks, each with the item and quantity an agent might send and what the check says.
 * A right reading passes and the misreading beside it is refused, except in the rows marked as a
 * known false refusal or a known miss, which pin where the heuristic is wrong on purpose.
 */
const PHRASINGS: [words: string, what: string, quantity: number, says: Verdict][] = [
  // The founder's run, and the same want read right.
  [SENTENCE, 'H100', 8, 'want.unit_missing'],
  [SENTENCE, 'H100 hour', 8, 'want.quantity_unaccounted'],
  [SENTENCE, 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours', 'H100 hour', 24, 'want.quantity_unaccounted'],
  // A count for a length, written other ways.
  ['8 GPUs for 24h', 'GPU hour', 192, 'pass'],
  ['8 GPUs for a day', 'GPU hour', 192, 'pass'],
  ['8 GPUs for a day', 'GPU hour', 8, 'want.quantity_unaccounted'],
  ['8 GPUs for half a day', 'GPU hour', 96, 'pass'],
  ['8 GPUs for 1.5 days', 'GPU hour', 288, 'pass'],
  ['8 x H100 × 2 weeks', 'H100 hour', 2688, 'pass'],
  ['8xH100 for 24 hours', 'H100 hour', 192, 'pass'],
  ['eight H100s for the next 24 hours', 'H100 hour', 192, 'pass'],
  ['sixteen H100s for twenty-four hours', 'H100 hour', 384, 'pass'],
  ['sixteen H100s for twenty-four hours', 'H100 hour', 16, 'want.quantity_unaccounted'],
  ['24 hours of 8 H100s', 'H100 hour', 192, 'pass'],
  ['192 H100 hours by Friday', 'H100 hour', 192, 'pass'],
  ['192 H100 hours (8 H100s for 24 hours) by Friday', 'H100 hour', 192, 'pass'],
  ['8 H100s for 90 minutes', 'H100 hour', 12, 'pass'],
  ['8 H100s for 2 days', 'H100 hour', 384, 'pass'],
  ['8 H100s for 2 days', 'H100 hour', 16, 'want.quantity_unaccounted'],
  ['8 H100s for 2 days', 'H100 day', 16, 'pass'],
  ['8 H100s for 2 days', 'H100 day', 8, 'want.quantity_unaccounted'],
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', 384, 'pass'],
  ['2x8 H100s for 24 hours', 'H100 hour', 384, 'pass'],
  ['an 8-GPU node for 24 hours', 'GPU hour', 192, 'pass'],
  // No count beside a length is a count of 1.
  ['an H100 for 24 hours', 'H100 hour', 24, 'pass'],
  ['an H100 for 24 hours', 'H100 hour', 192, 'want.quantity_unaccounted'],
  ['one H100 for 24 hours', 'H100 hour', 24, 'pass'],
  ['24 hours of H100 time', 'H100 hour', 24, 'pass'],
  ['an hour of H100 time', 'H100 hour', 1, 'pass'],
  ['an H100 for 24 hours, 80GB, max 400 total', 'H100 hour', 24, 'pass'],
  // Lengths that multiply.
  ['8 H100s for 2 hours a day for 5 days', 'H100 hour', 80, 'pass'],
  ['8 H100s for 2 hours a day for 5 days', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['3 files of 45 minutes each', 'transcription minute', 135, 'pass'],
  ['3 files of 45 minutes each', 'transcription minute', 3, 'want.quantity_unaccounted'],
  ['3 files of 45 minutes each', 'transcript', 3, 'pass'],
  ['4 hours of H100 time over 2 days', 'H100 hour', 4, 'pass'],
  // A length that describes the thing bought.
  ['a 30-minute call', 'consulting call', 1, 'pass'],
  ['a 30-minute consulting call by Friday', 'consulting call', 1, 'pass'],
  ['one 30-minute call with a consultant', 'consulting call', 1, 'pass'],
  ['a 30 minute call', 'call', 1, 'pass'],
  ['two 30-minute calls', 'consulting call', 2, 'pass'],
  ['two 30-minute calls', 'consulting call', 30, 'want.quantity_unaccounted'],
  ['a 24-hour run on 8 H100s', 'H100 hour', 192, 'pass'],
  ['a 24-hour run on 8 H100s', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['a 24 hour run on 8 H100s', 'H100 hour', 192, 'pass'],
  // Numbers in a model's name count nothing.
  ['an RTX 4090 for 10 hours', 'RTX 4090 hour', 10, 'pass'],
  ['an RTX 4090 for 10 hours', 'RTX 4090 hour', 4090, 'want.quantity_unaccounted'],
  ['2 RTX 4090s for 10 hours', 'RTX 4090 hour', 20, 'pass'],
  ['1M tokens of Llama 3 70B inference', 'Llama 3 70B token', 1_000_000, 'pass'],
  ['1M tokens of Llama 3 70B inference', 'Llama 3 70B 1M tokens', 1, 'pass'],
  ['3 million tokens of Claude 3.5 Sonnet', 'Claude token', 3_000_000, 'pass'],
  ['500k tokens of GPT 4', 'GPT 4 token', 500_000, 'pass'],
  ['a Zeta 9 for 10 hours', 'Zeta 9 hour', 10, 'pass'],
  ['8 A100 80GB for 3 hours', 'A100 hour', 24, 'pass'],
  ['4 H 100 cards for 6 hours', 'H100 hour', 24, 'pass'],
  // Deadlines, dates, clock times and money count nothing.
  ['3 transcripts within 24 hours, under $20', 'transcript', 3, 'pass'],
  ['3 transcripts within 24 hours, under $20', 'transcript', 2, 'want.quantity_unaccounted'],
  ['3 transcripts in 2 days', 'transcript', 3, 'pass'],
  ['3 transcripts, 48 hours notice', 'transcript', 3, 'pass'],
  ['3 transcripts with a 24-hour turnaround', 'transcript', 3, 'pass'],
  ['2 GPUs for 6 hours by 5pm on 18 Dec 2026, ¥50,000 max', 'GPU hour', 12, 'pass'],
  ['8 H100s for 24 hours at $2 an hour', 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours by 2026-12-18T23:59:00+09:00', 'H100 hour', 192, 'pass'],
  ['3 transcripts, no more than 400', 'transcript', 3, 'pass'],
  ['5 marketing emails and 2 decoders', 'email', 5, 'pass'],
  ['2026 tokens', 'token', 2026, 'pass'],
  // Nothing to hold the quantity to.
  ['some H100 time by Friday', 'H100 hour', 5, 'pass'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', 240, 'pass'],
  ['an H100 for 2-3 days', 'H100 hour', 60, 'pass'],
  // Known false refusals: a count it can't read, and a piece asked "for" a length.
  ['a dozen H100s for 24 hours', 'H100 hour', 288, 'want.quantity_unaccounted'],
  ['H100s for 24 hours', 'H100 hour', 48, 'want.quantity_unaccounted'],
  ['an H100 on port 8080 for 24 hours', 'H100 hour', 24, 'want.quantity_unaccounted'],
  ['a consultant for 30 minutes', 'consulting call', 1, 'want.unit_missing'],
  // Known misses: a describing length with no unit in what, and another product of the numbers.
  ['8 H100s, 24-hour run', 'H100', 8, 'pass'],
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', 48, 'pass'],
]

describe('the check of a quantity against the words', () => {
  it('holds at least forty phrasings', () => {
    expect(PHRASINGS.length).toBeGreaterThanOrEqual(40)
  })

  it.each(PHRASINGS)('%j as %j × %d says %s', (words, what, quantity, says) => {
    expect(verdict(words, what, quantity)).toBe(says)
  })
})

describe('askedNumbers', () => {
  it('reads the count and the length of use, and sets the money aside', () => {
    expect(askedNumbers(SENTENCE)).toEqual({
      counts: [8],
      lengths: [{ amount: 24, minutes: 1440, words: '24 hours', kind: 'use' }],
      range: false,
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

  it('marks a length that may only describe the thing, and keeps its number out of the counts', () => {
    expect(askedNumbers('one 30-minute call with a consultant')).toEqual({
      counts: [1],
      lengths: [{ amount: 30, minutes: 30, words: '30-minute', kind: 'about' }],
      range: false,
    })
    expect(kindsOf('a 24 hour run on 8 H100s')).toEqual(['about'])
    expect(kindsOf('3 files of 45 minutes each')).toEqual(['about'])
    expect(kindsOf('8 H100s for 24 hours')).toEqual(['use'])
    expect(kindsOf('an H100 for 1 hour')).toEqual(['use'])
  })

  it('reads a deadline and a rate as no length of use', () => {
    expect(minutesOf('3 transcripts within 24 hours')).toEqual([])
    expect(minutesOf('3 transcripts in 2 days')).toEqual([])
    expect(minutesOf('3 transcripts delivered 2 days from now')).toEqual([])
    expect(minutesOf('3 transcripts, 48 hours notice')).toEqual([])
    expect(minutesOf('3 transcripts with a 24-hour turnaround')).toEqual([])
    expect(minutesOf('one GPU hour per day')).toEqual([])
    expect(minutesOf('2 hours a day for 5 days')).toEqual([120, 7200])
    expect(minutesOf('H100 time at $2 an hour')).toEqual([])
    // The deadline's number counts nothing either.
    expect(askedNumbers('3 transcripts within 24 hours').counts).toEqual([3])
  })

  it('sets aside money, clock times, dates, sizes and percentages', () => {
    const read = askedNumbers(
      '2 GPUs with 80 GB by 5pm on 18 Dec 2026, or Dec 19 at 17:30, ¥50,000 max, 400 USD, 10% off, the 3rd',
    )
    expect(read).toEqual({ counts: [2], lengths: [], range: false })
    expect(askedNumbers('by 2026-12-18T23:59:00+09:00 or 12/19').counts).toEqual([])
    // A word that only starts like a month is no date.
    expect(askedNumbers('5 marketing emails and 2 decoders').counts).toEqual([5, 2])
  })

  it("never reads the digits of a model's name as a count", () => {
    expect(askedNumbers('8 H100s and A100s').counts).toEqual([8])
    expect(askedNumbers('8xH100').counts).toEqual([8])
    expect(askedNumbers('an RTX 4090 and a Llama 3 70B').counts).toEqual([])
    expect(askedNumbers('a Zeta 9', 'Zeta 9 hour').counts).toEqual([])
    expect(askedNumbers('a Zeta 9').counts).toEqual([9])
    // A count after a plain word in capitals still counts.
    expect(askedNumbers('GPU 8 of them').counts).toEqual([8])
  })

  it('reads number words, sizes of numbers and a range', () => {
    expect(askedNumbers('one hundred twenty tokens').counts).toEqual([120])
    expect(askedNumbers('eight twenty').counts).toEqual([8, 20])
    expect(askedNumbers('1M tokens').counts).toEqual([1, 1_000_000])
    expect(askedNumbers('3 million tokens').counts).toEqual([3, 1_000_000])
    expect(askedNumbers('8 to 10 H100s').range).toBe(true)
    expect(askedNumbers('a 30-minute call').range).toBe(false)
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
  it("says what the founder's run should have asked for", () => {
    const read = readAskedQuantity({ what: 'H100', quantity: 8 }, SENTENCE)
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.code).toBe('want.unit_missing')
    expect(read.problem.detail).toContain('8 for 24 hours is quantity 192 of "H100 hour"')
    expect(read.problem.detail).toContain('Nothing was booked or sent.')
  })

  it('says the 192 that 8 H100s for 24 hours meant', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 8 }, SENTENCE)
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.code).toBe('want.quantity_unaccounted')
    expect(read.problem.detail).toContain('8 for 24 hours is 8 × 24 hours = 192 H100 hours.')
  })

  it('asks for the count when the words give a length and none', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 192 }, 'an H100 for 24 hours')
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.detail).toContain(
      '24 hours with no count is 24 H100 hours, so when your person wants more than one, say how many in asked_in_words.',
    )
  })

  it('splits a quantity only when the words gave a count and one length', () => {
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, SENTENCE)).toEqual({
      split: { count: 8, length: 24, unit: 60 },
    })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 24 }, 'an H100 for 24 hours')).toEqual({
      split: null,
    })
    expect(
      readAskedQuantity(
        { what: 'H100 hour', quantity: 80 },
        '8 H100s for 2 hours a day for 5 days',
      ),
    ).toEqual({ split: null })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 100 }, '100 H100 hours')).toEqual({
      split: null,
    })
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

  it('says the units alone when the words gave no count to split by', () => {
    const w = want('H100 hour', 100)
    const read = readAskedQuantity(w, '100 H100 hours by Friday')
    if (!('split' in read)) throw new Error('expected a split')
    expect(wantReading(w, read.split)).toBe(
      '100 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('transcript', 3), null)).toBe(
      '3 transcripts, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('GPU batch', 2), null)).toMatch(/^2 × .GPU batch., by /)
  })
})
