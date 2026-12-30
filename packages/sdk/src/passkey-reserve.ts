import {
  type Approval,
  type AvowDomain,
  EXPIRING_NONCE_KEY,
  isKeySignature,
  type PasskeyBooking,
  type Signed,
  setupProofWindowProblem,
  signedChallengeOf,
  transactionMakesOnly,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256 } from 'viem'
import { reserveCalls } from './lock.js'

/** What a `PasskeyBooking` came to: the transaction to watch for, or why it was refused. */
export type PasskeyBookingCheck =
  | { ok: true; transaction: Hex; validBefore: bigint }
  | { ok: false; detail: string }

/**
 * Whether the transaction a page sent funds a `booking` request's reserve as the person's own
 * approval of it. The account's root key signed it itself, so an agent's key, which signs for the
 * account only inside a keychain envelope, never passes for the person. It makes exactly the two
 * calls `reserveCalls` builds for the approval Avow answered the page with, and nothing else: no
 * other call, no money sent with one, no key put on and no code delegated. It runs on Tempo's
 * expiring nonce lane inside the window a setup's transaction has, `SETUP_PROOF_LONGEST` ahead at
 * most, so one that got lost can't land later. It reads no chain, and the booking is funded only once the lock shows the
 * reserve. Whether the root key signed as a passkey on Avow's site is its reader's to ask.
 */
export function passkeyBookingCheck(
  sent: PasskeyBooking,
  c: {
    /** The approval Avow answered the page with, for this request. */
    reserve: Signed<Approval>
    account: Address
    domain: AvowDomain
    now: bigint
  },
): PasskeyBookingCheck {
  const no = (detail: string): PasskeyBookingCheck => ({ ok: false, detail })
  const read = signedChallengeOf(
    { kind: 'transaction', transaction: sent.transaction },
    { digest: sent.transaction, chainId: c.domain.chainId },
  )
  if (!read.ok) return no(read.detail)
  const tx = read.transaction
  if (tx === null) return no("The transaction can't be read")
  // `isKeySignature` refuses a keychain envelope, which is how an access key signs for the account.
  if (!isKeySignature(read.challenge, read.signature, c.account)) {
    return no("The account's root key didn't sign the transaction")
  }
  if (tx.validBefore === undefined || tx.nonceKey !== EXPIRING_NONCE_KEY) {
    return no(
      "The transaction isn't on Tempo's expiring nonce lane, with a time it stops being good",
    )
  }
  if (setupProofWindowProblem(BigInt(tx.validBefore), c.now)) {
    return no('The transaction stops being good too soon to land, or more than a minute from now')
  }
  const calls = reserveCalls(c.reserve, c.domain)
  if (!transactionMakesOnly(sent.transaction, calls, c.domain.chainId)) {
    return no("The transaction doesn't fund exactly the reserve Avow approved, and nothing else")
  }
  return { ok: true, transaction: keccak256(sent.transaction), validBefore: BigInt(tx.validBefore) }
}
