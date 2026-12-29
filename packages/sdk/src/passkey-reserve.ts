import {
  type Approval,
  type AvowDomain,
  EXPIRING_NONCE_KEY,
  isKeySignature,
  type PasskeyBooking,
  type Signed,
  signedChallengeOf,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256 } from 'viem'
import { RESERVE_SELECTOR, reserveCalls } from './lock.js'

/**
 * What a transaction the passkey signed does about a reserve Avow approved: `carried` when it funds
 * exactly that reserve, `absent` when it funds none, and `altered` when it funds another, funds it
 * under other words than Avow's, or funds more than one.
 */
export type PasskeyReserveStanding = 'carried' | 'absent' | 'altered'

const sameCall = (
  a: { to?: Address | undefined; data?: Hex | undefined },
  b: { to: Address; data: Hex },
) => a.to?.toLowerCase() === b.to.toLowerCase() && a.data?.toLowerCase() === b.data.toLowerCase()

/**
 * Reads whether a signed transaction funds the reserve Avow approved, by the very calls
 * `reserveCalls` builds, the token's approval straight before the lock's `reserve`. The page builds
 * its transaction from the same function, so the two can't drift. It reads no chain, so `carried`
 * says what was signed and never that it landed. A transaction that can't be read is `altered`.
 */
export function passkeyReserveIn(
  transaction: Hex,
  approval: Signed<Approval>,
  d: AvowDomain,
): PasskeyReserveStanding {
  const read = signedChallengeOf(
    { kind: 'transaction', transaction },
    { digest: transaction, chainId: d.chainId },
  )
  if (!read.ok || read.transaction === null) return 'altered'
  const { calls } = read.transaction
  // Only a call on this lock can fund a reserve in it.
  const reserves = calls.flatMap((call, i) =>
    call.to?.toLowerCase() === d.verifyingContract.toLowerCase() &&
    call.data?.toLowerCase().startsWith(RESERVE_SELECTOR)
      ? [i]
      : [],
  )
  const [at, ...more] = reserves
  if (at === undefined) return 'absent'
  const [allow, reserve] = reserveCalls(approval, d)
  const before = calls[at - 1]
  const funds = calls[at]
  return more.length === 0 &&
    allow !== undefined &&
    reserve !== undefined &&
    before !== undefined &&
    funds !== undefined &&
    sameCall(before, allow) &&
    sameCall(funds, reserve)
    ? 'carried'
    : 'altered'
}

/** What a `PasskeyBooking` came to: the transaction to watch for, or why it was refused. */
export type PasskeyBookingCheck =
  | { ok: true; transaction: Hex; validBefore: bigint }
  | { ok: false; detail: string }

/**
 * Whether the transaction a page sent funds a `booking` request's reserve as the person's own
 * approval of it. The account's root key signed it itself, so an agent's key, which signs for the
 * account only inside a keychain envelope, never passes for the person. It makes exactly the two
 * calls `reserveCalls` builds for the approval Avow answered the page with, and nothing else. It
 * runs on Tempo's expiring nonce lane and names when it stops being good, so one that got lost
 * can't land later. It reads no chain, and the booking is funded only once the lock shows the
 * reserve. Whether the root key signed as a passkey on Avow's site is its reader's to ask.
 */
export function passkeyBookingCheck(
  sent: PasskeyBooking,
  c: {
    /** The approval Avow answered the page with, for this request. */
    reserve: Signed<Approval>
    account: Address
    domain: AvowDomain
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
  if (
    tx.calls.length !== 2 ||
    passkeyReserveIn(sent.transaction, c.reserve, c.domain) !== 'carried'
  ) {
    return no("The transaction doesn't fund exactly the reserve Avow approved, and nothing else")
  }
  return { ok: true, transaction: keccak256(sent.transaction), validBefore: BigInt(tx.validBefore) }
}
