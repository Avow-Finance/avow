import { quotedText } from '@avow-finance/spec'
import type { CancellationTerms } from '../sandbox/cancellation.js'
import { nearMomentWords } from '../sandbox/time-words.js'
import type { Want, WantReceipt } from '../sandbox/want.js'
import { wantCountWords } from '../sandbox/want-reading.js'
import { type BookedHead, RECEIPT_SHOWS } from './booked-report.js'
import { SELLERS_NAMES } from './offer-search.js'
import { usdCents } from './tool-answer.js'

/**
 * A booking as a person reads it in a chat, in a few short lines, whichever tool made it: with whom,
 * what and for how much, when, what's held and until when, then the receipt and the way to stop the
 * agent as links by name, since a receipt's address runs to over a thousand characters. The command
 * line prints `bookedHeadLines` instead, where a link has to show its address. Everything the model
 * needs and the person doesn't follows in one paragraph for it alone.
 */

/** A Markdown link by name. An address of Avow's own holds no bracket or space to escape. */
const link = (name: string, url: string) => `[${name}](${url})`

/** Says a moment in the reader's zone, beside now. */
type Near = (unix: bigint) => string

/** What was bought, as the second line says it. */
export interface Bought {
  what: string
  price: bigint
  /** The price the seller listed, said when the agent agreed less. */
  listed?: bigint
  /** When it's delivered or starts, in a sentence. */
  when: (near: Near) => string
}

/** A service's line. `want` is what the person asked for, whose words count it as they did. */
export const boughtService = (
  r: WantReceipt,
  listed: bigint,
  want: Pick<Want, 'what' | 'quantity' | 'words'> | null = null,
): Bought => ({
  what: want
    ? wantCountWords(want, r.item)
    : `${r.quantity} unit${r.quantity === 1 ? '' : 's'} of ${quotedText(r.item)}`,
  price: r.price,
  listed,
  when: (near) => `Delivery is by ${near(r.deliverBy)}.`,
})

export function bookedChat(o: {
  head: BookedHead
  bought: Bought
  /** What cancelling costs and until when the lock holds the reserve. */
  cancellation: CancellationTerms
  /** The latest the seller can accept on the lock. */
  acceptBy: bigint
  now: bigint
  offsetMinutes?: number | undefined
  /** What the agent chose between by itself, for the person to hear. */
  picked?: readonly string[]
  /** What the model hears after the lines, such as what came of the other quotes. */
  rest?: readonly string[]
}): string {
  const { head, bought, cancellation: c, now } = o
  const near: Near = (unix) => nearMomentWords(unix, now, o.offsetMinutes)
  const held = usdCents(head.reserved)
  const down =
    bought.listed !== undefined && bought.listed > bought.price
      ? `, down from ${usdCents(bought.listed)}`
      : ''
  const missed = head.acceptance === 'missed'
  const lead = {
    accepted: `**Booked with ${head.seller}.**`,
    awaited: `**Not booked yet.** ${held} is held with ${head.seller}. The seller has until ${near(o.acceptBy)} to accept.`,
    missed: `**Not booked.** ${head.seller} didn't accept in time, so the ${held} held goes back to your business.`,
  }[head.acceptance]
  const lines = [
    lead,
    `${bought.what}, ${usdCents(bought.price)}${down}.${missed ? '' : ` ${bought.when(near)}`}`,
    ...(missed
      ? []
      : [`${held} is held until ${near(c.releaseDate)}. ${cancelWords(c, now, near)}`]),
    ...(o.picked ?? []),
    `${link('Receipt', head.receipt)} · ${link('Stop this agent', head.stop)}`,
  ]
  const rest = [
    'The rest is for you. Send your person the lines above as they are, with each link by its name and never its address, and add nothing.',
    `If they want to share the receipt, tell them this first. ${RECEIPT_SHOWS}`,
    'The price is paid outside the lock.',
    ...(o.rest ?? []),
    SELLERS_NAMES,
  ]
  return `${lines.join('\n\n')}\n\n${rest.join(' ')}`
}

/** Until when cancelling is free and what it can cost after that, for a booking read at `now`. */
function cancelWords(c: CancellationTerms, now: bigint, near: Near): string {
  const most = c.charges.reduce((top, { most }) => (most > top ? most : top), 0n)
  const charge = `the seller can charge up to ${usdCents(most)}`
  if (now >= c.freeCancelBy) {
    return `Free cancelling ended at ${near(c.freeCancelBy)}${most > 0n ? `, and ${charge} if you cancel now` : ''}.`
  }
  return `You can cancel free in Avow's console until ${near(c.freeCancelBy)}${most > 0n ? `, and after that ${charge}` : ''}.`
}
