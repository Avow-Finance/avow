import { type ServiceOfferVersion, toWire } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { salesReport } from './sales-report.js'
import { memoryStore } from './store.js'

const HOUR = 3600n
const NOW = 1_900_000_000n

/** A summarisation API at two cents a call, 500 calls a day. */
const offer: ServiceOfferVersion = {
  supplier: 'sandbox-seller',
  item: { name: 'Summarisation', summary: 'One document summarised in a paragraph' },
  currency: 'USD',
  unitPrice: 20_000n,
  rules: {
    evidence: 'The summary is returned in the response',
    leadTime: HOUR,
    maxPerBooking: 100,
    dailyCapacity: 500,
    freeCancelWindow: 0n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
}

/** A quote as the services file keeps it. */
const quote = (q: {
  orderId: string
  at: bigint
  until: bigint
  accepted: boolean
  units?: number
  price?: bigint
  deliverBy?: bigint
  counted?: boolean
}) => ({
  orderId: q.orderId,
  item: 'Summarisation',
  at: q.at,
  until: q.until,
  accepted: q.accepted,
  hashes: [],
  ...(q.counted === false
    ? {}
    : {
        sale: {
          units: q.units ?? 1,
          price: q.price ?? 18_000n,
          deliverBy: q.deliverBy ?? q.at + HOUR,
        },
      }),
})

async function folder(quoted: object[]) {
  const store = memoryStore()
  await store.write('services', JSON.stringify(toWire({ published: [offer], quoted })))
  return store
}

describe('the sales report', () => {
  it('says what sold, at what price beside the listing, what is committed and what is due', async () => {
    const store = await folder([
      // Accepted three hours ago at a bargained price, due in an hour.
      quote({
        orderId: 'a',
        at: NOW - 3n * HOUR,
        until: NOW - 2n * HOUR,
        accepted: true,
        units: 10,
        price: 185_000n,
        deliverBy: NOW + HOUR,
      }),
      // Quoted a minute ago, and the buyer can still reserve.
      quote({ orderId: 'b', at: NOW - 60n, until: NOW + 540n, accepted: false }),
      // Quoted earlier and never funded.
      quote({ orderId: 'c', at: NOW - 2n * HOUR, until: NOW - HOUR, accepted: false }),
      // Accepted at the listed price, due in ten minutes.
      quote({
        orderId: 'd',
        at: NOW - HOUR,
        until: NOW - 50n * 60n,
        accepted: true,
        price: 20_000n,
        deliverBy: NOW + 600n,
      }),
    ])
    const report = await salesReport(store, NOW)
    expect(report.since).toBe(NOW - 24n * HOUR)
    expect(report.reachesPastKept).toBe(false)
    expect(report.sales.map((s) => [s.orderId, s.state, s.unitPrice, s.price])).toEqual([
      ['a', 'accepted', 18_500n, 185_000n],
      ['c', 'lapsed', 18_000n, 18_000n],
      ['d', 'accepted', 20_000n, 20_000n],
      ['b', 'quoted', 18_000n, 18_000n],
    ])
    expect(report.sales.every((s) => s.listedUnitPrice === 20_000n)).toBe(true)
    expect(report.offers).toEqual([
      {
        item: 'Summarisation',
        listedUnitPrice: 20_000n,
        dailyCapacity: 500,
        committed: 2,
        held: 1,
      },
    ])
    expect(report.due.map((d) => [d.orderId, d.deliverBy])).toEqual([
      ['d', NOW + 600n],
      ['a', NOW + HOUR],
    ])
  })

  it('reports from the time given, and says when that is further back than the folder keeps', async () => {
    const store = await folder([
      quote({ orderId: 'old', at: NOW - 5n * HOUR, until: NOW - 4n * HOUR, accepted: true }),
      quote({ orderId: 'new', at: NOW - HOUR, until: NOW + HOUR, accepted: false }),
    ])
    const recent = await salesReport(store, NOW, NOW - 2n * HOUR)
    expect(recent.sales.map((s) => s.orderId)).toEqual(['new'])
    expect(recent.reachesPastKept).toBe(false)
    const long = await salesReport(store, NOW, NOW - 3n * 24n * HOUR)
    expect(long.sales.map((s) => s.orderId)).toEqual(['old', 'new'])
    expect(long.reachesPastKept).toBe(true)
  })

  it('leaves out a quote kept before sales were counted, and reads an empty folder', async () => {
    const store = await folder([
      quote({ orderId: 'x', at: NOW - 60n, until: NOW + 60n, accepted: false, counted: false }),
    ])
    const report = await salesReport(store, NOW)
    expect(report.sales).toEqual([])
    expect(report.offers[0]?.held).toBe(1)
    expect(await salesReport(memoryStore(), NOW)).toEqual({
      since: NOW - 24n * HOUR,
      reachesPastKept: false,
      sales: [],
      offers: [],
      due: [],
    })
  })
})
