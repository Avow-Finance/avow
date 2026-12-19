import { describe, expect, it } from 'vitest'
import { askedNumbers, plainPlural, timeUnitOf } from './want-numbers.js'

const SENTENCE = '8 H100s for 24 hours by Friday, no more than $400'

const counts = (words: string, what = '') => askedNumbers(words, what).counts.map((c) => c.low)
const hours = (words: string) =>
  askedNumbers(words).lengths.map((l) =>
    l.unit === 'day' ? l.amount.low * 24 : l.unit === 'minute' ? l.amount.low / 60 : l.amount.low,
  )
const kinds = (words: string) => askedNumbers(words).lengths.map((l) => l.kind)

describe('askedNumbers', () => {
  it('reads the count and the length of use, and sets the money aside', () => {
    expect(askedNumbers(SENTENCE)).toEqual({
      counts: [{ low: 8, high: 8, next: 'h100s', measure: false }],
      lengths: [
        {
          amount: { low: 24, high: 24 },
          unit: 'hour',
          words: '24 hours',
          kind: 'use',
        },
      ],
      totals: [],
      articleLed: false,
      oneImplied: false,
      nested: false,
    })
  })

  it('reads lengths written every common way', () => {
    for (const words of [
      '8 GPUs for 24h',
      '8 GPUs for 24H',
      '8 GPUs for 24 hrs',
      '8 GPUs for a day',
      '8 GPUs for 24 straight hours',
      '8 GPUs for 24 wall-clock hours',
      '24 hours of 8 H100s',
    ]) {
      expect(hours(words), words).toEqual([24])
    }
    expect(hours('8 GPUs for half a day')).toEqual([12])
    expect(hours('8 GPUs for 1.5 days')).toEqual([36])
    expect(hours('8 GPUs for a day and a half')).toEqual([36])
    expect(hours('8 GPUs for two and a half days')).toEqual([60])
    expect(hours('8 GPUs for a couple of days')).toEqual([48])
    expect(hours('8 GPUs for 2d')).toEqual([48])
    expect(counts('eight H100s for the next 24 hours')).toEqual([8])
    // The H in a model's name, apart from its number, is no hour.
    expect(askedNumbers('4 H 100 cards')).toMatchObject({ lengths: [] })
  })

  it('reads a length led by "for" as a length of use, whatever follows or stands in it', () => {
    for (const words of [
      '8 H100s for 24 hours before Friday',
      '8 H100s for more than 24 hours',
      '8 H100s for at least 24 hours',
      '8 H100s for 24 hours from now',
      '8 H100s for 24 glorious hours',
      '8 H100s for 24 hour',
    ]) {
      expect(askedNumbers(words), words).toMatchObject({
        counts: [{ low: 8, high: 8 }],
        lengths: [{ amount: { low: 24, high: 24 }, unit: 'hour', kind: 'use' }],
        totals: [],
      })
    }
  })

  it('marks a length that may only describe the thing, and keeps its number out of the counts', () => {
    expect(askedNumbers('one 30-minute call with a consultant')).toMatchObject({
      counts: [{ low: 1, high: 1 }],
      lengths: [
        {
          amount: { low: 30, high: 30 },
          unit: 'minute',
          words: '30-minute',
          kind: 'about',
        },
      ],
    })
    expect(kinds('a 30 minute call')).toEqual(['about'])
    expect(kinds('3 files of 45 minutes each')).toEqual(['about'])
    // Before a stretch of time it's the length of use.
    expect(kinds('a 24 hour run on 8 H100s')).toEqual(['use'])
    expect(kinds('8 H100s, 24-hour rental')).toEqual(['use'])
    expect(kinds('8 H100s for 24 hours')).toEqual(['use'])
  })

  it('reads a deadline and a rate as no length of use', () => {
    for (const words of [
      '3 transcripts within 24 hours',
      '3 transcripts in 2 days',
      '3 transcripts delivered 2 days from now',
      '3 transcripts, 48 hours notice',
      '3 transcripts with a 24-hour turnaround',
      '3 transcripts, 2-3 day turnaround',
      'one GPU hour per day',
      'H100 time at $2 an hour',
    ]) {
      expect(askedNumbers(words).lengths, words).toEqual([])
    }
    expect(hours('2 hours a day for 5 days')).toEqual([2, 120])
    // The deadline's number counts nothing either.
    expect(counts('3 transcripts within 24 hours')).toEqual([3])
  })

  it('sets aside money, clock times, dates, sizes and percentages', () => {
    const read = askedNumbers(
      '2 GPUs with 80 GB by 5pm on 18 Dec 2026, or Dec 19 at 17:30, ¥50,000 max, 400 USD, 10% off, the 3rd',
    )
    expect(read).toMatchObject({
      counts: [{ low: 2, high: 2 }],
      lengths: [],
      totals: [],
    })
    expect(counts('by 2026-12-18T23:59:00+09:00 or 12/19')).toEqual([])
    // A word that only starts like a month is no date.
    expect(counts('5 marketing emails and 2 decoders')).toEqual([5, 2])
  })

  it("never reads the digits of a model's name as a count", () => {
    expect(counts('8 H100s and A100s')).toEqual([8])
    expect(counts('8xH100')).toEqual([8])
    expect(counts('an RTX 4090 and a Llama 3 70B')).toEqual([])
    expect(counts('a Zeta 9', 'Zeta 9 hour')).toEqual([])
    expect(counts('a Zeta 9')).toEqual([9])
    // A word in capitals before a count of things is no model's name.
    expect(counts('On GCP 8 H100s')).toEqual([8])
    expect(counts('URGENT 8 H100s')).toEqual([8])
    expect(counts('GPU 8 of them')).toEqual([8])
    expect(counts('an XYZ 9000 for a day')).toEqual([])
  })

  it('reads number words, a dozen and the size of a number', () => {
    expect(counts('one hundred twenty tokens')).toEqual([120])
    expect(counts('eight twenty')).toEqual([8, 20])
    expect(counts('2 dozen stickers')).toEqual([24])
    expect(counts('half a dozen stickers')).toEqual([6])
    expect(counts('1M tokens')).toEqual([1_000_000])
    expect(counts('500k and 1.5k')).toEqual([500_000, 1500])
    expect(counts('3 million tokens')).toEqual([3_000_000])
    // A size what writes the same way is the thing's own.
    expect(counts('1M tokens', 'Llama 1M tokens')).toEqual([])
  })

  it('reads a range only as a count of things or a length of use', () => {
    expect(askedNumbers('8 to 10 H100s').counts).toEqual([
      { low: 8, high: 10, next: 'h100s', measure: false },
    ])
    expect(askedNumbers('an H100 for 2-3 days').lengths).toEqual([
      {
        amount: { low: 2, high: 3 },
        unit: 'day',
        words: '2-3 days',
        kind: 'use',
      },
    ])
    for (const words of [
      '8 H100s by 12-20',
      '8 H100s within 2-3 days',
      '8 H100s in 2 to 3 days',
      '8 H100s, 9-5 support',
      '8 H100s on nodes 1-4',
    ]) {
      expect(askedNumbers(words), words).toMatchObject({
        counts: [{ low: 8, high: 8 }],
        lengths: [],
        totals: [],
      })
    }
  })

  it("reads a total stated in a seller's unit, and keeps its number out of the counts", () => {
    expect(askedNumbers('192 H100 hours (8 H100s for 24 hours)')).toMatchObject({
      counts: [{ low: 8, high: 8 }],
      totals: [{ amount: 192, unit: 'hour', words: '192 H100 hours' }],
    })
    expect(askedNumbers('48 GPU-hours over 2 days').totals).toEqual([
      { amount: 48, unit: 'hour', words: '48 GPU-hours' },
    ])
    expect(askedNumbers('10 RTX 4090 hours').totals).toMatchObject([{ amount: 10, unit: 'hour' }])
    // "In total" after the first number states a total in the seller's own unit.
    expect(askedNumbers('8 H100s for 24 hours, 192 in total').totals).toEqual([
      { amount: 192, unit: null, words: '192 in total' },
    ])
    expect(askedNumbers('8 in total for 24 hours').totals).toEqual([])
  })

  it('says whether a determiner leads the thing', () => {
    const led = (words: string, what: string) => askedNumbers(words, what).articleLed
    expect(led('a translation of my 12-page contract', 'translation')).toBe(true)
    expect(led('run my eval job on 4 A100s', 'eval job')).toBe(true)
    expect(led('3 copies of the report', 'report copy')).toBe(false)
    expect(led('a 3-day workshop for our team of 10', 'workshop')).toBe(true)
    expect(led('an audit of our 3 smart contracts', 'security audit')).toBe(true)
    expect(led('a fine-tuning run on 8 H100s', 'fine-tuning run')).toBe(true)
  })

  it('reads a determiner before a word what names nothing of as leading no thing', () => {
    expect(askedNumbers('My boss wants 5 logos', 'logo design').articleLed).toBe(false)
    expect(askedNumbers('The client needs 4 landing pages', 'landing page').articleLed).toBe(false)
    expect(askedNumbers('a translation of my 12-page contract', 'proofread').articleLed).toBe(false)
  })

  it('reads no determiner right before a count as leading the thing', () => {
    for (const words of [
      'review my 3 PRs',
      'transcribe the 5 interviews',
      'translate our 2 contracts',
      'write the 5 blog posts',
      'please review the 3 PRs in our repo',
      'run evals on my 3 models',
      'design logos for our 3 brands',
      'transcribe the five interviews',
    ]) {
      expect(askedNumbers(words).articleLed, words).toBe(false)
    }
  })

  it('reads a pair of a thing that comes in pairs as one pair', () => {
    expect(askedNumbers('a pair of headphones').counts).toMatchObject([{ low: 1, high: 1 }])
    expect(askedNumbers('a pair of trail shoes', 'trail shoes').counts).toMatchObject([
      { low: 1, high: 1 },
    ])
    expect(askedNumbers('a pair of widgets', 'pair of widgets').counts).toMatchObject([
      { low: 1, high: 1 },
    ])
    expect(askedNumbers('a pair of widgets', 'widgets').counts).toMatchObject([{ low: 1, high: 1 }])
    expect(askedNumbers('a pair of H100s for 24 hours', 'H100s').counts).toMatchObject([
      { low: 2, high: 2 },
    ])
    expect(askedNumbers('a pair of nodes with 8 H100s each').counts).toMatchObject([
      { low: 2, high: 2 },
      { low: 8, high: 8 },
    ])
  })

  it('reads seconds, fortnights, months and a night', () => {
    expect(askedNumbers('for 90 seconds').lengths).toMatchObject([{ unit: 'second' }])
    expect(askedNumbers('for a fortnight').lengths).toMatchObject([{ unit: 'fortnight' }])
    expect(askedNumbers('for 3 months').lengths).toMatchObject([
      { amount: { low: 3, high: 3 }, unit: 'month' },
    ])
    expect(askedNumbers('8 H100s overnight').lengths).toMatchObject([{ unit: 'night' }])
    expect(askedNumbers('overnight delivery').lengths).toEqual([])
  })
})

