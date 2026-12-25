import { describe, expect, it } from 'vitest'
import {
  afterLateCancelWords,
  beforeCancelWords,
  type CancellationTerms,
  cancellationStanding,
  cancellationTermsWords,
  lateWindowOf,
} from './cancellation.js'

const T = 1_800_000_000n
const MINUTE = 60n
const HOUR = 3_600n

/** The demo booking: $384 for 192 H100 hours, a $76.80 reserve and 15 minutes free. */
const DEMO: CancellationTerms = {
  amount: 76_800_000n,
  freeCancelBy: T + 15n * MINUTE,
  chargeDeadline: T + 25n * HOUR,
  releaseDate: T + 25n * HOUR,
  contestWindow: 10n * MINUTE,
  charges: [
    { kind: 'lateCancellation', most: 76_800_000n, earliest: T + 15n * MINUTE },
    { kind: 'noShow', most: 76_800_000n, earliest: T + HOUR },
  ],
}
const at = (unix: bigint) => `T+${(unix - T) / MINUTE}m`
const accepted = { ...DEMO, state: 'accepted' as const, hasReport: false }

describe('what cancelling costs', () => {
  it('opens the late window when free cancellation ends and closes it at the delivery deadline', () => {
    expect(lateWindowOf(DEMO)).toEqual({ opens: T + 15n * MINUTE, closes: T + HOUR })
    expect(lateWindowOf({ ...DEMO, charges: DEMO.charges.slice(0, 1) }).closes).toBe(
      DEMO.chargeDeadline,
    )
  })

  it('says cancelling is free in the first 15 minutes, who cancels, and that the whole reserve comes back', () => {
    const s = cancellationStanding(accepted, T + MINUTE)
    expect(s).toMatchObject({ kind: 'free', until: T + 15n * MINUTE })
    const words = beforeCancelWords(s, at)
    expect(words).toContain('free until T+15m')
    expect(words).toContain('the whole $76.80 reserve comes back')
    expect(words).toContain("Your agent's key can't cancel on the lock")
    // A booking the seller hasn't accepted yet is free to cancel too.
    expect(cancellationStanding({ ...accepted, state: 'reserved' }, T).kind).toBe('free')
  })

  it('says a cancellation after 15 minutes is late and can cost up to $76.80, and why', () => {
    const s = cancellationStanding(accepted, T + 20n * MINUTE)
    expect(s).toMatchObject({ kind: 'late', most: 76_800_000n, until: T + HOUR })
    const words = beforeCancelWords(s, at) ?? ''
    expect(words).toContain('cancelling now is late and can cost up to $76.80')
    expect(words).toContain('late-cancellation charge the terms let the seller report')
    expect(words).toContain('$76.80 reserve')
    expect(words).toContain('counts as late until T+60m')
  })

  it('says a late cancellation costs nothing when the terms set no late charge', () => {
    const terms = { ...accepted, charges: DEMO.charges.slice(1) }
    const words = beforeCancelWords(cancellationStanding(terms, T + 20n * MINUTE), at) ?? ''
    expect(words).toContain('no late-cancellation charge')
    expect(words).not.toContain('can cost')
  })

  it('says a cancellation after the delivery deadline no longer changes the charge', () => {
    const s = cancellationStanding(accepted, T + 2n * HOUR)
    expect(s).toMatchObject({ kind: 'too_late', noShow: 76_800_000n })
    const words = beforeCancelWords(s, at) ?? ''
    expect(words).toContain('A no-show could be reported from T+60m')
    expect(words).toContain('no longer changes what can be charged')
    expect(words).toContain('no-show of up to $76.80 until T+1500m')
    // A GPU booking's no-show opens after its grace period, which is no delivery deadline.
    expect(words).not.toContain('delivery deadline')
  })

  it('has nothing to cancel once a report stands, a charge is pending or the commitment ended', () => {
    for (const held of [
      { ...accepted, hasReport: true },
      { ...accepted, state: 'charge_pending' as const },
      { ...accepted, state: 'released' as const },
      { ...accepted, state: 'reserved' as const, hasReport: false },
    ]) {
      const s = cancellationStanding(held, T + 20n * MINUTE)
      expect(s.kind).toBe('closed')
      expect(beforeCancelWords(s, at)).toBeNull()
    }
    expect(cancellationStanding(accepted, T + 25n * HOUR).kind).toBe('closed')
  })
})

describe('after a late cancellation', () => {
  const words = afterLateCancelWords(DEMO, T + 20n * MINUTE, at).join(' ')

  it('says the reserve stays in the lock and comes back whole if nothing is reported', () => {
    expect(words).toContain('recorded your business')
    expect(words).toContain('counts as late')
    expect(words).toContain('$76.80 reserve stays in your business')
    expect(words).toContain('the whole $76.80 comes back at T+1500m')
  })

  it('says only the seller can ask for a charge, how much and until when', () => {
    expect(words).toContain('Only the seller can ask for a charge')
    expect(words).toContain('up to $76.80 and until T+1500m')
    expect(words).toContain('against its own record of when your business cancelled')
    expect(words).toContain('everything above the charge comes back')
  })

  it('says how the business contests a charge, without calling a contest anything more', () => {
    expect(words).toContain('contest window closes, 10 minutes after Avow confirms it')
    expect(words).toContain('contests it with its root key')
    expect(words).toContain('the ordinary way to disagree with one')
    expect(words).not.toMatch(/misconduct|fraud|bad faith|guilty/i)
  })

  it('says a late cancellation costs nothing where the terms set no late charge', () => {
    const none = afterLateCancelWords({ ...DEMO, charges: [] }, T + 20n * MINUTE, at)
    expect(none).toHaveLength(1)
    expect(none[0]).toContain('costs nothing from the reserve')
  })
})

describe('the terms as a booking tells them', () => {
  it('says until when it holds the reserve and cancelling is free, what it can cost and who cancels', () => {
    expect(cancellationTermsWords(DEMO, at)).toEqual([
      'Your lock holds $76.80 until T+1500m, then it comes back if nothing was charged.',
      "Cancelling is free until T+15m. After that the seller can ask for up to $76.80 of it for a late cancellation or a no-show. Only your person can cancel, in Avow's console.",
    ])
  })

  it('names each charge apart when they differ, and none the terms leave out', () => {
    const said = (charges: typeof DEMO.charges) =>
      cancellationTermsWords({ ...DEMO, charges }, at)[1]
    const late = DEMO.charges.filter((c) => c.kind === 'lateCancellation')
    const noShow = DEMO.charges.filter((c) => c.kind === 'noShow')
    expect(said([...late, ...noShow.map((c) => ({ ...c, most: c.most / 2n }))])).toContain(
      'up to $76.80 of it for a late cancellation, or up to $38.40 of it for a no-show.',
    )
    expect(said(noShow)).toContain('can ask for up to $76.80 of it for a no-show.')
    expect(said([])).toContain('The terms set no charge after that.')
  })
})
