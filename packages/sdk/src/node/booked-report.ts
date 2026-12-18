import { formatUsd } from '@avow-finance/spec'
import type { SandboxCommitment } from '../sandbox/agent.js'
import type { MandateLimits } from '../sandbox/mandate-limits.js'
import { fromDollars } from '../sandbox/terms.js'
import { momentWords } from '../sandbox/time-words.js'
import { type AmountWriter, dollarsNumber } from './tool-answer.js'

/**
 * What the agent says first once a reserve has landed on the lock: one line with the amount, the
 * seller and its label, and whether the seller has accepted, then the receipt link, then the way
 * for the person to stop new commitments, then the limits of the mandate the booking ran under,
 * as the mandate states them, set apart from what was reserved. It says booked only once the seller's acceptance is on the lock. Every booking path
 * that funds a commitment opens its report with these lines, so a person reads the same thing
 * however the agent booked.
 */

export type Acceptance = 'accepted' | 'awaited' | 'missed'

/**
 * Where the seller stands on a funded order at `now`, a service order or a thread order alike.
 * Past the reserve's acceptance deadline with no acceptance on the lock, the seller missed it and
 * the reserve goes back, as `awaitAccepted` judges it, so at the deadline itself it's still awaited.
 * It reads an order whose reserve landed, and an order with none reads as awaited.
 */
export function acceptanceAt(
  order: { status: string; reserve?: { acceptBy: bigint } },
  now: bigint,
): Acceptance {
  if (order.status === 'accepted') return 'accepted'
  const acceptBy = order.status === 'reserved' ? order.reserve?.acceptBy : undefined
  return acceptBy !== undefined && now > acceptBy ? 'missed' : 'awaited'
}

export interface BookedHead {
  /** What the lock reserved for the seller, in micros. */
  reserved: bigint
  /** The seller as the report names it, labelled a test business where it's one. */
  seller: string
  /** The seller's business id, as a mandate names its suppliers. */
  sellerId: string
  /**
   * Where the seller stands: its acceptance is on the lock, it's awaited, or it missed its deadline
   * and the reserve goes back.
   */
  acceptance: Acceptance
  /** The `#receipt=` link, from `receiptUrl`. */
  receipt: string
  /** The console link where the person revokes the agent, from `stopLink`. */
  stop: string
  authorized: MandateLimits
  /** The person's offset from UTC in minutes, for the mandate's end, or UTC when unknown. */
  offsetMinutes?: number
}

/**
 * What a receipt link shows whoever holds it. Nothing restricts who opens it, so the line says so.
 * The link carries the subject alone, and the page reads the rest from the chain, so it states no
 * price and shows no offers or counter-offers and none of the mandate's limits. The lock's charge
 * limits it shows are shares of the price the offer states, so the line says they can reveal it.
 */
export const RECEIPT_SHOWS =
  "Anyone you send it to can open it. It shows what was bought and when, the reserve the lock holds for this seller, where it stands, the transactions, the charge limits and when the reserve comes back. It doesn't state the price, though the charge limits can reveal it, and it shows no offers or counter-offers and none of your limits."

/** The one line that says what was reserved, with whom, and where the seller stands. */
function leadLine(h: BookedHead): string {
  const reserved = formatUsd(h.reserved)
  switch (h.acceptance) {
    case 'accepted':
      return `Booked with ${h.seller}. ${reserved} reserved.`
    case 'awaited':
      return `${reserved} reserved with ${h.seller}, awaiting supplier acceptance.`
    case 'missed':
      return `${reserved} reserved with ${h.seller}, which didn't accept in time, so the reserve goes back to your business.`
  }
}

/**
 * The mandate's limits in one sentence, as the mandate states them: what the agent's commitments
 * may hold at once, what one may reserve when that's less, whom it may commit with and until when.
 */
function limitsLine(h: BookedHead): string {
  const { perCommitment, atOnce, suppliers, until } = h.authorized
  const hold =
    perCommitment < atOnce
      ? `at most ${formatUsd(perCommitment)} for one commitment and ${formatUsd(atOnce)} at once`
      : `at most ${formatUsd(atOnce)} at once`
  const others = suppliers.filter((s) => s !== h.sellerId).length
  const named = (n: number) => `${n} other supplier${n === 1 ? '' : 's'} its mandate names`
  const whom =
    suppliers.length === 0
      ? 'with any supplier its mandate allows'
      : !suppliers.includes(h.sellerId)
        ? `with the ${suppliers.length === 1 ? 'supplier' : `${suppliers.length} suppliers`} its mandate names`
        : others === 0
          ? `only with ${h.seller}`
          : `with ${h.seller} and ${named(others)}`
  return `This agent can hold ${hold}, ${whom}, until ${momentWords(until, h.offsetMinutes)}.`
}

/** The lines a funded booking's report opens with, in the order the person reads them. */
export function bookedHeadLines(h: BookedHead): string[] {
  return [
    leadLine(h),
    `Receipt: ${h.receipt} ${RECEIPT_SHOWS}`,
    `Stop new commitments: ${h.stop} Your person opens it, signs in with the business's passkey and revokes this agent there. Your agent can't do that for you, and what it already committed stays in force.`,
    limitsLine(h),
  ]
}

/** The opening of a GPU booking's report, from the commitment the agent funded. */
export const commitmentHead = (c: SandboxCommitment, acceptance: Acceptance): BookedHead => ({
  reserved: fromDollars(c.amount),
  seller: c.seller,
  sellerId: c.commitment.supplier.businessId,
  acceptance,
  receipt: c.receipt,
  stop: c.stop,
  authorized: c.authorized,
})

/** The same facts for a tool's structured answer, in dollars. */
export function bookedHeadFacts(h: BookedHead, dollars: AmountWriter = dollarsNumber) {
  return {
    reserved: dollars(h.reserved),
    seller: h.seller,
    acceptance: h.acceptance,
    receipt: h.receipt,
    stop: h.stop,
    authorized: {
      perCommitment: dollars(h.authorized.perCommitment),
      atOnce: dollars(h.authorized.atOnce),
      suppliers: h.authorized.suppliers,
      until: Number(h.authorized.until),
    },
  }
}
