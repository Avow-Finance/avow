import { describe, expect, it } from 'vitest'
import { type Quoted, takePlace } from './service-quoted.js'

const NOW = 1_800_000_000n
const place = (orderId: string, o: Partial<Quoted> = {}): Quoted => ({
  orderId,
  item: 'Transcript',
  at: NOW,
  until: NOW + 900n,
  accepted: false,
  hashes: [],
  sale: { units: 2, price: 100_000_000n, deliverBy: NOW + 86_400n },
  ...o,
})

describe("an item's places for the day", () => {
  it('takes a place while one is free, and says when the soonest frees once none is', () => {
    const one = takePlace([], place('a'), 1, NOW)
    if (!('quoted' in one)) throw new Error('a place was free')
    expect(one.quoted.map((q) => q.orderId)).toEqual(['a'])
    expect(takePlace(one.quoted, place('b'), 1, NOW)).toEqual({ full: NOW + 900n })
  })

  it("replaces an order's own place with a later move's, keeping the agreements it signed", () => {
    const first = place('a', { hashes: [`0x${'11'.repeat(32)}`] })
    const later = place('a', {
      at: NOW + 60n,
      until: NOW + 1_200n,
      sale: { units: 3, price: 135_000_000n, deliverBy: NOW + 172_800n },
    })
    // The order already holds its place, so a full day doesn't refuse it.
    const held = takePlace([first], later, 1, NOW + 60n)
    if (!('quoted' in held)) throw new Error('the order holds its place')
    expect(held.quoted).toEqual([{ ...later, hashes: first.hashes }])
  })

  it('keeps an accepted place accepted when it is replaced', () => {
    const held = takePlace([place('a', { accepted: true })], place('a'), 1, NOW)
    if (!('quoted' in held)) throw new Error('the order holds its place')
    expect(held.quoted[0]?.accepted).toBe(true)
  })
})
