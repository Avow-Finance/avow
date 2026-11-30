import { describe, expect, it } from 'vitest'
import { buyerApprovalWords } from './approval-rule.js'
import { dollars } from './demo.js'

describe("a buyer's approval rule in words", () => {
  it('says never, the reserve above an amount, or every booking, and never a price', () => {
    expect(buyerApprovalWords({ kind: 'never' })).toBe('Never')
    expect(buyerApprovalWords({ kind: 'above', amount: dollars(200) })).toBe('Reserve above $200')
    expect(buyerApprovalWords({ kind: 'above', amount: 12_500_000n })).toBe('Reserve above $12.50')
    expect(buyerApprovalWords({ kind: 'always' })).toBe('Every booking')
    for (const rule of [
      { kind: 'never' as const },
      { kind: 'above' as const, amount: dollars(200) },
      { kind: 'always' as const },
    ]) {
      expect(buyerApprovalWords(rule)).not.toMatch(/price|spend/i)
    }
  })
})
