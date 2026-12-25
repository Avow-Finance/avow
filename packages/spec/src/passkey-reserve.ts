import { type Address, type Hex, isAddressEqual, zeroAddress } from 'viem'
import { z } from 'zod'
import type { Approval } from './eip712.js'
import { address, bytes32, hexBytes, sameHex } from './json-fields.js'
import type { SetupBookingToken } from './setup-booking.js'
import {
  type ApprovalParties,
  approvalPartiesProblem,
  approvalTermsProblem,
  approvalTokenProblem,
  lockTerms,
} from './terms.js'
import type { ChainedTerms, Mandate, Terms } from './types.js'
import { mandateJson } from './wire.js'

/**
 * A booking the person's own passkey funds. The page asks Avow for its approval of the reserve
 * before the person touches anything, puts the reserve in the one transaction the passkey signs,
 * and the money is reserved when that transaction lands. It's one exchange for every page that asks
 * a person about one booking, whether the booking came with a setup or from an agent whose key can
 * order and never spend.
 *
 * Avow can answer before the person has approved because its approval names `PASSKEY_FUNDING_KEY`.
 * The lock takes such an approval only in a transaction the account's root key signs, so an agent
 * that gets hold of one can do nothing with it, and the person's touch is what spends it. It widens
 * no limit, and Avow runs every check it runs for a reserve an agent funds but the one for a
 * person's approval.
 */

/**
 * The funding key an approval names for a reserve only the account's root key may send. The lock
 * reads the zero address so.
 */
export const PASSKEY_FUNDING_KEY: Address = zeroAddress

/**
 * What a page sends to ask for the approval, at `SANDBOX_PATHS.passkeyReserve` of the request the
 * person is looking at.
 *
 * - `setup` is a booking in a setup. No business exists yet, so the page names the account its
 *   passkey made and that account's lock, the booking the person picked, by the commitment id the
 *   agent fixed for it, and the buyer's mandate the setup's approval will name. Avow holds the
 *   booking itself, so the page can't change it.
 * - `booking` is a `booking` request, which already holds the terms, both sides' agreement and the
 *   mandate, so the page sends nothing more.
 *
 * Avow answers with a `ReserveApproval`, as it answers an agent, and the approval in it names
 * `PASSKEY_FUNDING_KEY`.
 */
export const passkeyReserveAskJson = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('setup'),
    account: address,
    lock: address,
    commitmentId: bytes32,
    mandate: mandateJson,
  }),
  z.strictObject({ kind: z.literal('booking') }),
])
export type PasskeyReserveAsk = z.infer<typeof passkeyReserveAskJson>

/**
 * What the page sends at `SANDBOX_PATHS.passkeyBooking` once the passkey signed for a `booking`
 * request: the signed transaction that funds the reserve. A reserve only the account's root key
 * can send is the person's approval of the booking, so it comes with no `HumanApproval`. The page
 * sends the transaction to the chain itself, and Avow sends the same bytes again if the page
 * closes. A setup sends its `SetupCompletion` as it always has, with the reserve in the transaction
 * that is its proof.
 */
export const passkeyBookingJson = z.strictObject({ transaction: hexBytes })
export type PasskeyBooking = z.infer<typeof passkeyBookingJson>

/** The booking an approval has to be for, which a setup's booking and a request's terms both are. */
export interface PasskeyReserveBooking {
  commitmentId: Hex
  terms: Terms | ChainedTerms
  termsHash: Hex
  payee: Address
}

/**
 * Why Avow's approval isn't for exactly this booking, funded by the account's root key, or null when
 * it is. The page runs it before the passkey signs, so what the transaction reserves is what the
 * page showed, whatever answered it. `goodUntil` is when the transaction stops being good, and an
 * approval that ends sooner is refused, since the lock would then turn the whole transaction away.
 * It reads no signature, which the lock checks.
 */
export function passkeyReserveProblem(
  a: Approval,
  b: PasskeyReserveBooking,
  at: {
    mandateHash: Hex
    supplier: ApprovalParties
    token: SetupBookingToken
    goodUntil: bigint
  },
): string | null {
  if (!isAddressEqual(a.fundingKey, PASSKEY_FUNDING_KEY)) {
    return "The approval lets a key other than the account's own fund the reserve"
  }
  if (!sameHex(a.commitmentId, b.commitmentId)) return 'The approval is for another commitment'
  if (!sameHex(a.mandateHash, at.mandateHash)) return 'The approval is under another mandate'
  if (!isAddressEqual(a.payee, b.payee) || approvalPartiesProblem(a, at.supplier)) {
    return 'The approval names another supplier, signing key or payee'
  }
  if (approvalTokenProblem(a, at.token.token)) return 'The approval is for another token'
  const expected = { lock: lockTerms(b.terms, at.token.decimals), termsHash: b.termsHash }
  if (approvalTermsProblem(a, expected)) return 'The approval has other terms than the booking'
  if (a.expiry <= at.goodUntil) return 'The approval ends before the transaction does'
  return null
}

/**
 * The header an agent's request carries to say it follows a booking the person's passkey funded,
 * with `PASSKEY_FUNDS_READ` as its value. Both sides say it, each for itself, and a deployment lets
 * the passkey fund a setup's booking only where both did.
 *
 * - A buying agent sends it on its setup ask and on every read of the setup. An SDK from before it
 *   funds a setup's booking itself once the setup is active, and Avow serves `fundedIn` only to a
 *   read that carries the header.
 * - A selling agent sends it on its answer to a firm quote ask. One from before it accepts only an
 *   order from its mailbox, so a reserve that landed on its quote would wait on a seller that never
 *   looks.
 *
 * It says what the agent's software does and grants nothing.
 */
export const PASSKEY_FUNDS_HEADER = 'avow-passkey-funds'
export const PASSKEY_FUNDS_READ = 'follows'

/** Whether a request says its agent follows a booking the passkey funded. */
export const followsPasskeyFunding = (header: string | undefined): boolean =>
  header === PASSKEY_FUNDS_READ

/**
 * Why a mandate can't be the one a hosted connector's key acts under, or null when it can. Every
 * booking goes to a person, and the key may ask for a reserve and nothing else, so it cancels
 * nothing and starts nothing, either of which can cost its business a charge. The mandate still
 * names a payment limit, as every mandate does, which is the most a person can approve under it.
 */
export function connectorMandateProblem(
  m: Pick<Mandate, 'approvalRule' | 'actions'>,
): string | null {
  if (m.approvalRule.kind !== 'always') return 'The mandate hands every booking to a person'
  if (m.actions.length !== 1 || m.actions[0] !== 'reserve') {
    return 'The mandate lets the key ask for a reserve, and neither cancel nor start'
  }
  return null
}
