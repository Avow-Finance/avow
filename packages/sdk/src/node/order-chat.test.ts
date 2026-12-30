import { describe, expect, it } from 'vitest'
import type { WantReceipt } from '../sandbox/want.js'
import { businessNamer, maybeTestBusiness } from './business-words.js'
import { orderChat } from './order-chat.js'

const NOW = 1_800_000_000n
const terms = {
  item: 'H100 hour',
  quantity: 20,
  unitPrice: 2_200_000n,
  price: 44_000_000n,
  payment: { route: 'transfer', dueBy: NOW + 700_000n },
  reserve: 8_800_000n,
  deliverBy: NOW + 3600n,
  acceptBy: NOW + 300n,
  freeCancelBy: NOW + 900n,
  lateCancellation: 8_800_000n,
  noShow: 8_800_000n,
  contestWindow: 600n,
  releaseDate: NOW + 90_000n,
} as WantReceipt

const chat = (
  status: string,
  o: { now?: bigint; supplier?: string; unread?: boolean; registered?: string } = {},
) => {
  const namer = businessNamer(new Map([['sandbox-t', 'Tinderbrook (test business)']]))
  return orderChat({
    order: { status, reserve: { acceptBy: terms.acceptBy } },
    terms,
    receipt: 'https://try.example/#receipt=x',
    supplier: o.supplier ?? 'sandbox-t',
    registered: o.registered ?? null,
    agentKey: `0x${'1a'.repeat(20)}`,
    listed: terms.price,
    told: {
      name: o.unread ? maybeTestBusiness : namer.aloud,
      unread: o.unread ?? false,
      testName: namer.testName,
      words: namer.words,
      now: o.now ?? NOW,
      offsetAt: () => 540,
    },
    rest: ['Call order again to hear whether it accepted.'],
  })
}

describe('a funded order for a chat', () => {
  it('names a seller by the name it registered, and says no check has verified it', () => {
    const named = chat('accepted', { supplier: 'sandbox-h', registered: 'Hillside GPU' })
    expect(named.text).toContain(
      'Booked with sandbox business "Hillside GPU", which no check has verified',
    )
    expect(named.facts.sellerShown).toEqual({
      name: '"Hillside GPU"',
      label: 'sandbox business, not verified',
    })
    expect(chat('accepted').facts.sellerShown).toEqual({
      name: '"Tinderbrook"',
      label: 'test business',
    })
    // With no name served the ID stands, and an unread list says it may be a test business.
    expect(chat('accepted', { supplier: 'sandbox-h', unread: true }).facts.sellerShown).toEqual({
      name: 'sandbox-h',
      label: 'sandbox business, not verified, and it may be a test business',
    })
  })

  it('says booked only once the seller accepted', () => {
    const accepted = chat('accepted')
    expect(accepted.text).toMatch(/^\*\*Booked with "Tinderbrook" \(test business\)\.\*\*/)
    expect(accepted.text).toContain('Nothing is due, since a test business delivers nothing')
    expect(accepted.facts).toMatchObject({ acceptance: 'accepted' })

    const waits = chat('reserved')
    expect(waits.text).toMatch(/^\*\*Not booked yet\.\*\* \$8\.80 is held with "Tinderbrook"/)
    expect(waits.text).not.toContain('Booked with')
    expect(waits.text).toContain('(UTC+9) to accept')
    expect(waits.text).toContain('Call order again to hear whether it accepted.')

    const missed = chat('reserved', { now: terms.acceptBy + 1n })
    expect(missed.text).toMatch(/^\*\*Not booked\.\*\*/)
    expect(missed.facts).toMatchObject({ acceptance: 'missed' })
  })

  it('says a seller may be a test business, and that nothing is due, while nobody can tell', () => {
    const [forPerson, forModel] = chat('accepted', { unread: true }).text.split(
      'The rest is for you.',
    )
    expect(forPerson).toContain(
      'Booked with sandbox business sandbox-t, which may be a test business.',
    )
    expect(forPerson).toContain('so this seller may be one. A test business delivers nothing')
    expect(forModel).toContain('no payment is due for now')
    expect(forModel).not.toContain('The price is paid')
  })

  it('never calls another business a test business or verified', () => {
    const { text } = chat('accepted', { supplier: 'sandbox-x' })
    expect(text).toContain('Booked with sandbox business sandbox-x, which no check has verified.')
    expect(text).not.toContain('test business')
  })
})
