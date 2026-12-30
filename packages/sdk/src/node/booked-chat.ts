import { formatUsd, quotedText } from '@avow-finance/spec'
import { nearMomentWords } from '../sandbox/time-words.js'
import type { Want, WantReceipt } from '../sandbox/want.js'
import { wantCountWords } from '../sandbox/want-reading.js'
import { type Acceptance, type BookedHead, RECEIPT_SHOWS, STOP_DOES } from './booked-report.js'
import { SELLERS_NAMES } from './offer-search.js'

/** What stopping the agent takes and does, as the person reads it under the link. */
export const STOPS_AGENT =
  'Stopping this agent takes your passkey. It ends new commitments and cancels no booking.'

/**
 * A want's booking as a person reads it in a chat, in a few short lines: with whom, what and for how
 * much, when it's delivered, what's held and until when, then the receipt and the way to stop the
 * agent as links by name, since a receipt's address runs to over a thousand characters. The command
 * line prints `bookedLines` instead, where a link has to show its address. Everything the model needs
 * and the person doesn't follows in one paragraph for it alone.
 */

/** What the person hears when nobody can say whether the seller is a test business. */
const MAY_BE_TEST =
  "Avow's list of test businesses couldn't be read just now, so this seller may be one. A test business delivers nothing and bills nothing."

/** A Markdown link by name. An address of Avow's own holds no bracket or space to escape. */
const link = (name: string, url: string) => `[${name}](${url})`

export function bookedChat(o: {
  head: Omit<BookedHead, 'authorized'>
  receipt: WantReceipt
  /**
   * Whether the seller is one of Avow's test businesses, which bill nobody, or `unknown` when their
   * list couldn't be read. Then nothing here says a payment is due.
   */
  testBusiness: boolean | 'unknown'
  /** What the person asked for, or null where the folder no longer says. */
  want: Pick<Want, 'what' | 'quantity' | 'words'> | null
  /** The price the seller listed, said when the agent agreed less. */
  listed: bigint
  now: bigint
  offsetMinutes?: number | undefined
  /** What the agent chose between by itself, for the person to hear. */
  picked?: readonly string[]
  /** What the model hears after the lines, such as what came of the other quotes. */
  rest?: readonly string[]
}): string {
  const { head, receipt: r, now, offsetMinutes } = o
  const near = (unix: bigint) => nearMomentWords(unix, now, offsetMinutes)
  const held = formatUsd(head.reserved)
  const what =
    (o.want && wantCountWords(o.want, r.item)) ??
    `${r.quantity} unit${r.quantity === 1 ? '' : 's'} of ${quotedText(r.item)}`
  const down = o.listed > r.price ? `, down from ${formatUsd(o.listed)}` : ''
  const missed = head.acceptance === 'missed'
  const awaited = head.acceptance === 'awaited'
  const lead = {
    accepted: `**Booked with ${head.seller}.**`,
    awaited: `**Not booked yet.** ${held} is held with ${head.seller}. The seller has until ${near(r.acceptBy)} to accept, and the money comes back if it doesn't.`,
    missed: `**Not booked.** ${head.seller} didn't accept in time, so the ${held} held goes back to your business.`,
  }[head.acceptance]
  const lines = [
    lead,
    `${what}, ${formatUsd(r.price)}${down}.${missed ? '' : ` Delivery is by ${near(r.deliverBy)}.`}`,
    ...(missed
      ? []
      : [
          `${awaited ? 'Once it accepts, ' : ''}${held} ${awaited ? 'stays' : 'is'} held until ${near(r.releaseDate)}, and what isn't charged comes back.`,
          chargeWords(r, now, near),
        ]),
    ...(o.testBusiness === 'unknown' ? [MAY_BE_TEST] : []),
    ...(o.picked ?? []),
    `${link('Receipt', head.receipt)} · ${link('Stop this agent', head.stop)}`,
    STOPS_AGENT,
  ]
  const rest = [
    'The rest is for you. Send your person the lines above as they are, with each link by its name and never its address, and add nothing.',
    `If they want to share the receipt, tell them this first. ${RECEIPT_SHOWS}`,
    `The stop link stops new commitments. ${STOP_DOES}`,
    ...payWords(o, near),
    ...(o.rest ?? []),
    SELLERS_NAMES,
  ]
  return `${lines.join('\n\n')}\n\n${rest.join(' ')}`
}

/**
 * How and by when the price is paid, or null where nothing is due: the seller hasn't accepted, or
 * it's a test business, which bills nobody.
 */
export const paymentDue = (
  acceptance: Acceptance | undefined,
  r: WantReceipt | null,
  testBusiness: boolean | 'unknown',
): WantReceipt['payment'] | null =>
  r && acceptance === 'accepted' && testBusiness === false ? r.payment : null

/** What the model hears of paying the price, so it never tells its person to pay when nothing's due. */
function payWords(
  o: {
    head: Pick<BookedHead, 'acceptance'>
    receipt: WantReceipt
    testBusiness: boolean | 'unknown'
  },
  near: (unix: bigint) => string,
): string[] {
  const { acceptance } = o.head
  if (acceptance === 'missed') return ['Nothing is due, since nothing was booked.']
  if (o.testBusiness === 'unknown') {
    return [
      "Tell your person no payment is due for now, since this may be a test business. Avow's list of test businesses says once it can be read.",
    ]
  }
  if (o.testBusiness) {
    return ['Nothing is due, since a test business delivers nothing and bills nothing.']
  }
  const due = paymentDue(acceptance, o.receipt, o.testBusiness)
  return due
    ? [`The price is paid outside the lock, by ${due.route}, by ${near(due.dueBy)}.`]
    : ['Nothing is due unless the seller accepts.']
}

/** Until when cancelling is free, and what the seller can charge after that and for what. */
function chargeWords(r: WantReceipt, now: bigint, near: (unix: bigint) => string): string {
  const { lateCancellation: late, noShow } = r
  const charge =
    late === noShow
      ? `up to ${formatUsd(late)} for a late cancellation or a no-show`
      : [
          ...(late > 0n ? [`up to ${formatUsd(late)} for a late cancellation`] : []),
          ...(noShow > 0n ? [`up to ${formatUsd(noShow)} for a no-show`] : []),
        ].join(' and ')
  const none = late === 0n && noShow === 0n
  if (now >= r.freeCancelBy) {
    return `Free cancelling is over${none ? '' : `, and the seller can charge ${charge}`}.`
  }
  return `You can cancel free in Avow's console until ${near(r.freeCancelBy)}${none ? '' : `. After that the seller can charge ${charge}`}.`
}
