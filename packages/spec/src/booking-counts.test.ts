import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BOOKING_STATES, type BookingState, bookingCounts } from './booking-counts.js'

const PAGE = join(import.meta.dirname, '../../../fern/docs/pages/price-limits.mdx')
const SHOWN = { price: 'Price', reserve: 'Reserve', held: 'Still held', nothing: 'Nothing' }
const statesWhere = (is: (state: BookingState) => boolean) => BOOKING_STATES.filter(is)

describe('what a booking counts toward each limit', () => {
  it('gives the price back only when no commitment was ever made', () => {
    expect(statesWhere((s) => bookingCounts(s).period === 'nothing')).toEqual([
      'ordered',
      'declined',
      'never_landed',
      'acceptance_missed',
      'never_accepted',
      'cancelled_after_deadline',
    ])
  })

  it('counts every reserve the key moved toward its payment limit, whatever became of it', () => {
    expect(statesWhere((s) => bookingCounts(s).payment === 'nothing')).toEqual([
      'ordered',
      'declined',
      'never_landed',
    ])
  })

  it('counts a reserve in a slice wherever the lock holds any of it, and while it can still land', () => {
    expect(statesWhere((s) => bookingCounts(s).openInSlices === 'reserve')).toEqual(
      statesWhere((s) => s === 'approved' || bookingCounts(s).open !== 'nothing'),
    )
  })

  it('is the table the price limits page shows, row for row', () => {
    const rows = readFileSync(PAGE, 'utf8')
      .split('## What each booking counts toward')[1]
      ?.split('\n## ')[0]
      ?.split('\n')
      .filter((line) => line.startsWith('| `'))
    expect(rows).toEqual(
      BOOKING_STATES.map((s) => {
        const c = bookingCounts(s)
        const cells = [c.period, c.open, c.openInSlices, c.payment].map((v) => SHOWN[v])
        return `| \`${s}\` | ${cells.join(' | ')} |`
      }),
    )
  })
})
