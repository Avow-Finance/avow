import { describe, expect, it } from 'vitest'
import {
  dollars,
  type GivenLimits,
  NO_SETUP_CEILINGS,
  NO_SETUP_CHOICES,
  parseSetupChoices,
  type SetupBuyerReasons,
  type SetupCeilings,
  SUGGESTED_FIELDS,
  SUGGESTED_REASON,
  type SuggestedLimits,
  setupTermsProblem,
  suggestedBuyer,
  suggestedFields,
  suggestedReasons,
  toWire,
} from './index.js'
import { DAY, endOfUtcDay } from './utc-day.js'

const suggested: SuggestedLimits = {
  pricePerBooking: dollars(400),
  pricePeriodLimit: { amount: dollars(1200), period: 7n * DAY },
  days: 30n,
}
const now = 1_798_300_000n
const sellers = ['sandbox-one', 'sandbox-two']
const ceilings: SetupCeilings = {
  ...NO_SETUP_CEILINGS,
  capPerCommitment: dollars(3000),
  capOpenReserves: dollars(10_000),
  lifetime: 90n * DAY,
}
const c = { suggested, sellers, now, ceilings }
const at = { agentKey: `0x${'a'.repeat(40)}` as const, now, ceilings }
const filled = (given: GivenLimits) => suggestedBuyer(given, c)
const stands = (given: GivenLimits) => setupTermsProblem({ buyer: filled(given), seller: null }, at)

describe('the figures a deployment suggests', () => {
  it('fill in a whole proposal for a person who gave none', () => {
    expect(filled({})).toEqual({
      suppliers: sellers,
      capPerCommitment: dollars(400),
      capOpenReserves: dollars(1200),
      priceLimit: dollars(400),
      pricePeriodLimit: { amount: dollars(1200), period: 7n * DAY },
      expiry: endOfUtcDay(now + 30n * DAY),
    })
    expect(stands({})).toBeNull()
  })

  it('give way to every figure the person gave', () => {
    const given = {
      suppliers: ['sandbox-mine'],
      categories: ['service' as const],
      capPerCommitment: dollars(30),
      capOpenReserves: dollars(90),
      priceLimit: dollars(50),
      pricePeriodLimit: { amount: dollars(70), period: DAY },
      expiry: now + 5n * DAY,
    }
    expect(filled(given)).toEqual(given)
  })

  it('never contradict one the person gave', () => {
    const higher = filled({ priceLimit: dollars(2000) })
    expect(higher.pricePeriodLimit?.amount).toBe(dollars(2000))
    const tighter = filled({ pricePeriodLimit: { amount: dollars(100), period: 7n * DAY } })
    expect(tighter.priceLimit).toBe(dollars(100))
    const held = filled({ capOpenReserves: dollars(25) })
    expect(held.capPerCommitment).toBe(dollars(25))
    const one = filled({ capPerCommitment: dollars(1500) })
    expect(one.capOpenReserves).toBe(dollars(1500))
    // A price over what a setup may hold is still a price, so only what's held stops at the ceiling.
    const dear = filled({ priceLimit: dollars(20_000) })
    expect(dear.priceLimit).toBe(dollars(20_000))
    expect(dear.capPerCommitment).toBe(dollars(3000))
    expect(dear.capOpenReserves).toBe(dollars(10_000))
    for (const given of [
      { priceLimit: dollars(2000) },
      { pricePeriodLimit: { amount: dollars(100), period: 7n * DAY } },
      { capOpenReserves: dollars(25) },
      { capPerCommitment: dollars(1500) },
      { priceLimit: dollars(20_000) },
    ]) {
      expect(stands(given)).toBeNull()
    }
  })
})

describe("which limits a page may show as Avow's", () => {
  const own: SetupBuyerReasons = {
    suppliers: 'You named this seller',
    capPerCommitment: 'You said so',
    capOpenReserves: 'You said so',
    priceLimit: 'You said $50 a booking',
    pricePeriodLimit: 'You said so',
    expiry: 'You said so',
  }
  const read = (given: GivenLimits, reasons: Partial<SetupBuyerReasons>) =>
    suggestedFields({ buyer: filled(given), reasons: suggestedReasons(reasons) }, c)

  it('are every one the person left out, and none they gave', () => {
    expect(read({}, {})).toEqual([...SUGGESTED_FIELDS])
    const rest = SUGGESTED_FIELDS.filter((f) => f !== 'priceLimit')
    expect(read({ priceLimit: dollars(50) }, { priceLimit: own.priceLimit })).toEqual(rest)
    // The person's own figure that happens to match Avow's is still theirs.
    expect(read({ priceLimit: dollars(400) }, { priceLimit: own.priceLimit })).toEqual(rest)
    expect(read(filled({}) as GivenLimits, own)).toEqual([])
  })

  it("never include a figure of the agent's own under Avow's words", () => {
    const buyer = { ...filled({}), capOpenReserves: dollars(5000), priceLimit: dollars(900) }
    const fields = suggestedFields({ buyer, reasons: suggestedReasons({}) }, c)
    expect(fields).not.toContain('priceLimit')
    expect(fields).not.toContain('capOpenReserves')
    expect(fields).toContain('expiry')
    const others = { ...filled({}), suppliers: ['sandbox-one', 'sandbox-stranger'] }
    expect(suggestedFields({ buyer: others, reasons: suggestedReasons({}) }, c)).not.toContain(
      'suppliers',
    )
  })

  it('still include an end the agent set just before midnight', () => {
    const midnight = endOfUtcDay(now) + 1n
    const before = suggestedBuyer({}, { ...c, now: midnight - 1n })
    const at = { ...c, now: midnight + 5n }
    expect(suggestedFields({ buyer: before, reasons: suggestedReasons({}) }, at)).toContain(
      'expiry',
    )
    const late = { ...before, expiry: before.expiry - DAY }
    expect(suggestedFields({ buyer: late, reasons: suggestedReasons({}) }, at)).not.toContain(
      'expiry',
    )
  })

  it("says whose words they are in the reason itself, for a page that doesn't read them", () => {
    expect(SUGGESTED_REASON).toContain("Avow's suggestion")
  })
})

describe('the suggestion beside the setup choices', () => {
  it('reads back as it was published', () => {
    const published = toWire({ ...NO_SETUP_CHOICES, budget: true, suggested })
    expect(parseSetupChoices(published)).toEqual({ ...NO_SETUP_CHOICES, budget: true, suggested })
  })

  it('is absent where a deployment says nothing, and alone is lost where it reads as nothing', () => {
    expect(parseSetupChoices({ budget: true })).not.toHaveProperty('suggested')
    const wire = toWire(suggested) as Record<string, unknown>
    for (const bad of [
      null,
      'yes',
      { ...wire, days: 30 },
      { ...wire, pricePerBooking: '0' },
      { ...wire, pricePerBooking: dollars(1201).toString() },
    ]) {
      const read = parseSetupChoices({ budget: true, options: true, suggested: bad })
      expect(read).toEqual({ budget: true, options: true, businessOptional: false })
    }
  })
})
