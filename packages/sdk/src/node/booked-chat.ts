import { quotedText } from '@avow-finance/spec'
import { nearMomentWords } from '../sandbox/time-words.js'
import type { Want, WantReceipt } from '../sandbox/want.js'
import { wantCountWords } from '../sandbox/want-reading.js'
import { type BookedHead, RECEIPT_SHOWS } from './booked-report.js'
import { SELLERS_NAMES } from './offer-search.js'
import { usdCents } from './tool-answer.js'

/**
 * A want's booking as a person reads it in a chat, in a few short lines: with whom, what and for how
 * much, when it's delivered, what's held and until when, then the receipt and the way to stop the
 * agent as links by name, since a receipt's address runs to over a thousand characters. The command
 * line prints `bookedLines` instead, where a link has to show its address. Everything the model needs
 * and the person doesn't follows in one paragraph for it alone.
 */

/** A Markdown link by name. An address of Avow's own holds no bracket or space to escape. */
const link = (name: string, url: string) => `[${name}](${url})`

export function bookedChat(o: {
  head: BookedHead
  receipt: WantReceipt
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
  const held = usdCents(head.reserved)
  const what =
    (o.want && wantCountWords(o.want, r.item)) ??
    `${r.quantity} unit${r.quantity === 1 ? '' : 's'} of ${quotedText(r.item)}`
  const down = o.listed > r.price ? `, down from ${usdCents(o.listed)}` : ''
  const charged = r.lateCancellation > r.noShow ? r.lateCancellation : r.noShow
  const missed = head.acceptance === 'missed'
  const lead = {
    accepted: `**Booked with ${head.seller}.**`,
    awaited: `**Not booked yet.** ${held} is held with ${head.seller}, who has until ${near(r.acceptBy)} to accept.`,
    missed: `**Not booked.** ${head.seller} didn't accept in time, so the ${held} held goes back to your business.`,
  }[head.acceptance]
  const lines = [
    lead,
    `${what}, ${usdCents(r.price)}${down}.${missed ? '' : ` Delivery is by ${near(r.deliverBy)}.`}`,
    ...(missed
      ? []
      : [
          `${held} is held until ${near(r.releaseDate)}. You can cancel free in Avow's console until ${near(r.freeCancelBy)}${charged > 0n ? `, and after that the seller can charge up to ${usdCents(charged)}` : ''}.`,
        ]),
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
