import { describe, expect, it } from 'vitest'
import { formatUtc } from './amount-words.js'
import {
  BUSINESS_BUDGET_PERIOD,
  type BudgetBooking,
  type BusinessBudget,
  type BusinessBudgetStanding,
  businessBudgetProblem,
  businessBudgetStanding,
  overBudgetSentence,
  parseBusinessBudgetRead,
  parseBusinessBudgetStanding,
} from './business-budget.js'
import { id, NOW } from './test-helpers.js'
import { toWire } from './wire.js'

const DAY = 86_400n
const usd = (n: number) => BigInt(n) * 1_000_000n
const budget: BusinessBudget = { number: 1n, amount: usd(500) }
const booked = (price: number, daysAgo: bigint): BudgetBooking => ({
  price: usd(price),
  approvedAt: NOW - daysAgo * DAY,
})
const wire = (v: unknown) => JSON.parse(JSON.stringify(toWire(v)))

describe("where a business's weekly budget stands for a price", () => {
  it('takes a price up to the last dollar left, and refuses a micro more', () => {
    const bookings = [booked(200, 3n), booked(180, 1n)]
    const exact = businessBudgetStanding(budget, bookings, usd(120), NOW)
    expect(exact).toEqual({ budget, used: usd(380), fits: 'now' })
    expect(businessBudgetProblem(exact)).toBeNull()
    const over = businessBudgetStanding(budget, bookings, usd(120) + 1n, NOW)
    expect(over).toEqual({ budget, used: usd(380), fits: NOW + 4n * DAY })
    expect(businessBudgetProblem(over)).toBe('business.over_budget')
  })

  it('counts a booking until it is 7 days old, to the second', () => {
    const young = { price: usd(500), approvedAt: NOW - BUSINESS_BUDGET_PERIOD + 1n }
    expect(businessBudgetStanding(budget, [young], 1n, NOW)).toMatchObject({
      used: usd(500),
      fits: NOW + 1n,
    })
    expect(businessBudgetStanding(budget, [young], 1n, NOW + 1n)).toMatchObject({
      used: 0n,
      fits: 'now',
    })
  })

  it('names the first moment enough of the oldest bookings have left, whatever order they come in', () => {
    const bookings = [booked(100, 1n), booked(300, 5n), booked(90, 6n)]
    // Without the $90 there's $100 of room, and without the $300 there's $400.
    const at = (price: number) => {
      const s = businessBudgetStanding(budget, bookings, usd(price), NOW)
      return s.budget === null ? null : s.fits
    }
    expect(at(10)).toBe('now')
    expect(at(100)).toBe(NOW + DAY)
    expect(at(101)).toBe(NOW + 2n * DAY)
    expect(at(500)).toBe(NOW + 6n * DAY)
    // The moment it names is the moment the same price fits.
    const then = NOW + 2n * DAY
    expect(businessBudgetStanding(budget, bookings, usd(101), then - 1n)).not.toMatchObject({
      fits: 'now',
    })
    expect(businessBudgetStanding(budget, bookings, usd(101), then)).toMatchObject({ fits: 'now' })
  })

  it('says a price above the whole budget never fits, even with nothing booked', () => {
    const s = businessBudgetStanding(budget, [], usd(500) + 1n, NOW)
    expect(s).toEqual({ budget, used: 0n, fits: 'never' })
    expect(businessBudgetProblem(s)).toBe('business.over_budget')
    expect(businessBudgetStanding(budget, [], usd(500), NOW)).toMatchObject({ fits: 'now' })
  })

  it('stops new bookings once a budget is lowered below what counts, until enough leaves', () => {
    const lowered = { number: 2n, amount: usd(100) }
    const s = businessBudgetStanding(lowered, [booked(300, 6n), booked(80, 2n)], usd(20), NOW)
    expect(s).toEqual({ budget: lowered, used: usd(380), fits: NOW + DAY })
  })

  it('holds a business with no budget to nothing', () => {
    const s = businessBudgetStanding(null, [booked(9_000, 1n)], usd(9_000), NOW)
    expect(s).toEqual({ budget: null })
    expect(businessBudgetProblem(s)).toBeNull()
  })
})

describe('what an agent tells its person when the budget refuses', () => {
  const said = (price: number, bookings: BudgetBooking[], b = budget) =>
    overBudgetSentence(usd(price), businessBudgetStanding(b, bookings, usd(price), NOW))

  it("says the price, what's left and when there's room", () => {
    expect(said(384, [booked(380, 3n)])).toBe(
      `Not booked. That costs $384, and your agents have $120 left of the $500 your business lets them all spend in any 7 days. There's room again from ${formatUtc(NOW + 4n * DAY)}, unless they book more before then.`,
    )
    // A budget lowered below what counts leaves nothing, and never less than nothing.
    expect(said(20, [booked(380, 3n)], { number: 2n, amount: usd(100) })).toContain('have $0 left')
  })

  it('names no time for a price above the whole budget, and says nothing for one that fits', () => {
    expect(said(501, [])).toBe(
      "Not booked. That costs $501, and your business's budget for all its agents is $500 in any 7 days.",
    )
    expect(said(500, [])).toBeNull()
    expect(overBudgetSentence(usd(1), { budget: null })).toBeNull()
  })
})

describe('reading a budget over the wire', () => {
  const bad = { ok: false, reason: 'message.invalid' }

  it('takes a read that names a price, and at most a commitment to leave out', () => {
    const excluding = id('commitment')
    expect(parseBusinessBudgetRead(wire({ price: 5n }))).toEqual({ ok: true, value: { price: 5n } })
    expect(parseBusinessBudgetRead(wire({ price: 5n, excluding }))).toEqual({
      ok: true,
      value: { price: 5n, excluding },
    })
    for (const json of [
      null,
      {},
      { excluding },
      { price: 5 },
      { price: '-5' },
      { price: '5', excluding: '0x12' },
      { price: '5', business: 'biz_other' },
    ]) {
      expect(parseBusinessBudgetRead(json), JSON.stringify(json)).toEqual(bad)
    }
  })

  it('reads back every standing Avow can answer with', () => {
    const standings: BusinessBudgetStanding[] = [
      { budget: null },
      { budget, used: 0n, fits: 'now' },
      { budget, used: usd(600), fits: 'never' },
      { budget, used: usd(380), fits: NOW },
    ]
    for (const s of standings) {
      expect(parseBusinessBudgetStanding(wire(s))).toEqual({ ok: true, value: s })
    }
  })

  it('refuses a standing with a figure missing, a budget of nothing or a field it has none for', () => {
    const sound = wire({ budget, used: usd(380), fits: NOW })
    const { used: _, ...short } = sound
    for (const json of [
      null,
      short,
      { budget: null, used: '0', fits: 'now' },
      { ...sound, more: 1 },
      { ...sound, fits: 'later' },
      { ...sound, budget: { number: '1', amount: '0' } },
      { ...sound, budget: { number: '0', amount: '5' } },
    ]) {
      expect(parseBusinessBudgetStanding(json), JSON.stringify(json)).toEqual(bad)
    }
  })
})
