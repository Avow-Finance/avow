import { describe, expect, it } from 'vitest'
import type { SandboxServices } from '../sandbox/services.js'
import { ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import { readCounterArgs, readCounterFlags, threadMoveTools } from './thread-tools.js'

describe("a counter-offer's inputs", () => {
  it('read dollars, units and hours into the terms a move carries', () => {
    expect(readCounterArgs({ order: 'o1', unit_price: 42.5, quantity: 3, lead_hours: 36 })).toEqual(
      { orderId: 'o1', change: { unitPrice: 42_500_000n, quantity: 3, leadTime: 129_600n } },
    )
    expect(readCounterFlags(['o1', '--price', '42.50', '--lead-hours', '12'])).toEqual({
      order: 'o1',
      unit_price: 42.5,
      lead_hours: 12,
    })
  })

  it('refuse a counter-offer that changes nothing, or a value of the wrong kind', () => {
    expect(() => readCounterArgs({ order: 'o1' })).toThrow(/unit_price, quantity or lead_hours/)
    expect(() => readCounterArgs({ order: '' })).toThrow(/id of the thread order/)
    expect(() => readCounterArgs({ order: 'o1', unit_price: '40' })).toThrow(/dollars/)
    expect(() => readCounterArgs({ order: 'o1', quantity: 1.5 })).toThrow(/whole number/)
    expect(() => readCounterArgs({ order: 'o1', lead_hours: 0 })).toThrow(/above zero/)
    expect(() => readCounterFlags(['o1', '--colour', 'red'])).toThrow(/doesn't take --colour/)
    expect(() => readCounterFlags(['o1', '--price'])).toThrow(/takes a number/)
  })
})

describe("a thread move's refusal", () => {
  it('tells the agent what it can do when the day is full, since no tool declines a thread', async () => {
    const full = new ThreadMoveRefusal('capacity.exhausted', 'capacity', 'Every place is taken')
    const services = async () =>
      ({
        counterOffer: async () => {
          throw full
        },
      }) as unknown as SandboxServices
    const answer = await threadMoveTools(services).counter({ order: 'o1', unit_price: 40 })
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain("don't counter or accept now")
    expect(answer.text).not.toMatch(/decline the thread/)
  })
})
