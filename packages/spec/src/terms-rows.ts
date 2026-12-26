import { bookingTotal } from './booking-request.js'
import { isChainedTerms } from './dependencies.js'
import { GPU_RESERVATION } from './gpu-reservation.js'
import { JOB } from './job.js'
import { formatUsd } from './sandbox.js'
import { SERVICE } from './service.js'
import { plainTermsOf } from './terms.js'
import { quotedText, shownText } from './text.js'
import type { ChainedTerms, Terms } from './types.js'

/**
 * The rows a person reads for a booking's terms, which the agent's booking card, its chat answer
 * and the console's approval page all show the same way, since each builds them here. Every row
 * comes from the terms the agent would sign.
 */

export interface CardRow {
  label: string
  value: string
}

/** A moment in the person's zone and in UTC, as a card and its text say it back. */
export function bothZones(unix: bigint, zone: string): { local: string; utc: string } {
  const at = new Date(Number(unix) * 1000)
  const say = (timeZone: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(at)
  return { local: `${say(zone)} (${zone})`, utc: say('UTC') }
}

/** A moment as one row says it, in the person's zone and in UTC, or in UTC alone. */
export const whenIn = (unix: bigint, zone: string): string => {
  const t = bothZones(unix, zone)
  return zone === 'UTC' ? t.utc : `${t.local}, ${t.utc}`
}

/** A length of time in hours and minutes. */
export const lengthOf = (seconds: bigint): string => {
  const minutes = Number(seconds / 60n)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', m ? `${m} minute${m === 1 ? '' : 's'}` : '']
    .filter(Boolean)
    .join(' ')
}

/**
 * The rows for one booking's terms, under any template, in the person's zone, as they stood at
 * `now`. Version 3 terms show as the booking they make, since the rows are what the lock holds.
 */
export function termsRows(
  given: Terms | ChainedTerms,
  zone: string,
  extra: { supplier: string; now: bigint },
): CardRow[] {
  const t = isChainedTerms(given) ? plainTermsOf(given) : given
  const charge = (kind: string) => t.remedies.charges.find((c) => c.kind === kind)
  const late = charge('lateCancellation')
  const noShow = charge('noShow')
  const freeUntil = t.remedies.freeCancelBy
  const cancellation = [
    freeUntil <= extra.now ? 'No free cancellation' : `Free until ${whenIn(freeUntil, zone)}`,
    late ? `then ${formatUsd(late.amount)} to cancel` : '',
    noShow ? `${formatUsd(noShow.amount)} if not used` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const common = [
    { label: 'Total price', value: formatUsd(bookingTotal(t)) },
    { label: 'Reserve', value: `${formatUsd(t.backing.amount)}, held in your business's lock` },
    { label: 'Supplier', value: extra.supplier },
    { label: 'Cancellation', value: cancellation },
  ]
  switch (t.template) {
    case GPU_RESERVATION: {
      const { resource, windowStart, windowDuration } = t.subject
      return [
        { label: 'GPU', value: shownText(resource.gpu) },
        { label: 'Count', value: String(resource.count) },
        { label: 'Memory', value: 'Not stated in the terms' },
        { label: 'Starts', value: whenIn(windowStart, zone) },
        { label: 'Length', value: lengthOf(windowDuration) },
        { label: 'Region', value: shownText(resource.region) },
        { label: 'Price per GPU-hour', value: formatUsd(t.consideration.amount) },
        ...common,
      ]
    }
    case SERVICE:
      return [
        { label: 'Item', value: quotedText(t.subject.item.name) },
        { label: 'Quantity', value: String(t.subject.quantity) },
        { label: 'Delivery by', value: whenIn(t.subject.delivery.by, zone) },
        { label: 'Price per unit', value: formatUsd(t.consideration.amount) },
        ...common,
      ]
    case JOB:
      return [
        { label: 'Work', value: quotedText(t.subject.work.kind) },
        { label: 'Starts', value: whenIn(t.subject.startsAt, zone) },
        { label: 'Delivery by', value: whenIn(t.subject.deliverBy, zone) },
        ...common,
      ]
  }
}
