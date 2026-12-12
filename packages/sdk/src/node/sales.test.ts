import { describe, expect, it } from 'vitest'
import type { SalesReport } from '../sandbox/sales-report.js'
import { readSince, salesLines } from './sales.js'

const NOW = 1_900_000_000n
const iso = (s: bigint) => new Date(Number(s) * 1000).toISOString()

const report: SalesReport = {
  since: NOW - 3600n,
  reachesPastKept: false,
  sales: [
    {
      orderId: 'a',
      item: 'Summarisation',
      at: NOW - 1800n,
      units: 10,
      price: 185_000n,
      unitPrice: 18_500n,
      listedUnitPrice: 20_000n,
      state: 'accepted',
      deliverBy: NOW + 3600n,
    },
    {
      orderId: 'b',
      item: 'Summarisation',
      at: NOW - 60n,
      units: 1,
      price: 20_000n,
      unitPrice: 20_000n,
      listedUnitPrice: 20_000n,
      state: 'quoted',
      deliverBy: NOW + 3600n,
    },
  ],
  offers: [
    { item: 'Summarisation', listedUnitPrice: 20_000n, dailyCapacity: 500, committed: 1, held: 1 },
  ],
  due: [
    { orderId: 'a', item: 'Summarisation', units: 10, price: 185_000n, deliverBy: NOW + 3600n },
  ],
}

describe('avow-sandbox sales', () => {
  it('says what sold, the capacity committed and what is due, in plain lines', () => {
    expect(salesLines(report)).toEqual([
      `Since ${iso(NOW - 3600n)}, 1 sale was accepted, $0.185 in all.`,
      `  Summarisation, 10 units at $0.0185 each, listed now at $0.02, $0.185 in all. Accepted, deliver by ${iso(NOW + 3600n)}. Order a.`,
      '  Summarisation, 1 unit at $0.02 each, $0.02 in all. Quoted, waiting on the buyer to reserve and on this agent to accept, so nothing is committed yet. Order b.',
      'Capacity over the last day:',
      '  Summarisation at $0.02: 1 of 500 committed, and 1 more held by quotes that can still be funded.',
      '1 commitment to deliver, soonest first. Each stands whether or not a listener runs.',
      `  Summarisation, 10 units for $0.185, by ${iso(NOW + 3600n)}. Order a.`,
    ])
  })

  it('says when nothing sold or waits, and when the time asked is further back than kept', () => {
    expect(
      salesLines({ since: NOW, reachesPastKept: true, sales: [], offers: [], due: [] }),
    ).toEqual([
      `Nothing was quoted from this folder since ${iso(NOW)}.`,
      "The folder keeps a quote for a day and an accepted sale until it's due, so a sale already delivered more than a day ago isn't shown.",
      'Nothing accepted waits to be delivered.',
    ])
  })

  it('reads --since as a time, and refuses anything else', () => {
    expect(readSince([])).toEqual({ since: null })
    expect(readSince(['--since', '2026-12-11T09:00:00Z'])).toEqual({
      since: BigInt(Date.parse('2026-12-11T09:00:00Z') / 1000),
    })
    expect(readSince(['--since'])).toMatchObject({ error: expect.any(String) })
    expect(readSince(['--since', 'yesterday'])).toMatchObject({ error: expect.any(String) })
    expect(readSince(['--all'])).toMatchObject({ error: expect.any(String) })
  })
})
