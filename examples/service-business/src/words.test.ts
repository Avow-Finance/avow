import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MailboxOrder } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { HELP } from './commands.js'
import { jobOffer } from './offer.js'
import * as words from './words.js'

const EXAMPLE = join(import.meta.dirname, '..')
const version = { ...jobOffer(), supplier: 'test-seller' }
const order = {
  orderId: 'o1',
  buyer: { businessId: 'test-buyer' },
} as unknown as MailboxOrder
const url = (hash: string) => `https://explore.example/tx/${hash}`
const hash = `0x${'ab'.repeat(32)}` as const

/** Every sentence the app can say, with the README and the source it's in. */
const said = [
  words.businessLine('test-seller'),
  ...words.offerLines(version),
  ...words.SELLER_SPENDS,
  words.bookingNext(order),
  words.DEPENDENCY_CLAIM,
  ...words.whatBacksWhat('seller'),
  ...words.whatBacksWhat('buyer'),
  words.buyerSpends(version),
  words.sellStepLine(order, { step: 'compute', reservedIn: hash }, url),
  words.buyStepLine({ step: 'reserved', fundedIn: hash }, url),
  HELP,
]
const files = [
  'README.md',
  'src/seller.ts',
  'src/buyer.ts',
  'src/words.ts',
  'src/offer.ts',
  'src/commands.ts',
].map((f) => readFileSync(join(EXAMPLE, f), 'utf8'))

describe('what the app says', () => {
  it('uses none of the words product text never uses, and no em dash', () => {
    for (const text of [...said, ...files]) {
      expect(text).not.toMatch(/\b(bond|coverage|premium|claim|guarantee)s?\b/i)
      expect(text).not.toContain('—')
    }
  })

  it('calls every business a test business and never verified', () => {
    expect(words.businessLine('b')).toMatch(/test business no check has verified/)
    expect(words.offerLines(version)[0]).toMatch(/sandbox business no check has verified/)
    for (const text of [...said, ...files]) {
      for (const m of text.matchAll(/[^.]*\bverified\b[^.]*/gi)) {
        expect(m[0]).toMatch(/no check has verified/)
      }
    }
  })

  it('names test dollars before anything is booked or reserved', () => {
    expect(words.SELLER_SPENDS.join(' ')).toMatch(/reserves test dollars from your business's lock/)
    expect(words.bookingNext(order)).toMatch(/reserves test dollars/)
    expect(words.buyerSpends(version)).toMatch(/reserves \$10(\.00)? of test dollars/)
  })

  it('claims only what the dependency check proves, and backs no promise to deliver', () => {
    expect(words.DEPENDENCY_CLAIM).toMatch(
      /proves a matching booking was accepted when it was checked, and nothing after that/,
    )
    for (const side of ['seller', 'buyer'] as const) {
      expect(words.whatBacksWhat(side).join(' ')).toMatch(
        /promise to deliver the job rests on its word alone\. No reserve backs it/,
      )
    }
  })
})