describe('timeUnitOf', () => {
  it('takes the unit right after the thing before a rate word', () => {
    expect(timeUnitOf('H100 hour (billed per minute)')).toBe('hour')
    expect(timeUnitOf('Test H100 hour, billed daily')).toBe('hour')
    expect(timeUnitOf('hourly H100')).toBe('hour')
    expect(timeUnitOf('H100 per hour')).toBe('hour')
  })

  it('reads a dash as a break in the name, as a comma is', () => {
    expect(timeUnitOf('H100 hour – weekly reserved')).toBe('hour')
    expect(timeUnitOf('H100 hour — weekly reserved')).toBe('hour')
    expect(timeUnitOf('H100 hour - weekly reserved')).toBe('hour')
    expect(timeUnitOf('A100 day – billed hourly')).toBe('day')
  })

  it('reads a pass, a rental or a slot by the unit right before it', () => {
    expect(timeUnitOf('H100 day pass, billed hourly')).toBe('day')
    expect(timeUnitOf('H100 week rental (billed daily)')).toBe('week')
    expect(timeUnitOf('Consultation 30 minute slot')).toBeNull()
    expect(timeUnitOf('Next day slot')).toBeNull()
  })

  it('reads the unit of time a thing is sold by from its name', () => {
    expect(timeUnitOf('H100 hour')).toBe('hour')
    expect(timeUnitOf('Test H100 hour')).toBe('hour')
    expect(timeUnitOf('GPU-hour')).toBe('hour')
    expect(timeUnitOf('H100 hours')).toBe('hour')
    expect(timeUnitOf('RTX 4090 hour')).toBe('hour')
    expect(timeUnitOf('A100 day')).toBe('day')
    expect(timeUnitOf('H100 month')).toBe('month')
    expect(timeUnitOf('GPU second')).toBe('second')
    expect(timeUnitOf('H100 hour (on demand)')).toBe('hour')
    expect(timeUnitOf('H100 hour, reserved')).toBe('hour')
    expect(timeUnitOf('H100 per hour')).toBe('hour')
    expect(timeUnitOf('hourly H100')).toBe('hour')
  })

  it('reads none for a thing sold by the piece, a length in its name among them', () => {
    expect(timeUnitOf('H100')).toBeNull()
    expect(timeUnitOf('transcript')).toBeNull()
    expect(timeUnitOf('Thursday')).toBeNull()
    expect(timeUnitOf('Call of 30 minutes')).toBeNull()
    expect(timeUnitOf('Block of 1 hour')).toBeNull()
    expect(timeUnitOf('Translation, next day')).toBeNull()
    expect(timeUnitOf('24 hour support plan')).toBeNull()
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
