import { expect, it, vi } from 'vitest'
import type { SandboxServices } from '../sandbox/services.js'
import { heldBookings } from './mcp-held.js'

it('starts a kept booking once however many calls ask for it at the same moment', async () => {
  const id = 'c0'.repeat(16)
  const carryHeldPrice = vi.fn(() => new Promise<never>(() => {}))
  const mine = {
    heldPriceBooking: async () => ({ requestId: id }),
    carryHeldPrice,
  } as unknown as SandboxServices
  const held = heldBookings({
    services: async () => mine,
    buying: new Map(),
    landed: () => {},
    seeing: (run) => void run(new AbortController().signal),
    askLead: async () => ({ lead: '', opened: false }),
    telling: async () => {
      throw new Error('nothing is told here')
    },
    wait: 0,
    sellerWait: 0,
  })
  await Promise.all([held.follow(id), held.carryOn(id), held.follow(id)])
  expect(carryHeldPrice).toHaveBeenCalledTimes(1)
})
