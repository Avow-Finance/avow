import type { Client, Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Every read of the lock, by the function it calls. */
const asked = vi.hoisted(() => [] as string[])
vi.mock('viem/actions', async (original) => ({
  ...(await original<typeof import('viem/actions')>()),
  readContract: async (_client: unknown, call: { functionName: string }) => {
    asked.push(call.functionName)
    return call.functionName === 'token'
      ? TOKEN
      : { state: 1, kinds: 0, most: [], earliest: [], reportCount: 0 }
  },
}))
const { readBacking } = await import('./tempo.js')

const TOKEN: Hex = `0x${'70'.repeat(20)}`
const LOCK: Hex = `0x${'10'.repeat(20)}`
const ID: Hex = `0x${'a1'.repeat(32)}`

describe('reading a commitment on a lock', () => {
  beforeEach(() => {
    asked.length = 0
  })

  it("asks for the lock's token only when its caller hasn't read it", async () => {
    const client = {} as Client
    expect((await readBacking(client, LOCK, ID, 'buyer'))?.token).toBe(TOKEN)
    expect(asked).toEqual(['commitment', 'token'])
    asked.length = 0
    const told = await readBacking(client, LOCK, ID, 'buyer', { token: TOKEN, blockNumber: 5n })
    expect(told?.token).toBe(TOKEN)
    expect(asked).toEqual(['commitment'])
  })
})
