import { describe, expect, it } from 'vitest'
import { APPROVAL_DECLINE_COOLDOWN } from './approval-request.js'
import { dollars } from './demo.js'
import { checkMandate, type MandateCheckInput } from './mandate.js'
import { TESTNET_DEMO_PROFILE } from './profiles.js'
import {
  asksAPerson,
  isSameItem,
  parseSameItemAnswer,
  parseSameItemQuery,
  sameItemAsk,
  sameItemAskFor,
  sameItemQueryOf,
  TURNED_DOWN_LASTS,
} from './same-item.js'
import { type ServiceOfferVersion, serviceOfferTerms } from './service.js'
import { ARBITER, demoMandate, id, NOW, newKey, PAYEE, TOKEN } from './test-helpers.js'
import type { Mandate } from './types.js'
import { toWire } from './wire.js'

const agent = newKey()
const asks: Mandate = {
  ...demoMandate(newKey().address, agent.address),
  categories: ['service'],
  approvalRule: { kind: 'above', amount: dollars(30) },
  approvalAbovePrice: dollars(30),
}
const { approvalAbovePrice: _ask, ...unasked } = asks
const reserveOnly: Mandate = unasked
const never: Mandate = { ...unasked, approvalRule: { kind: 'never' } }
const nothing = { unasked: 0n, turnedDownAt: null }

const offer = (units: number) => {
  const version: ServiceOfferVersion = {
    supplier: 'biz_supplier',
    item: { name: 'H100 hour', summary: 'One hour of one H100' },
    currency: 'USD',
    unitPrice: 2_200_000n,
    rules: {
      evidence: 'The hours run are listed in a file',
      leadTime: 86_400n,
      maxPerBooking: 100,
      dailyCapacity: 200,
      freeCancelWindow: 7_200n,
      lateCancellationBps: 0,
      noShowBps: 2_000,
      payment: { route: 'transfer', dueAfterDelivery: 86_400n },
    },
  }
  return serviceOfferTerms(version, units, NOW, { arbiter: ARBITER, day90SupplierShareBps: 5_000 })
}

describe('the same item, bought a moment ago', () => {
  it('asks once what was booked unasked and the new price pass the amount together', () => {
    // The booking that got through: 24 hours at $52.80 turned into two of $26.40.
    const half = 26_400_000n
    expect(sameItemAsk(asks, half, nothing)).toBeNull()
    expect(sameItemAsk(asks, half, { ...nothing, unasked: half })).toEqual({
      because: 'adds_up',
      total: 52_800_000n,
      above: dollars(30),
    })
    expect(sameItemAsk(asks, dollars(10), { ...nothing, unasked: dollars(20) })).toBeNull()
    expect(sameItemAsk(asks, dollars(10) + 1n, { ...nothing, unasked: dollars(20) })).not.toBeNull()
  })

  it('adds nothing up for a mandate that asks above no price', () => {
    const lately = { ...nothing, unasked: dollars(1_000) }
    expect(sameItemAsk(reserveOnly, dollars(1), lately)).toBeNull()
    expect(sameItemAsk(never, dollars(1), lately)).toBeNull()
  })
})

describe('the same item, turned down in the last day', () => {
  const lately = { ...nothing, turnedDownAt: NOW - 60n }

  it('asks whatever the size, and never under a mandate that never asks', () => {
    expect(sameItemAsk(asks, 1n, lately)).toEqual({ because: 'turned_down', at: NOW - 60n })
    expect(sameItemAsk(reserveOnly, 1n, lately)).not.toBeNull()
    expect(asksAPerson(never)).toBe(false)
    expect(sameItemAsk(never, dollars(1_000), lately)).toBeNull()
  })

  it('lasts as long as the wait before the agent asks about the same size again', () => {
    expect(TURNED_DOWN_LASTS).toBe(APPROVAL_DECLINE_COOLDOWN)
  })
})

describe('the mandate check', () => {
  const check = (mandate: Mandate, sameItem: MandateCheckInput['sameItem'], units = 12) =>
    checkMandate({
      mandate,
      request: {
        commitmentId: id('same item'),
        agentKey: agent.address,
        supplier: 'biz_supplier',
        payee: PAYEE,
        category: 'service',
        terms: offer(units),
      },
      token: TOKEN,
      openReserves: 0n,
      committedInPeriod: 0n,
      sameItem,
      beganAsBudget: false,
      revoked: false,
      now: NOW,
      profile: TESTNET_DEMO_PROFILE,
    }).reason

  it('hands the booking to a person, and lets no refusal through', () => {
    const why = { because: 'turned_down', at: null } as const
    expect(check(asks, null)).toBe('approved')
    expect(check(asks, 'not_read')).toBe('approved')
    expect(check(asks, why)).toBe('approval.human_required')
    expect(check({ ...asks, capPerCommitment: 1n }, why)).toBe('mandate.over_commitment_cap')
  })

  it('never makes a mandate ask whose person signed that it never does', () => {
    expect(check(never, { because: 'turned_down', at: null })).toBe('approved')
  })
})

describe('what an agent hears and sends', () => {
  it('gives the figure and the time only where all of it was its own', () => {
    const sum = { because: 'adds_up', total: 52_800_000n, above: dollars(30) } as const
    const no = { because: 'turned_down', at: NOW } as const
    expect(sameItemAskFor(sum, true)).toEqual(sum)
    expect(sameItemAskFor(sum, false)).toEqual({ ...sum, total: null })
    expect(sameItemAskFor(no, false)).toEqual({ because: 'turned_down', at: null })
    expect(sameItemAskFor(null, false)).toBeNull()
  })

  it('compares an item as purchases do, by its seller and its name', () => {
    const one = { supplier: 'biz_a', item: 'H100 hour' }
    expect(isSameItem(one, { supplier: 'biz_a', item: ' h100  HOUR ' })).toBe(true)
    expect(isSameItem(one, { supplier: 'biz_b', item: 'H100 hour' })).toBe(false)
    expect(isSameItem(one, { supplier: 'biz_a', item: 'H100 half hour' })).toBe(false)
  })

  it('reads back what it wrote, and nothing else', () => {
    const query = sameItemQueryOf('biz_supplier', offer(12), id('one'))
    expect(query).toEqual({
      supplier: 'biz_supplier',
      item: 'H100 hour',
      price: 26_400_000n,
      excluding: id('one'),
    })
    expect(parseSameItemQuery(toWire(query))).toEqual({ ok: true, value: query })
    expect(parseSameItemQuery({ ...(toWire(query) as object), more: 1 }).ok).toBe(false)
    const answers = [
      null,
      { because: 'adds_up', total: null, above: dollars(30) },
      { because: 'turned_down', at: NOW },
    ]
    for (const asked of answers) {
      const answer = { mandateHash: id('mandate'), asks: asked }
      expect(parseSameItemAnswer(toWire(answer))).toEqual({ ok: true, value: answer })
    }
    expect(parseSameItemAnswer({ mandateHash: id('mandate'), asks: { because: 'x' } }).ok).toBe(
      false,
    )
  })
})
