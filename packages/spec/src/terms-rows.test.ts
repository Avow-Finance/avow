import { describe, expect, it } from 'vitest'
import { testnetDemoTerms } from './demo.js'
import { plainTermsOf } from './terms.js'
import { termsRows, whenIn } from './terms-rows.js'
import { ARBITER, NOW, quotedJobTerms, START } from './test-helpers.js'

describe("a booking's rows", () => {
  it('show a GPU booking from the terms the agent would sign, its reserve among them', () => {
    const rows = termsRows(testnetDemoTerms(START, ARBITER), 'UTC', {
      supplier: 'biz_supplier',
      now: NOW,
    })
    const value = (label: string) => rows.find((r) => r.label === label)?.value
    expect(value('Starts')).toBe(whenIn(START, 'UTC'))
    expect(value('Supplier')).toBe('biz_supplier')
    expect(value('Reserve')).toMatch(/^\$[\d,.]+, held in your business's lock$/)
  })

  it('show version 3 terms as the booking they make', () => {
    const chained = quotedJobTerms()
    const extra = { supplier: 'biz_supplier', now: NOW }
    expect(termsRows(chained, 'Asia/Tokyo', extra)).toEqual(
      termsRows(plainTermsOf(chained), 'Asia/Tokyo', extra),
    )
  })
})
