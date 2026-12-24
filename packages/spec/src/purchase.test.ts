import { describe, expect, it } from 'vitest'
import {
  comparePurchases,
  isPurchaseId,
  newPurchaseId,
  type PurchaseAsk,
  parsePurchaseOpened,
  parsePurchases,
  purchaseIdOf,
  purchaseKeys,
  purchaseOpenJson,
  purchaseTextKey,
  purchaseWordsKey,
  standingKeys,
} from './purchase.js'
import { toWire } from './wire.js'

const ask = (change: Partial<PurchaseAsk> = {}): PurchaseAsk => ({
  words: '8 hours of H100 time',
  asked: null,
  supplier: 'sandbox-a',
  item: 'H100 hour',
  quantity: 8,
  startsAt: null,
  place: null,
  ...change,
})
const compare = (a: PurchaseAsk, b: PurchaseAsk) => {
  const said = comparePurchases(purchaseKeys(a), purchaseKeys(b))
  // Which came first never matters.
  expect(comparePurchases(purchaseKeys(b), purchaseKeys(a))).toBe(said)
  return said
}
const commitmentId = `0x${'ab'.repeat(32)}` as const

describe('comparing two asks', () => {
  it('finds the same words for the same quantity, whoever sells it and however it is spaced', () => {
    const again = ask({ words: ' 8 HOURS  of h100\ttime ', supplier: 'sandbox-b', item: 'GPU' })
    expect(compare(ask(), again)).toBe('same')
    expect(compare(ask(), { ...again, quantity: 9 })).toBe('different')
    expect(compare(ask(), { ...again, words: '8 hours of A100 time' })).toBe('different')
  })

  it('finds the same quantity of the same item from the same supplier', () => {
    const named = ask({ words: null })
    expect(compare(ask(), named)).toBe('same')
    expect(compare(named, ask({ words: null, item: 'h100  HOUR' }))).toBe('same')
    expect(compare(named, ask({ words: null, supplier: 'sandbox-b' }))).toBe('different')
    expect(compare(named, ask({ words: null, quantity: 1 }))).toBe('different')
  })

  it('only calls the same goods in other words alike, so the person says which it is', () => {
    const airport = ask({ words: 'a courier to the airport', item: 'Courier', quantity: 1 })
    expect(compare(airport, { ...airport, words: 'a courier to Osaka' })).toBe('alike')
    // The want's words are the same, and the person's whole request isn't.
    const at = (line: string) => ({ ...airport, asked: purchaseTextKey(line) })
    expect(compare(at('to the airport by 3pm'), at('to the airport by 5pm'))).toBe('alike')
    expect(compare(at('to the airport by 3pm'), at('To the airport  by 3PM'))).toBe('same')
    expect(compare(at('to the airport by 3pm'), airport)).toBe('same')
  })

  it('is another purchase at another start time or place, whatever else is the same', () => {
    const at = ask({ startsAt: 9_000n, place: 'us-east' })
    expect(compare(at, ask({ startsAt: 9_000n, place: 'US-East' }))).toBe('same')
    expect(compare(at, ask({ startsAt: 9_001n, place: 'us-east' }))).toBe('different')
    expect(compare(at, ask({ startsAt: 9_000n, place: 'us-west' }))).toBe('different')
    // An ask that names neither says nothing against either.
    expect(compare(at, ask())).toBe('same')
  })

  it('evens out spacing and case, and no other mark', () => {
    const key = (words: string) => purchaseWordsKey(words, 1)
    for (const [a, b] of [
      ['C++ course', 'C# course'],
      ['size -5', 'size 5'],
      ['दाल', 'दिल'],
      ['1.5 TB', '15 TB'],
      ['A+ steel', 'A- steel'],
      ['paint, red', 'paint red'],
    ] as const) {
      expect(key(a), `${a} and ${b}`).not.toBe(key(b))
    }
    expect(key(' Red \n paint')).toBe(key('red paint'))
    expect(purchaseWordsKey('  ', 1)).toBeNull()
    expect(purchaseTextKey(' \t')).toBeNull()
  })

  it("matches another agent's purchase whose words it isn't told", () => {
    const theirs = { ask: ask({ words: null }), wordsKey: purchaseWordsKey(ask().words, 8) }
    const mine = purchaseKeys(ask({ supplier: 'sandbox-b' }))
    expect(comparePurchases(standingKeys(theirs), mine)).toBe('same')
    const reworded = purchaseKeys(ask({ words: 'GPU time' }))
    expect(comparePurchases(standingKeys(theirs), reworded)).toBe('alike')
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
    ask: ask({ asked: commitmentId, startsAt: 1_800_009_000n, place: 'us-east' }),
    expiresAt: 1_800_000_600n,
    match: { by: 'ask', after: null },
  }
  const standing = {
    purchaseId: 'ab'.repeat(16),
    ask: ask({ startsAt: 1_800_009_000n, place: 'us-east' }),
    wordsKey: commitmentId,
    openedAt: 1_800_000_000n,
    newestAt: 1_800_000_300n,
    recent: true,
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
      acceptedAt: null,
      termsHash: commitmentId,
      subject: null,
    }
    const list = (stage: object) => toWire({ purchases: [{ ...standing, stage }] })
    expect(parsePurchases(list(approved)).ok).toBe(true)
    expect(parsePurchases(list({ ...approved, subject: { section: 'price' } })).ok).toBe(false)
  })
})
