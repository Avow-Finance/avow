import { formatUsd } from '@avow-finance/spec'
import type { SandboxCommitment } from '../sandbox/agent.js'
import { ReserveUnreported } from '../sandbox/landed-reserve.js'
import type { MandateLimits } from '../sandbox/mandate-limits.js'
import { fromDollars } from '../sandbox/terms.js'

/**
 * What the agent says first once a reserve has landed on the lock: one line with the amount, the
 * seller and its label, and whether the seller has accepted, then the receipt link, then the way
 * for the person to stop new commitments. It says booked only once the seller's acceptance is on
 * the lock. Every booking path that funds a commitment opens its report with these lines, so a
 * person reads the same thing however the agent booked. The limits of the mandate the booking ran
 * under are among its facts alone, since the person set them and a model reads them there.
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
  /**
   * Where the seller stands: its acceptance is on the lock, it's awaited, or it missed its deadline
   * and the reserve goes back.
   */
  acceptance: Acceptance
  /** The `#receipt=` link, from `receiptUrl`. */
  receipt: string
  /** The console link where the person revokes the agent, from `stopLink`. */
  stop: string
  /** The limits of the mandate the booking ran under, which its facts carry. */
  authorized: MandateLimits
}

/**
 * What a receipt link shows whoever holds it. Nothing restricts who opens it, so the line says so.
 * The link carries the subject alone, and the page reads the rest from the chain, so it states no
 * price. The lock's charge limits it shows are shares of the price the offer states, so the line
 * says they can reveal it.
 */
export const RECEIPT_SHOWS =
  'Anyone with the link can open it, and the charge limits it shows can reveal the price.'

/** What the stop link does and who can use it, said right after the link. */
export const STOP_DOES =
  "Only your person can, with the business's passkey, and it undoes no booking."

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

/** The lines a funded booking's report opens with, in the order the person reads them. */
export function bookedHeadLines(h: BookedHead): string[] {
  return [
    leadLine(h),
    `Receipt: ${h.receipt} ${RECEIPT_SHOWS}`,
    `Stop new commitments: ${h.stop} ${STOP_DOES}`,
  ]
}

/** The opening of a GPU booking's report, from the commitment the agent funded. */
export const commitmentHead = (c: SandboxCommitment, acceptance: Acceptance): BookedHead => ({
  reserved: fromDollars(c.amount),
  seller: c.seller,
  acceptance,
  receipt: c.receipt,
  stop: c.stop,
  authorized: c.authorized,
})

/** The same facts for a tool's structured answer, in dollars. */
export function bookedHeadFacts(h: BookedHead) {
  const dollars = (micros: bigint) => Number(micros) / 1_000_000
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

/**
 * What the model hears after a funded booking this server stopped hearing about: why, and the call
 * that carries it on. A reserve Avow didn't take the report of says so by what caused it, since the
 * answer already gives the amount and the receipt.
 */
export function unheardWords(tool: 'order' | 'negotiate', orderId: string, error: unknown): string {
  const at = error instanceof ReserveUnreported ? error.cause : error
  const why = (at instanceof Error ? at.message : String(at)).replace(/[.!?]?$/, '.')
  return `The reserve is on the lock, and then Avow couldn't be asked whether the seller accepted. ${why} Call ${tool} with order ${orderId} to carry it on, which reserves nothing more.`
}
