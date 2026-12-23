import { describe, expect, it } from 'vitest'
import { threadProblem, threadStateAt } from './negotiation.js'
import { EXAMPLE_QUANTITY, receiptExample } from './receipt-example.js'
import { decodeReceiptToken, encodeReceiptToken } from './receipt-link.js'
import { type ServiceSubject, serviceOfferQuote } from './service.js'
import { checkSectionDisclosure } from './terms.js'

const AT = 1_900_000_000n
const LOCK = '0x00000000000000000000000000000000000010c4'
const example = receiptExample({
  at: AT,
  chainId: 42431,
  lock: LOCK,
  fundedIn: `0x${'ef'.repeat(32)}`,
  buyerBusinessId: 'sandbox-buyer',
  mandateHash: `0x${'cd'.repeat(32)}`,
  arbiter: '0x00000000000000000000000000000000000a4b17',
})

describe('the receipt example', () => {
  it('is 8 H100s for 24 hours, 192 GPU-hours opened at $1.76 against $2.20 and agreed at $2, so $384, with $76.80 held', () => {
    const subject = example.link.subject?.content as ServiceSubject
    expect(subject.quantity).toBe(EXAMPLE_QUANTITY)
    const at = (unitPrice: bigint) =>
      serviceOfferQuote({ ...example.thread.base, unitPrice }, EXAMPLE_QUANTITY)
    // Listed at $2.20, opened at $1.76, agreed at $2.
    expect(at(example.thread.base.unitPrice).total).toBe(422_400_000n)
    const moves = example.thread.moves.map((m) => m.move)
    expect(moves.map((m) => [m.kind, m.unitPrice])).toEqual([
      ['propose', 1_760_000n],
      ['counter', 2_000_000n],
      ['accept', 2_000_000n],
    ])
    expect(at(1_760_000n).total).toBe(337_920_000n)
    expect(at(2_000_000n)).toMatchObject({ total: 384_000_000n, reserve: 76_800_000n })
  })

  it('replays as a thread and agrees on the terms hash its link names, and its link travels as a token', () => {
    const domain = { chainId: 42431, verifyingContract: LOCK } as const
    expect(threadProblem(example.thread, domain)).toBeNull()
    expect(threadStateAt(example.thread, AT)).toMatchObject({
      status: 'agreed',
      termsHash: example.link.reference.termsHash,
    })
    const subject = example.link.subject
    if (!subject) throw new Error('no subject')
    expect(checkSectionDisclosure(subject, example.link.reference.termsHash)).toBeNull()
    expect(decodeReceiptToken(encodeReceiptToken(example.link))).toEqual({
      ok: true,
      value: example.link,
    })
  })

  it('leaves the thread and the terms salt out of its link, which the buyer keeps', () => {
    expect(Object.keys(example.link).sort()).toEqual(['fundedIn', 'reference', 'subject'])
    expect(example.link.subject?.salt).not.toBe(example.salt)
    expect(
      JSON.stringify(example.link, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ).not.toContain(example.salt.slice(2))
  })
})
