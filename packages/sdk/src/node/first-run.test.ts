import { unruledChargeSentence } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { outcomeLine } from './first-run.js'

const paused = (cause: 'contested' | 'referred' | 'unanswered') =>
  outcomeLine({
    kind: 'cancelled',
    charge: { amount: 10_000_000n, standing: { state: 'paused', cause } },
  })

describe('the first run’s last line for a paused charge', () => {
  it('says what the lock’s day-90 default does when nobody rules on a referred charge', () => {
    expect(paused('referred')).toBe(
      "The customer cancelled after work started. Your code reported the $10 charge, and it's paused for a ruling since Avow's records didn't support the report. If nobody rules by the lock's day-90 deadline, the lock gives the charge back to the customer in full, since Avow never confirmed it.",
    )
  })

  it('names both of the terms’ day-90 defaults for a contested charge, and never says nothing pays', () => {
    expect(paused('contested')).toContain(unruledChargeSentence('contested'))
    expect(paused('contested')).toContain("the terms' day-90 share of a charge Avow confirmed")
    for (const cause of ['contested', 'referred', 'unanswered'] as const) {
      expect(paused(cause)).toContain(unruledChargeSentence(cause))
      expect(paused(cause)).not.toMatch(/nothing pays/i)
    }
  })
})
