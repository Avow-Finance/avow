import { describe, expect, it } from 'vitest'
import {
  beforeMandateEnds,
  type HeldReserve,
  heldComesBackBy,
  heldUntil,
  keyDayEnds,
  periodFreesAt,
} from './resumption.js'

const reserve = (r: Partial<HeldReserve>): HeldReserve => ({
  state: 'accepted',
  held: 0n,
  releaseDate: 0n,
  hasReport: false,
  chargeStart: 0n,
  contestWindow: 0n,
  ...r,
})

describe('heldUntil', () => {
  it('names when the lock is due to stop holding each reserve, by its own rule', () => {
    expect(heldUntil(reserve({ state: 'reserved', releaseDate: 300n }))).toBe(300n)
    expect(heldUntil(reserve({ state: 'accepted', releaseDate: 300n }))).toBe(300n)
    // A confirmed charge pays out when its contest window closes, here after the release date.
    expect(
      heldUntil(
        reserve({
          state: 'charge_pending',
          releaseDate: 300n,
          chargeStart: 250n,
          contestWindow: 100n,
        }),
      ),
    ).toBe(350n)
  })

  it('names no time for a reserve that waits on someone', () => {
    expect(heldUntil(reserve({ state: 'accepted', releaseDate: 300n, hasReport: true }))).toBeNull()
    expect(heldUntil(reserve({ state: 'paused', releaseDate: 300n }))).toBeNull()
  })
})

describe('heldComesBackBy', () => {
  const held = [
    reserve({ releaseDate: 300n, held: 200n }),
    reserve({ releaseDate: 100n, held: 100n }),
    reserve({ releaseDate: 200n, held: 50n }),
  ]

  it('gives the time by which enough is due to stop being held, earliest first', () => {
    expect(heldComesBackBy(held, { needed: 400n, left: 250n, cap: 600n })).toBe(200n)
    expect(heldComesBackBy(held, { needed: 400n, left: 350n, cap: 600n })).toBe(100n)
  })

  it('waits for a charge to pay out and leaves out what waits on someone', () => {
    const mixed = [
      reserve({
        state: 'charge_pending',
        releaseDate: 100n,
        chargeStart: 90n,
        contestWindow: 400n,
        held: 100n,
      }),
      reserve({ state: 'paused', releaseDate: 50n, held: 500n }),
      reserve({ state: 'accepted', releaseDate: 60n, held: 500n, hasReport: true }),
      reserve({ state: 'accepted', releaseDate: 200n, held: 100n }),
    ]
    expect(heldComesBackBy(mixed, { needed: 300n, left: 100n, cap: 1000n })).toBe(490n)
    expect(heldComesBackBy(mixed, { needed: 400n, left: 100n, cap: 1000n })).toBeNull()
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

describe('beforeMandateEnds', () => {
  it('names no time at or after the mandate ends, since nothing passes then', () => {
    expect(beforeMandateEnds(200n, 300n)).toBe(200n)
    expect(beforeMandateEnds(300n, 300n)).toBeNull()
    expect(beforeMandateEnds(null, 300n)).toBeNull()
  })
})
