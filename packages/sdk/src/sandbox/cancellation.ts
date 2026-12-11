import {
  type Charge,
  type ChargeKind,
  formatUsd,
  type LockTerms,
  type RailState,
  type Terms,
} from '@avow-finance/spec'
import { span } from './words.js'

/**
 * What a business's agent tells its person about cancelling one commitment: whether cancelling is
 * still free, and if not the most it can cost and why, and once a late cancellation is recorded,
 * what happens to the reserve, who may ask for a charge and until when, and how the business
 * contests one. It reads the enforceable fields the lock holds, so the same words come from the
 * terms before a booking and from the lock after one, and they never claim more than the lock does.
 */

/**
 * The fields the words read, with amounts in base units of the lock's token, or in micros of the
 * terms' currency when they come from the terms. The lock's own read, a `LockedBacking`, has them.
 */
export interface CancellationTerms
  extends Pick<
    LockTerms,
    'amount' | 'freeCancelBy' | 'chargeDeadline' | 'releaseDate' | 'contestWindow'
  > {
  charges: readonly Charge[]
}

/** The fields the words read, from a booking's version 2 or 3 terms, its amounts in micros. */
export function cancellationTermsOf(
  terms: Pick<Terms, 'remedies' | 'resolution' | 'backing'>,
): CancellationTerms {
  const { remedies, resolution, backing } = terms
  return {
    amount: backing.amount,
    freeCancelBy: remedies.freeCancelBy,
    chargeDeadline: remedies.chargeDeadline,
    releaseDate: backing.releaseDate,
    contestWindow: resolution.contestWindow,
    charges: remedies.charges.map((c) => ({ kind: c.kind, most: c.amount, earliest: c.earliest })),
  }
}

/**
 * When a cancellation counts as late: from the end of free cancellation until a no-show can be
 * reported, or the charge deadline when the terms set no no-show charge. Avow records a
 * cancellation only inside it, since before it the business cancels on the lock and after it a
 * cancellation no longer changes what can be charged.
 */
export function lateWindowOf(t: {
  freeCancelBy: bigint
  chargeDeadline: bigint
  charges: readonly { kind: ChargeKind; earliest: bigint }[]
}): { opens: bigint; closes: bigint } {
  const noShow = t.charges.find((c) => c.kind === 'noShow')
  return { opens: t.freeCancelBy, closes: noShow ? noShow.earliest : t.chargeDeadline }
}

const most = (t: CancellationTerms, kind: 'lateCancellation' | 'noShow') =>
  t.charges.find((c) => c.kind === kind)?.most ?? 0n

/**
 * Where cancelling one commitment stands at `now`.
 *
 * - `free`: the business can cancel on its own lock and the whole reserve comes back.
 * - `late`: free cancellation has ended, and a cancellation now lets the seller report a
 *   late-cancellation charge of up to `most`.
 * - `too_late`: the late window has closed, so a cancellation no longer changes what can be charged.
 * - `closed`: a charge report stands, or the commitment has ended or isn't accepted, so there's
 *   nothing to cancel now.
 */
export type CancellationStanding =
  | { kind: 'free'; terms: CancellationTerms; until: bigint }
  | { kind: 'late'; terms: CancellationTerms; most: bigint; until: bigint }
  | { kind: 'too_late'; terms: CancellationTerms; noShow: bigint }
  | { kind: 'closed'; terms: CancellationTerms; state: RailState }

/**
 * Where cancelling stands for a commitment the lock holds in `state`, with a report standing or
 * not, at `now`. The lock takes a free cancellation while the commitment waits for the supplier or
 * is accepted with no report, before free cancellation ends, and Avow records a late one only for an
 * accepted commitment inside the late window.
 */
export function cancellationStanding(
  held: CancellationTerms & { state: RailState; hasReport: boolean },
  now: bigint,
): CancellationStanding {
  const { state, hasReport, ...terms } = held
  const open = state === 'reserved' || (state === 'accepted' && !hasReport)
  if (open && now < terms.freeCancelBy) {
    return { kind: 'free', terms, until: terms.freeCancelBy }
  }
  if (state !== 'accepted' || hasReport || now >= terms.chargeDeadline) {
    return { kind: 'closed', terms, state }
  }
  const window = lateWindowOf(terms)
  if (now < window.closes) {
    return { kind: 'late', terms, most: most(terms, 'lateCancellation'), until: window.closes }
  }
  return { kind: 'too_late', terms, noShow: most(terms, 'noShow') }
}

/** Says a moment, in the person's own time where a caller knows it. */
export type MomentWords = (unix: bigint) => string

/**
 * What the agent tells its person before cancelling: whether it's still free, and if not, the most
 * it can cost and why. Null when there's nothing to cancel.
 */
