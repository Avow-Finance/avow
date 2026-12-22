import { describe, expect, it } from 'vitest'
import {
  isPurchaseId,
  newPurchaseId,
  type PurchaseAsk,
  parsePurchaseOpened,
  parsePurchases,
  purchaseIdOf,
  purchaseOpenJson,
  purchaseWordsKey,
  samePurchaseAsk,
} from './purchase.js'
import { toWire } from './wire.js'

const ask = (change: Partial<PurchaseAsk> = {}): PurchaseAsk => ({
  words: '8 hours of H100 time',
  supplier: 'sandbox-a',
  item: 'H100 hour',
  quantity: 8,
  ...change,
})
const commitmentId = `0x${'ab'.repeat(32)}` as const

describe('the same ask', () => {
  it('is the same words for the same quantity, whoever sells it and however it is spaced', () => {
    const again = ask({ words: ' 8 HOURS, of h100  time. ', supplier: 'sandbox-b', item: 'GPU' })
    expect(samePurchaseAsk(ask(), again)).toBe(true)
    expect(samePurchaseAsk(ask(), { ...again, quantity: 9 })).toBe(false)
    expect(samePurchaseAsk(ask(), { ...again, words: '8 hours of A100 time' })).toBe(false)
  })

  it('is the same quantity of the same item from the same supplier, whatever the words', () => {
    expect(samePurchaseAsk(ask(), ask({ words: null }))).toBe(true)
    expect(samePurchaseAsk(ask(), ask({ words: null, item: 'h100 HOUR' }))).toBe(true)
    expect(samePurchaseAsk(ask(), ask({ words: null, supplier: 'sandbox-b' }))).toBe(false)
    expect(samePurchaseAsk(ask({ words: null }), ask({ words: null, quantity: 1 }))).toBe(false)
  })

  it('never matches on words that say nothing', () => {
    expect(purchaseWordsKey(' ... ', 1)).toBeNull()
    expect(purchaseWordsKey(' !? ', 1)).toBeNull()
    expect(
      samePurchaseAsk(ask({ words: '!' }), ask({ words: '?', item: 'Another', quantity: 8 })),
    ).toBe(false)
  })

  it('tells a size with a point from one without', () => {
    expect(purchaseWordsKey('1.5 TB', 1)).not.toBe(purchaseWordsKey('15 TB', 1))
  })
})

describe('an intent id', () => {
  it('is 16 fresh bytes, or the first 16 of what already names the purchase', () => {
    expect(isPurchaseId(newPurchaseId())).toBe(true)
    expect(newPurchaseId()).not.toBe(newPurchaseId())
    expect(purchaseIdOf(`0x${'AB'.repeat(32)}`)).toBe('ab'.repeat(16))
    expect(() => purchaseIdOf('0xab')).toThrow(RangeError)
    expect(isPurchaseId('AB'.repeat(16))).toBe(false)
  })
})

describe('the requests and answers', () => {
  const body = {
    purchaseId: 'ab'.repeat(16),
    commitmentId,
    ask: ask(),
    expiresAt: 1_800_000_600n,
    match: { by: 'ask', after: null },
  }
  const standing = {
    purchaseId: 'ab'.repeat(16),
    ask: ask(),
    openedAt: 1_800_000_000n,
    yours: true,
    commitmentId,
    stage: { at: 'waiting', expiresAt: 1_800_000_600n },
  }

  it('reads what it writes, and refuses a field it does not know', () => {
    expect(purchaseOpenJson.parse(toWire(body))).toEqual(body)
    expect(purchaseOpenJson.safeParse(toWire({ ...body, price: 1 })).success).toBe(false)
    const by = { by: 'id', after: null }
    expect(purchaseOpenJson.safeParse(toWire({ ...body, match: by })).success).toBe(false)
    expect(
      purchaseOpenJson.safeParse(toWire({ ...body, ask: ask({ item: 'a\0b' }) })).success,
    ).toBe(false)
  })

  it('takes an opened attempt only for the commitment that was sent', () => {
    const answer = toWire({ opened: true, purchase: standing })
    expect(parsePurchaseOpened(answer, { commitmentId })).toEqual({
      ok: true,
      value: { opened: true, purchase: standing },
    })
    const other = `0x${'cd'.repeat(32)}` as const
    expect(parsePurchaseOpened(answer, { commitmentId: other }).ok).toBe(false)
    // An earlier purchase names a commitment of its own.
    expect(
      parsePurchaseOpened(toWire({ opened: false, purchase: standing }), { commitmentId: other })
        .ok,
    ).toBe(true)
  })

  it('refuses an approved stage whose subject is no disclosure', () => {
    const approved = {
      at: 'approved',
      approvedAt: 1n,
      expiry: 2n,
      acceptBy: 3n,
      termsHash: commitmentId,
      subject: null,
    }
    const list = (stage: object) => toWire({ purchases: [{ ...standing, stage }] })
    expect(parsePurchases(list(approved)).ok).toBe(true)
    expect(parsePurchases(list({ ...approved, subject: { section: 'price' } })).ok).toBe(false)
  })
})
