import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import { keySignsOnly } from './key-standing.js'

const A: Address = '0x0000000000000000000000000000000000000a11'
const scope = [{ target: A, selectorRules: [] }]
const reads = (enforceLimits: boolean, isScoped: boolean, scopes: unknown[]) =>
  keySignsOnly(
    {
      readContract: (async (c: { functionName: string }) =>
        c.functionName === 'getKey' ? { enforceLimits } : [isScoped, scopes]) as never,
    },
    A,
    A,
  )

describe('a key that only signs, as the keychain shows it', () => {
  it('may make no call and has its limits enforced', async () => {
    expect(await reads(true, true, [])).toBe(true)
  })

  it.each([
    ['its limits are off, so fees could burn money', false, true, []],
    ['it may make any call', true, false, []],
    ['it may call the lock', true, true, scope],
  ] as const)('is not one where %s', async (_why, limits, scoped, scopes) => {
    expect(await reads(limits, scoped, [...scopes])).toBe(false)
  })

  it('throws when the chain cannot be read, and never guesses', async () => {
    const readContract = (async () => {
      throw new Error('offline')
    }) as never
    await expect(keySignsOnly({ readContract }, A, A)).rejects.toThrow('offline')
  })
})
