import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { bookingFixture, NOW } from '../test/fixture.js'
import { workerLimits } from './delegation.js'

describe("a worker's limits from what its agent asks", () => {
  it("keeps every limit the agent's own unless asked narrower", async () => {
    const { mandate } = await bookingFixture()
    expect(workerLimits(mandate, {}, NOW)).toMatchObject({
      capPerCommitment: mandate.capPerCommitment,
      capOpenReserves: mandate.capOpenReserves,
      suppliers: mandate.suppliers,
      expiry: mandate.expiry,
    })
  })

  it('takes dollars and days, and never ends past the mandate', async () => {
    const { mandate } = await bookingFixture()
    const asked = workerLimits(mandate, { perCommitment: 200, atOnce: 400, days: 0.5 }, NOW)
    expect(asked.capPerCommitment).toBe(dollars(200))
    expect(asked.capOpenReserves).toBe(dollars(400))
    expect(asked.expiry).toBe(NOW + 43_200n)
    expect(workerLimits(mandate, { days: 365 }, NOW).expiry).toBe(mandate.expiry)
  })
})

describe("a worker's limit over a period", () => {
  const DAY = 86_400n

  it("keeps the agent's own, and none when the agent has none", async () => {
    const { mandate } = await bookingFixture()
    expect('pricePeriodLimit' in workerLimits(mandate, {}, NOW)).toBe(false)
    const monthly = { ...mandate, pricePeriodLimit: { amount: dollars(1000), period: 30n * DAY } }
    expect(workerLimits(monthly, {}, NOW).pricePeriodLimit).toEqual(monthly.pricePeriodLimit)
  })

  it('takes a narrower amount and window, each left out keeping the agent’s', async () => {
    const { mandate } = await bookingFixture()
    const monthly = { ...mandate, pricePeriodLimit: { amount: dollars(1000), period: 30n * DAY } }
    expect(workerLimits(monthly, { inPeriod: 200 }, NOW).pricePeriodLimit).toEqual({
      amount: dollars(200),
      period: 30n * DAY,
    })
    expect(workerLimits(monthly, { periodDays: 60 }, NOW).pricePeriodLimit).toEqual({
      amount: dollars(1000),
      period: 60n * DAY,
    })
    // An agent with no limit can give its worker one, over 30 days unless it names a window.
    expect(workerLimits(mandate, { inPeriod: 50 }, NOW).pricePeriodLimit).toEqual({
      amount: dollars(50),
      period: 30n * DAY,
    })
  })

  it('refuses a window that is not whole days, or a window with no amount to count', async () => {
    const { mandate } = await bookingFixture()
    expect(() => workerLimits(mandate, { periodDays: 7 }, NOW)).toThrow(RangeError)
    expect(() => workerLimits(mandate, { inPeriod: 50, periodDays: 1.5 }, NOW)).toThrow(RangeError)
  })
})
