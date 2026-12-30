import {
  discloseSection,
  formatUsd,
  type RailState,
  type ServiceOrder,
  type ServiceQuote,
  type ServiceTerms,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { receiptUrl } from './session.js'

/**
 * A reserve from the moment the lock holds it, which the agent knows before Avow does. The money is
 * committed by then, so its amount, its seller and its receipt come from the quote the agent funded
 * and wait on nobody's record of it.
 */

/** The states in which the lock holds money for a commitment whose seller may still accept or has. */
export const holdsReserve = (state: RailState | undefined): boolean =>
  state === 'reserved' || state === 'accepted'

/** The reserve as an order carries it, from the quote it funded. */
export const landedReserve = (
  { terms }: Pick<ServiceQuote, 'terms'>,
  fundedIn: Hex | null,
): Extract<ServiceOrder, { status: 'reserved' }>['reserve'] => ({
  fundedIn,
  amount: terms.backing.amount,
  acceptBy: terms.remedies.acceptBy,
})

/** The receipt for a funded commitment on the buyer's lock, which opens the terms' subject alone. */
export const fundedReceipt = (o: {
  buyer: Pick<ServiceOrder['buyer'], 'chainId' | 'lock'>
  commitmentId: Hex
  termsHash: Hex
  terms: ServiceTerms
  salt: Hex
  fundedIn: Hex | null
}): string =>
  receiptUrl({
    reference: {
      kind: 'commitment',
      chainId: o.buyer.chainId,
      lock: o.buyer.lock,
      commitmentId: o.commitmentId,
      side: 'buyer',
      termsHash: o.termsHash,
    },
    subject: discloseSection(o.terms, o.salt, 'subject'),
    fundedIn: o.fundedIn,
  })

/**
 * The lock holds the reserve and Avow didn't take the report that it landed. The message says what
 * is reserved, with whom and its receipt, so whoever prints the error alone still says so. Carrying
 * the order on reports it again and funds nothing more.
 */
export class ReserveUnreported extends Error {
  override readonly name = 'ReserveUnreported'
  constructor(o: { supplier: string; amount: bigint; receipt: string }, cause: unknown) {
    const why = (cause instanceof Error ? cause.message : String(cause)).replace(/[.!?]?$/, '.')
    super(
      `${formatUsd(o.amount)} is reserved with sandbox business ${o.supplier}, awaiting its acceptance. Receipt: ${o.receipt} Avow didn't take the report that the reserve landed, so carry the order on to report it again, which reserves nothing more. ${why}`,
      { cause },
    )
  }
}
