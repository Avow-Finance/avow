import { describe, expect, it } from 'vitest'
import { readGpuBooking } from './mcp.js'

const one = [{ id: 'avow-demo-gpu' }]
const two = [{ id: 'avow-demo-gpu' }, { id: 'other-gpu' }]

describe("a plain GPU booking's inputs", () => {
  it('fills in only what was left out, as the tools say', () => {
    expect(readGpuBooking({}, one)).toEqual({
      gpu: 'H100',
      count: 8,
      hours: 1,
      supplier: 'avow-demo-gpu',
    })
    expect(readGpuBooking({ gpu: 'H200', count: 4, hours: 3, supplier: 'other-gpu' }, two)).toEqual(
      { gpu: 'H200', count: 4, hours: 3, supplier: 'other-gpu' },
    )
  })

  it('refuses a value of the wrong type instead of booking the default', () => {
    for (const [args, words] of [
      [{ count: '4' }, /count has to be a number/],
      [{ hours: '3' }, /hours has to be a number/],
      [{ gpu: 100 }, /gpu has to be a GPU model/],
      [{ supplier: 7 }, /supplier has to be/],
    ] as const) {
      expect(() => readGpuBooking(args, one)).toThrow(words)
    }
  })

  it('refuses to choose a supplier when the agent has more than one', () => {
    expect(() => readGpuBooking({}, two)).toThrow(
      /can book with avow-demo-gpu, other-gpu, so name the supplier/,
    )
    expect(() => readGpuBooking({}, [])).toThrow(/no supplier/)
  })
})
