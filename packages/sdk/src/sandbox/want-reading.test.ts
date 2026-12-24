import { describe, expect, it } from 'vitest'
import type { Want } from './want.js'
import { wantReading } from './want-reading.js'

const SENTENCE = '8 H100s for 24 hours by Friday, no more than $400'

/** Fri 18 Dec 2026, 11:59 pm in Japan, as the founder's agent read "by Friday". */
const FRIDAY_JST = BigInt(Date.parse('2026-12-18T23:59:00+09:00') / 1000)

const want = (what: string, quantity: number, words?: string): Want => ({
  what,
  quantity,
  deliverBy: FRIDAY_JST,
  maxTotal: 400_000_000n,
  offsetMinutes: 540,
  ...(words === undefined ? {} : { words }),
})

describe('wantReading', () => {
  it("says the founder's want back in one line, with the split, the deadline and the most", () => {
    expect(wantReading(want('H100 hour', 192, SENTENCE))).toBe(
      '8 H100s × 24 hours = 192 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
  })

  it('says the split when the words state the total beside the count and length', () => {
    const words = '192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400'
    expect(wantReading(want('H100 hour', 192, words))).toBe(
      '8 H100s × 24 hours = 192 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
  })

  it('says the units alone when the words gave no count to split by', () => {
    expect(wantReading(want('H100 hour', 100, '100 H100 hours by Friday'))).toBe(
      '100 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('transcript', 3))).toBe(
      '3 transcripts, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('GPU batch', 2))).toMatch(/^2 × .GPU batch., by /)
  })

  it('says a what with no unit in the unit of the fit it was checked against', () => {
    expect(wantReading(want('H100', 192, SENTENCE), 'Test H100 hour')).toBe(
      '8 H100s × 24 hours = 192 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400.',
    )
    expect(wantReading(want('H100', 192), 'Test H100 hour')).toMatch(/^192 H100 hours, by /)
    // Before any offer was read, the line says what in its own words.
    expect(wantReading(want('H100', 192))).toMatch(/^192 H100s, by /)
    // A fit sold by the piece leaves a what with no unit as it is.
    expect(wantReading(want('logo design', 2), 'Logo design')).toMatch(/^2 logo designs, by /)
  })
})
