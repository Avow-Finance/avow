import { refusalNextStep } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { SetupStanding } from '../sandbox/setup-request.js'
import { momentWords } from '../sandbox/time-words.js'
import { standingLines } from './set-up.js'

/** 04:30 UTC on Sat 12 Dec 2026, the deadline of a setup that waits. */
const EXPIRES = 1_797_049_800n

/** A setup that waits for the person, with only what `standingLines` reads. */
const waiting = {
  request: {
    status: { state: 'waiting' },
    terms: { business: { legalName: 'Zushi Labs' } },
    expiresAt: EXPIRES,
  },
  link: 'https://example.test/#setup-x',
  pairingCode: 'AB-12',
} as unknown as SetupStanding

describe('set-up status', () => {
  it("says the setup's deadline in the person's offset, as want and setup_status say it", () => {
    const [line] = standingLines(waiting, 540)
    expect(line).toBe(
      `The setup of "Zushi Labs" waits for your person until ${momentWords(EXPIRES, 540)}.`,
    )
    expect(line).toContain('Sat 12 Dec, 1:30 pm (UTC+9)')
  })

  it('names the business only where its page does', () => {
    const unnamed = (terms: object) =>
      standingLines({
        ...waiting,
        request: { ...waiting.request, id: 'ab'.repeat(16), terms: { business: {}, ...terms } },
      } as never)[0]
    expect(unnamed({ booking: {} })).toMatch(/^The setup of "Test business ABAB" waits/)
    expect(unnamed({})).toMatch(/^The setup of a new business waits/)
  })

  it('ends a setup Avow failed with what to do next, and a lapsed one with its own words alone', () => {
    const ended = (status: unknown) => standingLines({ ...waiting, request: { status } } as never)
    const [failed] = ended({ state: 'failed', at: EXPIRES, reason: 'setup.proof_reverted' })
    expect(failed).toMatch(/^The setup didn't finish/)
    expect(failed?.endsWith(refusalNextStep('setup.proof_reverted') as string)).toBe(true)
    const [cancelled] = ended({
      state: 'cancelled',
      at: EXPIRES,
      reason: 'setup.cancelled_by_person',
    })
    expect(cancelled).toContain(refusalNextStep('setup.cancelled_by_person'))
    expect(ended({ state: 'expired', at: EXPIRES })).toEqual([
      'The setup lapsed before anyone approved it, so nothing was set up. Start it again for a new link.',
    ])
  })

  it('says it in UTC, in the same form, when no want gave an offset', () => {
    const [line] = standingLines(waiting)
    expect(line).toContain('Sat 12 Dec, 4:30 am (UTC)')
    expect(line).not.toMatch(/T\d{2}:\d{2}|\.000Z/)
  })
})
