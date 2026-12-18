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
type Verdict = 'pass' | 'want.unit_missing' | 'want.length_unclear' | 'want.quantity_unaccounted'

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
  ['10 RTX 4090 hours', 'RTX 4090 hour', 10, 'pass'],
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
  // Nothing to hold the quantity to: no number, or a range that is a count or a length of use.
  ['some H100 time by Friday', 'H100 hour', 5, 'pass'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', 240, 'pass'],
  ['an H100 for 2-3 days', 'H100 hour', 60, 'pass'],
  ['8 H100s for 2 to 3 days', 'H100 hour', 480, 'pass'],
  // A range that is a deadline, a date or a label holds nothing back.
  ['8 H100s for 24 hours by 12-20, no more than $400', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours by 12-20, no more than $400', 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours, delivered within 2-3 days', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, delivered in 2 to 3 days', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, delivered in 2 to 3 days', 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours, 9-5 support', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, 9-5 support', 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100 hour', 192, 'pass'],
  // A unit missing from what is refused before a range or a crowd of numbers lets the words pass.
  ['8 H100s for 24 hours by 12-20, no more than $400', 'H100', 8, 'want.unit_missing'],
  ['8 to 10 H100s for 24 hours', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for 2 to 3 days', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for 24 hours, runs 1 2 3 4 5 6 7 8 9', 'H100', 8, 'want.unit_missing'],
  // A length led by "for", or before a stretch of time, is a length of use however it's spelled.
  ['8 H100s for 24 hour', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for 24 hour', 'H100 hour', 192, 'pass'],
  ['8 H100s for about 24 hours', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for about 24 hours', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for a total of 24 hours', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for a total of 24 hours', 'H100 hour', 192, 'pass'],
  ['8 H100s, 24 hour rental', 'H100', 8, 'want.unit_missing'],
  ['8 H100s, 24 hour rental', 'H100 hour', 192, 'pass'],
  ['8 H100s, 24-hour run', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for 24-hour training', 'H100', 8, 'want.unit_missing'],
  // A number and its size are one number.
  ['1M tokens', 'token', 1_000_000, 'pass'],
  ['1M tokens', 'token', 1, 'want.quantity_unaccounted'],
  ['500k tokens', 'token', 500_000, 'pass'],
  ['500k tokens', 'token', 500, 'want.quantity_unaccounted'],
  ['2 million tokens', 'token', 2_000_000, 'pass'],
  ['2 million tokens', 'token', 2, 'want.quantity_unaccounted'],
  ['1.5k images', 'image', 1500, 'pass'],
  ['a million tokens for under $2 million', 'token', 1_000_000, 'pass'],
  // A word in capitals before a count doesn't swallow it.
  ['On GCP 8 H100s for 24 hours', 'H100 hour', 192, 'pass'],
  ['On GCP 8 H100s for 24 hours', 'H100 hour', 24, 'want.quantity_unaccounted'],
  ['On GCP 8 H100s for 24 hours', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', 192, 'pass'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', 24, 'want.quantity_unaccounted'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', 8, 'want.quantity_unaccounted'],
  // Seconds and fortnights count, and a month, a year and a night only against their own unit.
  ['8 H100s for 90 seconds', 'H100 minute', 12, 'pass'],
  ['8 H100s for 90 seconds', 'H100 minute', 8, 'want.quantity_unaccounted'],
  ['8 H100s for a fortnight', 'H100 hour', 2688, 'pass'],
  ['8 H100s for a fortnight', 'H100 hour', 8, 'want.quantity_unaccounted'],
  ['8 H100s for 3 months', 'H100 month', 24, 'pass'],
  ['8 H100s for 3 months', 'H100 month', 8, 'want.quantity_unaccounted'],
  ['8 H100s for a month', 'H100 hour', 8, 'want.length_unclear'],
  ['8 H100s for a month', 'H100 hour', 5760, 'want.length_unclear'],
  ['8 H100s for a month', 'H100', 8, 'want.unit_missing'],
  ['8 H100s for a year', 'H100 hour', 8, 'want.length_unclear'],
  ['8 H100s overnight', 'H100 hour', 8, 'want.length_unclear'],
  ['8 H100s overnight', 'H100', 8, 'want.unit_missing'],
  ['3 transcripts with overnight delivery', 'transcript', 3, 'pass'],
  ['3 transcripts within a month', 'transcript', 3, 'pass'],
  // Extra counts multiply, and the quantity still has to be one of the products.
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', 384, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', 8, 'want.quantity_unaccounted'],
  // Known false refusals: a count it can't read, a piece asked "for" a length or by a stretch of
  // time, and a unit of time that isn't the last word of what.
  ['a dozen H100s for 24 hours', 'H100 hour', 288, 'want.quantity_unaccounted'],
  ['H100s for 24 hours', 'H100 hour', 48, 'want.quantity_unaccounted'],
  ['an H100 on port 8080 for 24 hours', 'H100 hour', 24, 'want.quantity_unaccounted'],
  ['a consultant for 30 minutes', 'consulting call', 1, 'want.unit_missing'],
  ['a 2-hour run', 'training run', 1, 'want.unit_missing'],
  ['8 H100s for 24 hours', 'hourly H100', 192, 'want.unit_missing'],
  // Known misses: a describing length with no unit in what, a count for no length, and another
  // product of the numbers.
  ['8 H100s on a 24-hour schedule', 'H100', 8, 'pass'],
  ['8 H100s by Friday', 'H100 hour', 8, 'pass'],
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', 48, 'pass'],
]

describe('the check of a quantity against the words', () => {
  it('holds at least forty phrasings', () => {
    expect(PHRASINGS.length).toBeGreaterThanOrEqual(120)
  })

  it.each(PHRASINGS)('%j as %j × %d says %s', (words, what, quantity, says) => {
    expect(verdict(words, what, quantity)).toBe(says)
  })
})

describe('askedNumbers', () => {
  it('reads the count and the length of use, and sets the money aside', () => {
    expect(askedNumbers(SENTENCE)).toEqual({
      counts: [8],
      lengths: [{ amount: 24, unit: 'hour', minutes: 1440, words: '24 hours', kind: 'use' }],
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
      lengths: [{ amount: 30, unit: 'minute', minutes: 30, words: '30-minute', kind: 'about' }],
      range: false,
    })
    expect(kindsOf('a 30 minute call')).toEqual(['about'])
    // Before a stretch of time, or led by "for", it's the length of use.
    expect(kindsOf('a 24 hour run on 8 H100s')).toEqual(['use'])
    expect(kindsOf('8 H100s, 24-hour rental')).toEqual(['use'])
    expect(kindsOf('8 H100s for 24 hour')).toEqual(['use'])
    expect(kindsOf('8 H100s for a total of 24 hours')).toEqual(['use'])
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
    expect(askedNumbers('10 RTX 4090 hours')).toMatchObject({ counts: [10], lengths: [] })
    // A word in capitals before a count of things is no model's name.
    expect(askedNumbers('On GCP 8 H100s').counts).toEqual([8])
    expect(askedNumbers('URGENT 8 H100s').counts).toEqual([8])
    expect(askedNumbers('an XYZ 9000 for a day').counts).toEqual([])
    expect(askedNumbers('a Zeta 9', 'Zeta 9 hour').counts).toEqual([])
    expect(askedNumbers('a Zeta 9').counts).toEqual([9])
    // A count after a plain word in capitals still counts.
    expect(askedNumbers('GPU 8 of them').counts).toEqual([8])
  })

  it('reads number words, sizes of numbers and a range', () => {
    expect(askedNumbers('one hundred twenty tokens').counts).toEqual([120])
    expect(askedNumbers('eight twenty').counts).toEqual([8, 20])
    expect(askedNumbers('1M tokens').counts).toEqual([1_000_000])
    expect(askedNumbers('500k and 1.5k').counts).toEqual([500_000, 1500])
    expect(askedNumbers('3 million tokens').counts).toEqual([3_000_000])
    expect(askedNumbers('a million tokens').counts).toEqual([1_000_000])
    // A size what writes the same way is the thing's own.
    expect(askedNumbers('1M tokens', 'Llama 1M tokens').counts).toEqual([])
  })

  it('reads a range only as a count of things or a length of use', () => {
    expect(askedNumbers('8 to 10 H100s').range).toBe(true)
    expect(askedNumbers('an H100 for 2-3 days')).toMatchObject({
      range: true,
      lengths: [{ amount: 2, unit: 'day', words: '2-3 days', kind: 'use' }],
    })
    expect(askedNumbers('a 30-minute call').range).toBe(false)
    for (const words of [
      '8 H100s by 12-20',
      '8 H100s within 2-3 days',
      '8 H100s in 2 to 3 days',
      '8 H100s, 9-5 support',
      '8 H100s on nodes 1-4',
    ]) {
      expect(askedNumbers(words), words).toEqual({ counts: [8], lengths: [], range: false })
    }
  })

  it('reads seconds, fortnights, months and a night', () => {
    expect(minutesOf('for 90 seconds')).toEqual([1.5])
    expect(minutesOf('for a fortnight')).toEqual([20_160])
    expect(askedNumbers('for 3 months').lengths).toEqual([
      { amount: 3, unit: 'month', minutes: null, words: '3 months', kind: 'use' },
    ])
    expect(askedNumbers('8 H100s overnight').lengths).toEqual([
      { amount: 1, unit: 'night', minutes: null, words: 'overnight', kind: 'use' },
    ])
    expect(askedNumbers('overnight delivery').lengths).toEqual([])
  })
})

describe('timeUnitOf', () => {
  it('reads the unit of time what ends in, and none for a bare model name', () => {
    expect(timeUnitOf('H100 hour')).toBe('hour')
    expect(timeUnitOf('GPU-hour')).toBe('hour')
    expect(timeUnitOf('H100 hours')).toBe('hour')
    expect(timeUnitOf('A100 day')).toBe('day')
    expect(timeUnitOf('H100 month')).toBe('month')
    expect(timeUnitOf('GPU second')).toBe('second')
    // Only at the end of what, so a unit said earlier names none.
    expect(timeUnitOf('hourly H100')).toBeNull()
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
      split: { count: 8, length: 24, unit: 'hour' },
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

  it("splits by no count the words didn't give", () => {
    const words = '8 H100s for 24 hours, 2 runs'
    // 16 × 24 is how 384 comes out, and the words say no 16.
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 384 }, words)).toEqual({ split: null })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, words)).toEqual({
      split: { count: 8, length: 24, unit: 'hour' },
    })
  })

  it('asks for a length in hours or days when the words give one in months', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 5760 }, '8 H100s for a month')
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.code).toBe('want.length_unclear')
    expect(read.problem.detail).toContain('a month, which is no fixed number of hours')
    expect(read.problem.detail).toContain('in hours or days')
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
