import { describe, expect, it } from 'vitest'
import {
  parseSandboxLimitRefusal,
  retryWhen,
  SANDBOX_LIMIT_GENERAL,
  SANDBOX_LIMITS,
  sandboxLimitSentence,
  sandboxLimitText,
} from './sandbox-limits.js'

// 2026-12-02 06:00:00 UTC, which is 3 pm in Tokyo and 1 am in New York.
const NOW = 1_796_191_200n
const HOUR = 3600n

describe('sandbox limits in words', () => {
  it('words every limit as one plain sentence, with no number a setting can change', () => {
    for (const [name, sentence] of Object.entries(SANDBOX_LIMITS)) {
      expect(sentence, name).toMatch(/^[A-Z][^.]*\.$/)
      expect(sentence, name).not.toMatch(/\d|—|`|retryAt|_/)
      expect(sentence, name).not.toMatch(/\b(bond|coverage|premium|claim|guarantee)/i)
    }
    expect(SANDBOX_LIMIT_GENERAL).toMatch(/^[A-Z][^.]*\.$/)
  })

  it('names the two top-up limits apart from registering', () => {
    expect(SANDBOX_LIMITS.business_top_ups).toBe(
      "Each business gets one top-up a day, and yours has had today's.",
    )
    expect(SANDBOX_LIMITS.client_top_up_amount).toContain('top-up dollars')
  })

  it('gives the general sentence for a limit it does not know', () => {
    expect(sandboxLimitSentence('client_registrations')).toBe(SANDBOX_LIMITS.client_registrations)
    expect(sandboxLimitSentence('weekly_registrations')).toBe(SANDBOX_LIMIT_GENERAL)
    expect(sandboxLimitSentence('toString')).toBe(SANDBOX_LIMIT_GENERAL)
  })

  it('says when to try again in the reader’s own time zone, rounded up to the minute', () => {
    const at = (s: bigint, zone: string) => retryWhen(NOW + s, NOW, zone)
    expect(at(40n * 60n, 'Asia/Tokyo')).toBe('at 3:40 pm')
    expect(at(40n * 60n + 1n, 'Asia/Tokyo')).toBe('at 3:41 pm')
    expect(at(18n * HOUR + 12n * 60n, 'Asia/Tokyo')).toBe('tomorrow at 9:12 am')
    expect(at(18n * HOUR + 12n * 60n, 'America/New_York')).toBe('at 7:12 pm')
    expect(at(23n * HOUR, 'America/New_York')).toBe('tomorrow at 12:00 am')
    expect(at(33n * HOUR, 'Asia/Tokyo')).toBe('on Dec 4 at 12:00 am')
    expect(retryWhen(NOW, NOW, 'Asia/Tokyo')).toBe('now')
    expect(retryWhen(NOW - 1n, NOW, 'Asia/Tokyo')).toBe('now')
  })

  it('puts the limit and the time together as two sentences', () => {
    const refusal = {
      reason: 'sandbox.limit_reached',
      limit: 'business_top_ups',
      retryAt: NOW + 18n * HOUR + 12n * 60n,
    } as const
    expect(sandboxLimitText(refusal, { now: NOW, timeZone: 'Asia/Tokyo' })).toBe(
      "Each business gets one top-up a day, and yours has had today's. You can try again tomorrow at 9:12 am.",
    )
    expect(
      sandboxLimitText({ ...refusal, limit: 'monthly' }, { now: NOW, timeZone: 'Asia/Tokyo' }),
    ).toBe(`${SANDBOX_LIMIT_GENERAL} You can try again tomorrow at 9:12 am.`)
  })

  it('reads the limit and time a refusal adds, and nothing from another body', () => {
    const body = (error: object) =>
      JSON.parse(JSON.stringify({ error: { message: 'x', ...error } }))
    expect(
      parseSandboxLimitRefusal(
        body({ reason: 'sandbox.limit_reached', limit: 'client_amount', retryAt: '1796194800' }),
      ),
    ).toEqual({ reason: 'sandbox.limit_reached', limit: 'client_amount', retryAt: 1_796_194_800n })
    // A limit newer than this reader still reads, so its time still shows.
    expect(
      parseSandboxLimitRefusal(
        body({ reason: 'sandbox.limit_reached', limit: 'weekly', retryAt: '1' }),
      ),
    ).toMatchObject({ limit: 'weekly' })
    for (const error of [
      { reason: 'sandbox.limit_reached' },
      { reason: 'sandbox.limit_reached', limit: 'client_amount' },
      { reason: 'sandbox.limit_reached', limit: 'Client Amount', retryAt: '1' },
      { reason: 'sandbox.limit_reached', limit: 'client_amount', retryAt: 1 },
      { reason: 'sponsorship.rate_limited', limit: 'client_amount', retryAt: '1' },
    ]) {
      expect(parseSandboxLimitRefusal(body(error))).toBeNull()
    }
    expect(parseSandboxLimitRefusal(null)).toBeNull()
  })
})
