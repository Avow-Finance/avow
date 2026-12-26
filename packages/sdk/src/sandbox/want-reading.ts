import { formatUsd } from '@avow-finance/spec'
import { momentWords } from './time-words.js'
import type { Want } from './want.js'
import { countOf, near, numberWords, timeUnitOf } from './want-numbers.js'
import { readAskedQuantity, soldByOf, unitWords } from './want-quantity.js'

/** When a want is needed by, saying when the time zone is the computer's, since nobody named one. */
function deliveryWords(want: Pick<Want, 'deliverBy' | 'offsetMinutes' | 'computerZone'>): string {
  const said = momentWords(want.deliverBy, want.offsetMinutes)
  return want.computerZone ? said.replace(/\)$/, ", this computer's time zone)") : said
}

/**
 * The delivery alone, for a want whose whole reading waits on an offer, or null when its person gave
 * the time zone. A day read in the computer's zone is always said, so a wrong one is caught.
 */
export const computerZoneReading = (want: Want): string | null =>
  want.computerZone ? `Delivered by ${deliveryWords(want)}.` : null

/**
 * How the agent read its person's want, in one plain line for its person, such as "8 H100s × 24
 * hours = 192 H100 hours, by Fri 18 Dec, 11:59 pm (UTC+9), at most $400."
 *
 * The total is in the unit `what` names, or for a `what` that names none in the unit of `fit`, the
 * item of the offer the want was checked against, so "H100" 192 against "Test H100 hour" reads
 * "192 H100 hours". The split into a count and a length shows only when the want carries its
 * person's words and the quantity is one count they gave times one length, and the thing counted
 * is said only where plain words are safe. Otherwise the line says the units alone.
 */
export const wantReading = (want: Want, fit: string | null = null): string =>
  `${wantCountWords(want, fit)}, by ${deliveryWords(want)}, at most ${formatUsd(want.maxTotal)}.`

/** How many of what a want asks for, as the person counted it, such as "8 H100s × 24 hours = 192 H100 hours". */
export function wantCountWords(
  want: Pick<Want, 'what' | 'quantity' | 'words'>,
  fit: string | null = null,
): string {
  const sold = timeUnitOf(want.what) === null && fit !== null ? soldByOf(fit) : null
  const said = unitWords(want.what, sold)
  const total = said === null ? countOf(want.quantity, want.what) : said.total(want.quantity)
  const read =
    said !== null && want.words !== undefined ? readAskedQuantity(want, want.words, sold) : null
  const split = read !== null && 'split' in read ? read.split : null
  const counted = split && said ? said.pieces(split.count) : null
  return split && counted
    ? `${counted} × ${numberWords(split.length)} ${split.unit}${near(split.length, 1) ? '' : 's'} = ${total}`
    : total
}
