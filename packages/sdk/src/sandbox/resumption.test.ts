import { describe, expect, it } from 'vitest'
import { heldComesBackBy, keyDayEnds, periodFreesAt } from './resumption.js'

describe('heldComesBackBy', () => {
  const held = [
    { releaseDate: 300n, held: 200n },
    { releaseDate: 100n, held: 100n },
    { releaseDate: 200n, held: 50n },
  ]

  it('gives the release date by which enough comes back, earliest first', () => {
    expect(heldComesBackBy(held, { needed: 400n, left: 250n, cap: 600n })).toBe(200n)
    expect(heldComesBackBy(held, { needed: 400n, left: 350n, cap: 600n })).toBe(100n)
  })

  it('names no time for a booking larger than the cap, or when the reserves never free enough', () => {
    expect(heldComesBackBy(held, { needed: 700n, left: 0n, cap: 600n })).toBeNull()
    expect(heldComesBackBy(held, { needed: 600n, left: 0n, cap: 600n })).toBeNull()
    expect(heldComesBackBy([], { needed: 400n, left: 300n, cap: 600n })).toBeNull()
  })
})

describe('periodFreesAt', () => {
  const now = 10_000n
  const period = 1_000n

  it('gives when enough leaves the rolling window, a period after each was made', () => {
    const committed = [
      { madeAt: 9_500n, price: 30n },
      { madeAt: 9_200n, price: 50n },
      // Made before the window, so it counts already for nothing.
      { madeAt: 8_000n, price: 500n },
    ]
    // $80 counted and $40 more wanted under $100: the $50 from 9,200 has to leave first.
    expect(periodFreesAt(committed, { limit: 100n, period, price: 40n, now })).toBe(10_200n)
    // $90 more wanted: both have to leave.
    expect(periodFreesAt(committed, { limit: 100n, period, price: 90n, now })).toBe(10_500n)
  })

  it('names no time for a price over the whole limit, or when it fits already', () => {
    expect(periodFreesAt([], { limit: 100n, period, price: 101n, now })).toBeNull()
    expect(
      periodFreesAt([{ madeAt: 9_500n, price: 10n }], { limit: 100n, period, price: 50n, now }),
    ).toBeNull()
  })
})

describe('keyDayEnds', () => {
  it("gives the keychain's period end only while it's ahead", () => {
    expect(keyDayEnds(200n, 100n)).toBe(200n)
    expect(keyDayEnds(100n, 100n)).toBeNull()
    expect(keyDayEnds(0n, 100n)).toBeNull()
  })
})