export function beforeCancelWords(s: CancellationStanding, at: MomentWords): string | null {
  const reserve = formatUsd(s.terms.amount)
  switch (s.kind) {
    case 'free':
      return `Cancelling is free until ${at(s.until)}. Your business cancels on its own lock with its root key, and the whole ${reserve} reserve comes back. Your agent's key can't cancel on the lock.`
    case 'late':
      return s.most > 0n
        ? `Free cancellation ended at ${at(s.terms.freeCancelBy)}, so cancelling now is late and can cost up to ${formatUsd(s.most)}. That's the late-cancellation charge the terms let the seller report against the ${reserve} reserve, and everything above it comes back. A cancellation counts as late until ${at(s.until)}.`
        : `Free cancellation ended at ${at(s.terms.freeCancelBy)}, so cancelling now is late, and the terms set no late-cancellation charge, so the whole ${reserve} reserve still comes back.`
    case 'too_late':
      return s.noShow > 0n
        ? `The delivery deadline passed at ${at(lateWindowOf(s.terms).closes)}, so cancelling no longer changes what can be charged. The seller can report a no-show of up to ${formatUsd(s.noShow)} until ${at(s.terms.chargeDeadline)}.`
        : `The time to cancel late ended at ${at(lateWindowOf(s.terms).closes)}, so cancelling no longer changes what can be charged.`
    case 'closed':
      return null
  }
}

/**
 * What the agent tells its person once Avow recorded a late cancellation at `cancelledAt`: what
 * happens to the reserve, that only the seller can ask for a charge and until when, and how the
 * business contests one. A contest is how a business disagrees with a charge, and nothing here
 * treats one as anything more.
 */
export function afterLateCancelWords(
  terms: CancellationTerms,
  cancelledAt: bigint,
  at: MomentWords,
): string[] {
  const reserve = formatUsd(terms.amount)
  const late = most(terms, 'lateCancellation')
  const back = `If the seller reports nothing, the whole ${reserve} comes back at ${at(terms.releaseDate)}.`
  if (late === 0n) {
    return [
      `Avow recorded your business's cancellation at ${at(cancelledAt)}, after free cancellation ended at ${at(terms.freeCancelBy)}. The terms set no late-cancellation charge, so it costs nothing from the reserve. ${back}`,
    ]
  }
  return [
    `Avow recorded your business's cancellation at ${at(cancelledAt)}, after free cancellation ended at ${at(terms.freeCancelBy)}, so it counts as late. The ${reserve} reserve stays in your business's lock for now.`,
    `Only the seller can ask for a charge, by reporting it on the lock with its signing key, up to ${formatUsd(late)} and until ${at(terms.chargeDeadline)}. Avow confirms a late-cancellation charge only against its own record of when your business cancelled, and once it does, everything above the charge comes back to your business. ${back}`,
    `A confirmed charge pays the seller once its contest window closes, ${span(terms.contestWindow)} after Avow confirms it. Your business contests it with its root key, through the SDK's contest, before Avow answers the report or inside that window. A contest pauses the charge for a ruling, and it's the ordinary way to disagree with one.`,
  ]
}

/**
 * What a booking's terms say about cancelling, told when the booking is made: until when it's free
 * and who cancels, what a late cancellation can cost and until when, that only the seller can ask
 * for a charge and against what record Avow confirms one, how the business contests a charge, and
 * when the reserve comes back with nothing charged.
 */
export function cancellationTermsWords(terms: CancellationTerms, at: MomentWords): string[] {
  const late = most(terms, 'lateCancellation')
  const noShow = most(terms, 'noShow')
  const { closes } = lateWindowOf(terms)
  const lateWords =
    late > 0n
      ? `From then until ${at(closes)} a cancellation is late, and only the seller can ask for a charge, by reporting it on the lock with its signing key, up to ${formatUsd(late)} of the reserve and until ${at(terms.chargeDeadline)}. Avow confirms a late-cancellation charge only against its own record of when your business cancelled, and everything above the charge comes back.`
      : 'After that the terms set no late-cancellation charge.'
  const noShowWords =
    noShow > 0n
      ? ` If nobody cancels and the delivery deadline passes, the seller can report a no-show of up to ${formatUsd(noShow)} instead.`
      : ''
  return [
    `To cancel for free, your person cancels from your business before ${at(terms.freeCancelBy)} and the whole ${formatUsd(terms.amount)} reserve comes back. Your agent's key can't cancel on the lock.`,
    `${lateWords}${noShowWords}`,
    `If the seller reports a charge your business disputes, the business contests it on its own lock with its root key, before Avow answers the report or within ${span(terms.contestWindow)} of Avow confirming it, which pauses the charge for a ruling. With nothing charged, the reserve comes back at ${at(terms.releaseDate)}.`,
  ]
}
