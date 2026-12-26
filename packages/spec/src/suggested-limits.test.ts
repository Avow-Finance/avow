import { describe, expect, it } from 'vitest'
import {
  dollars,
  type GivenLimits,
  NO_SETUP_CEILINGS,
  NO_SETUP_CHOICES,
  parseSetupChoices,
  type SetupBuyer,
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
  askAbovePrice: dollars(400),
  pricePeriodLimit: { amount: dollars(1200), period: 7n * DAY },
  days: 30n,
  sellers: ['sandbox-one', 'sandbox-two'],
}
const { sellers } = suggested
const now = 1_798_300_000n
const ceilings: SetupCeilings = {
  ...NO_SETUP_CEILINGS,
  capPerCommitment: dollars(3000),
  capOpenReserves: dollars(10_000),
  lifetime: 90n * DAY,
}
const c = { suggested, now, ceilings }
const at = { agentKey: `0x${'a'.repeat(40)}` as const, now, ceilings }
const filled = (given: GivenLimits) => suggestedBuyer(given, c)
const stands = (given: GivenLimits) => setupTermsProblem({ buyer: filled(given), seller: null }, at)

describe('the figures a deployment suggests', () => {
  it('fill in a whole proposal for a person who gave none', () => {
    expect(filled({})).toEqual({
      suppliers: sellers,
      capPerCommitment: dollars(1200),
      capOpenReserves: dollars(1200),
      approvalAbovePrice: dollars(400),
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
      priceLimit: dollars(60),
      approvalAbovePrice: dollars(50),
      pricePeriodLimit: { amount: dollars(70), period: DAY },
      expiry: now + 5n * DAY,
    }
    expect(filled(given)).toEqual(given)
  })

  it("stay within the deployment's ceilings", () => {
    const low = {
      ...ceilings,
      capPerCommitment: dollars(100),
      capOpenReserves: dollars(500),
      lifetime: 10n * DAY,
    }
    const buyer = suggestedBuyer({}, { ...c, ceilings: low })
    expect(buyer).toMatchObject({
      capPerCommitment: dollars(100),
      capOpenReserves: dollars(500),
      expiry: endOfUtcDay(now + 10n * DAY),
    })
    expect(setupTermsProblem({ buyer, seller: null }, { ...at, ceilings: low })).toBeNull()
  })

  it('never contradict one the person gave', () => {
    // Under these limits every booking the ask is for is refused already, so there's none to make.
    const week = { pricePeriodLimit: { amount: dollars(400), period: 7n * DAY } }
    expect(filled(week)).not.toHaveProperty('approvalAbovePrice')
    expect(filled({ priceLimit: dollars(400) })).not.toHaveProperty('approvalAbovePrice')
    expect(filled({ capOpenReserves: dollars(25) }).capPerCommitment).toBe(dollars(25))
    expect(filled({ capPerCommitment: dollars(1500) }).capOpenReserves).toBe(dollars(1500))
    for (const given of [
      week,
      { priceLimit: dollars(400) },
      { capOpenReserves: dollars(25) },
      { capPerCommitment: dollars(1500) },
      { approvalAbovePrice: dollars(1199) },
    ]) {
      expect(stands(given)).toBeNull()
    }
  })

  it('make up no figure where the ask the person gave leaves no room under the period', () => {
    const given = { approvalAbovePrice: dollars(2000) }
    expect(filled(given)).toMatchObject({
      approvalAbovePrice: dollars(2000),
      pricePeriodLimit: suggested.pricePeriodLimit,
    })
    expect(stands(given)).toMatchObject({ code: 'setup.terms_invalid' })
  })
})

describe("which limits a page may show as Avow's", () => {
  const read = (given: GivenLimits, reasons: Partial<SetupBuyerReasons>) => {
    const buyer = filled(given)
    return suggestedFields({ buyer, reasons: suggestedReasons(buyer, reasons) }, c)
  }
  const said = 'You said so'
  const unsaid = (buyer: SetupBuyer) => ({ buyer, reasons: suggestedReasons(buyer, {}) })

  it('are every one the person left out, and none they gave', () => {
    expect(read({}, {})).toEqual([...SUGGESTED_FIELDS])
    const rest = SUGGESTED_FIELDS.filter((f) => f !== 'approvalAbovePrice')
    const reason = { approvalAbovePrice: said }
    expect(read({ approvalAbovePrice: dollars(50) }, reason)).toEqual(rest)
    // The person's own figure that happens to match Avow's is still theirs.
    expect(read({ approvalAbovePrice: dollars(400) }, reason)).toEqual(rest)
    const week = { pricePeriodLimit: { amount: dollars(300), period: 7n * DAY } }
    expect(read(week, { pricePeriodLimit: said })).toEqual(
      rest.filter((f) => f !== 'pricePeriodLimit'),
    )
    const all = Object.fromEntries(SUGGESTED_FIELDS.map((f) => [f, said]))
    expect(read(filled({}) as GivenLimits, all)).toEqual([])
  })

  it("never include a figure of the agent's own under Avow's words", () => {
    const buyer = {
      ...filled({}),
      capOpenReserves: dollars(5000),
      approvalAbovePrice: dollars(900),
    }
    const fields = suggestedFields(unsaid(buyer), c)
    expect(fields).not.toContain('approvalAbovePrice')
    expect(fields).not.toContain('capOpenReserves')
    expect(fields).toContain('expiry')
    const others = { ...filled({}), suppliers: ['sandbox-one', 'sandbox-stranger'] }
    expect(suggestedFields(unsaid(others), c)).not.toContain('suppliers')
  })

  it('still include an end the agent set just before midnight', () => {
    const midnight = endOfUtcDay(now) + 1n
    const before = suggestedBuyer({}, { ...c, now: midnight - 1n })
    const at = { ...c, now: midnight + 5n }
    expect(suggestedFields(unsaid(before), at)).toContain('expiry')
    const late = { ...before, expiry: before.expiry - DAY }
    expect(suggestedFields(unsaid(late), at)).not.toContain('expiry')
  })

  it("says whose words they are in the reason itself, for a page that doesn't read them", () => {
    expect(SUGGESTED_REASON).toContain("Avow's suggestion")
  })
})

describe('the suggestion beside the setup choices', () => {
  it('reads back as it was published', () => {
    const choices = { ...NO_SETUP_CHOICES, budget: true, askAbovePrice: true, suggested }
    expect(parseSetupChoices(toWire(choices))).toEqual(choices)
    // The figures ask above a price, so they're none where a setup can't carry one.
    expect(parseSetupChoices(toWire({ ...choices, askAbovePrice: false }))).not.toHaveProperty(
      'suggested',
    )
  })

  it('is absent where a deployment says nothing, and alone is lost where it reads as nothing', () => {
    expect(parseSetupChoices({ budget: true })).not.toHaveProperty('suggested')
    const wire = toWire(suggested) as Record<string, unknown>
    for (const bad of [
      null,
      'yes',
      { ...wire, days: 30 },
      { ...wire, sellers: [] },
      { ...wire, sellers: undefined },
      { ...wire, askAbovePrice: '0' },
      { ...wire, askAbovePrice: dollars(1200).toString() },
    ]) {
      const read = parseSetupChoices({ budget: true, askAbovePrice: true, suggested: bad })
      expect(read).toEqual({ ...NO_SETUP_CHOICES, budget: true, askAbovePrice: true })
    }
  })
})
