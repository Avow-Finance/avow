import { describe, expect, it } from 'vitest'
import { refusalCodeOf } from '../node/next-step.js'
import { holdsReserve, ReserveUnreported } from './landed-reserve.js'

describe('a reserve the lock took and Avow did not hear of', () => {
  it('says what is reserved, with whom and its receipt wherever the error alone is printed', () => {
    const cause = Object.assign(new Error('Not taken'), { reason: 'order.unknown' })
    const error = new ReserveUnreported(
      { supplier: 'sandbox-h', amount: 74_880_000n, receipt: 'https://example.test/#receipt=x' },
      cause,
    )
    expect(error.message).toContain('$74.88 is reserved with sandbox business sandbox-h')
    expect(error.message).toContain('Receipt: https://example.test/#receipt=x ')
    expect(error.message).toContain('reserves nothing more. Not taken.')
    expect(error.message).not.toMatch(/booked/i)
    expect(refusalCodeOf(error)).toBe('order.unknown')
  })

  it('counts money as held only while the seller may accept or has', () => {
    expect(['reserved', 'accepted'].every((s) => holdsReserve(s as 'reserved'))).toBe(true)
    expect(holdsReserve('released')).toBe(false)
    expect(holdsReserve(undefined)).toBe(false)
  })
})
