import type { BlockEvent } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { eventSentence } from './event-words.js'

const where = {
  schemaVersion: '1',
  commitment: {
    chainId: 42431,
    lock: `0x${'11'.repeat(20)}`,
    commitmentId: `0x${'22'.repeat(32)}`,
  },
  source: 'block',
  at: 1_800_000_000n,
  blockNumber: 1n,
  transactionHash: `0x${'33'.repeat(32)}`,
  logIndex: 0,
  termsHash: `0x${'44'.repeat(32)}`,
  evidenceHash: `0x${'55'.repeat(32)}`,
}
const event = (fields: Record<string, unknown>) =>
  ({ ...where, ...fields }) as unknown as BlockEvent

describe('what an event the lock logged says', () => {
  it('says a late-cancellation report moved nothing, when Avow answers and that the business can contest', () => {
    const text = eventSentence(
      event({
        code: 'charge.reported',
        reportNumber: 1,
        kind: 'lateCancellation',
        kindCode: 0,
        amount: 76_800_000n,
        answerBy: 1_800_000_600n,
        contested: false,
      }),
    )
    expect(text).toContain('The seller reported a late-cancellation charge of $76.80')
    expect(text).toContain('Nothing has moved')
    expect(text).toContain('Avow answers by 2027-01-15T08:10:00.000Z')
    expect(text).toContain('your business can contest it')
  })

  it('says what came back when Avow confirmed, and when the charge pays', () => {
    const text = eventSentence(
      event({
        code: 'charge.confirmed',
        reportNumber: 1,
        amount: 76_800_000n,
        returned: { amount: 115_200_000n, state: 'paid' },
      }),
    )
    expect(text).toContain('Avow confirmed the $76.80 charge')
    expect(text).toContain('sent $115.20 back to your business')
    expect(text).toContain('when the contest window closes unless your business contests it first')
    expect(text).toContain('a charge your business already contested waits for a ruling instead')
  })

  it('says a contest pauses the charge, and calls it nothing more', () => {
    const text = eventSentence(
      event({
        code: 'charge.contested',
        reason: null,
        reasonCode: 0,
        statementHash: `0x${'66'.repeat(32)}`,
        pausedAt: 1_800_000_000n,
        returned: null,
      }),
    )
    // A contested charge Avow had confirmed pays the seller the terms' day-90 share if nobody rules.
    expect(text).toBe(
      "Your business contested the charge, so it waits for a ruling. If nobody rules within 90 days, the lock settles it by the terms' day-90 default.",
    )
    expect(text).not.toContain('nothing pays')
  })

  it('says the charge paid and the release with its cause', () => {
    expect(
      eventSentence(
        event({ code: 'charge.charged', amount: { amount: 76_800_000n, state: 'paid' } }),
      ),
    ).toContain('the lock sent $76.80 to the seller')
    expect(
      eventSentence(
        event({
          code: 'reserve.released',
          cause: 'reached_release_date',
          reason: null,
          reasonCode: 0,
          returned: { amount: 192_000_000n, state: 'paid' },
        }),
      ),
    ).toBe('The lock sent $192 back to your business at its release date, with nothing charged.')
  })
})
