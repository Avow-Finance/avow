import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { keepingCancellation } from './loop.js'
import {
  addCommitment,
  keepCancellation,
  loadCommitments,
  memoryStore,
  onLock,
  type StoredCommitment,
  storedCommitments,
} from './store.js'

const LOCK: Hex = '0x00000000000000000000000000000000000010c4'
const id = (b: string): Hex => `0x${b.repeat(32)}`
const made = (commitmentId: Hex, o: { lock?: Hex; chainId?: number; side?: 'supplier' } = {}) =>
  ({
    reference: {
      kind: 'commitment',
      chainId: o.chainId ?? 42431,
      lock: o.lock ?? LOCK,
      commitmentId,
      side: o.side ?? 'buyer',
      termsHash: id('11'),
    },
    amount: 1n,
    supplier: 'sandbox-1',
    mandateHash: id('22'),
    madeAt: 1n,
    price: 1n,
  }) satisfies StoredCommitment

describe("the commitments on the business's own lock", () => {
  it('leaves out and counts what names another lock, chain or side, and takes each id once', () => {
    const own = made(id('a1'))
    const { commitments, elsewhere } = onLock(
      [
        own,
        { ...own, amount: 9n },
        made(id('A1') as Hex),
        made(id('b2'), { lock: `0x${'66'.repeat(20)}` }),
        made(id('b3'), { chainId: 1 }),
        made(id('b4'), { side: 'supplier' }),
      ],
      { chainId: 42431, lock: LOCK },
    )
    expect(commitments).toEqual([own])
    expect(elsewhere).toBe(3)
  })
})

describe('a late cancellation', () => {
  it('is kept with the one commitment it cancelled, and every other record stays', async () => {
    const store = memoryStore()
    await store.write('state', JSON.stringify({ version: 1, commitments: [{ odd: true }] }))
    await addCommitment(store, made(id('a1')))
    await addCommitment(store, made(id('b2')))
    await keepCancellation(store, id('a1'), 77n)
    const kept = await loadCommitments(store)
    expect(kept.map((c) => c.cancelledAt)).toEqual([77n, undefined])
    expect((await storedCommitments(store)).unreadable).toEqual([{ odd: true }])
  })

  it('is kept once the loop hears Avow recorded it, and a folder it fails on stops nothing', async () => {
    const store = memoryStore()
    await addCommitment(store, made(id('a1')))
    const cancel = async () => ({ cancelledAt: 88n })
    expect(await keepingCancellation(store, cancel)(id('a1'))).toEqual({ cancelledAt: 88n })
    expect((await loadCommitments(store))[0]?.cancelledAt).toBe(88n)
    const broken = { ...store, read: async () => 'not json' }
    expect(await keepingCancellation(broken, cancel)(id('a1'))).toEqual({ cancelledAt: 88n })
  })
})
