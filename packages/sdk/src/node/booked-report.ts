import { formatUsd } from '@avow-finance/spec'
import type { SandboxCommitment } from '../sandbox/agent.js'
import { fromDollars } from '../sandbox/terms.js'
import type { Authorized } from '../sandbox/want.js'

/**
 * What the agent says first once a reserve has landed on the lock: one line with the amount, the
 * seller and its label, then the private receipt, then the way for the person to stop new
 * commitments, then what the person authorized set apart from what was reserved. Every booking
 * path that funds a commitment opens its report with these lines, so a person reads the same thing
 * however the agent booked.
 */

export interface BookedHead {
  /** What the lock reserved for the seller, in micros. */
  reserved: bigint
  /** The seller as the report names it, labelled a test business where it's one. */
  seller: string
  /** The `#receipt=` link, from `receiptUrl`. */
  receipt: string
  /** The console link where the person revokes the agent, from `stopLink`. */
  stop: string
  authorized: Authorized
}

/**
 * What a receipt link shows whoever holds it. The page reads the rest from the chain, and it shows
 * none of the mandate's limits.
 */
export const RECEIPT_SHOWS =
  "It isn't listed anywhere, and whoever has the link sees what was bought and when, the reserve the lock holds for this seller, the transaction that funded it and when the reserve comes back, and none of your limits."

/** The lines a funded booking's report opens with, in the order the person reads them. */
export function bookedHeadLines(h: BookedHead): string[] {
  return [
    `Your agent reserved ${formatUsd(h.reserved)} with ${h.seller}.`,
    `Your private receipt: ${h.receipt} ${RECEIPT_SHOWS}`,
    `Stop new commitments: ${h.stop} Your person opens it, signs in with the business's passkey and revokes this agent there. Your agent can't do that for you, and what it already committed stays in force.`,
    `You authorized up to ${formatUsd(h.authorized.atOnce)} in total across your agent's open commitments, and at most ${formatUsd(h.authorized.perCommitment)} for any one. Your agent reserved ${formatUsd(h.reserved)} for this seller.`,
  ]
}

/** The opening of a GPU booking's report, from the commitment the agent funded. */
export const commitmentHead = (c: SandboxCommitment): BookedHead => ({
  reserved: fromDollars(c.amount),
  seller: c.seller,
  receipt: c.receipt,
  stop: c.stop,
  authorized: {
    perCommitment: fromDollars(c.authorized.perCommitment),
    atOnce: fromDollars(c.authorized.atOnce),
  },
})

/** The same facts for a tool's structured answer, in dollars. */
export function bookedHeadFacts(h: BookedHead) {
  const dollars = (micros: bigint) => Number(micros) / 1_000_000
  return {
    reserved: dollars(h.reserved),
    seller: h.seller,
    receipt: h.receipt,
    stop: h.stop,
    authorized: {
      perCommitment: dollars(h.authorized.perCommitment),
      atOnce: dollars(h.authorized.atOnce),
    },
  }
}
