import { SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import {
  type Address,
  decodeFunctionData,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  keccak256,
} from 'viem'
import { Abis } from 'viem/tempo'
import { z } from 'zod'
import { hexBytes } from './json-fields.js'
import { isKeySignature } from './keychain.js'
import type { Parsed } from './wire.js'

/**
 * The proof that an account's root key said something, in one of two forms. A passkey signs one
 * challenge per touch, and Tempo needs that challenge to be a transaction's sign payload, so a
 * single touch can't both sign a digest and send a transaction. The proof is then either the root
 * key's signature over the digest itself, or a Tempo transaction the root key signed that carries
 * the digest in one call: a zero `transferWithMemo` from the account to itself on the fee token,
 * with the digest as its memo. The transaction's signature covers every call in it, so the root key
 * that signed it said the digest as surely as if it had signed the digest alone. The fee token is
 * the one the transaction itself names to pay its fees in, which the root key's signature covers, so
 * the check needs nothing from outside the transaction.
 *
 * Only the root key's own word counts. An access key also sends transactions from the account,
 * inside a keychain envelope, so a transaction or a signature in one is refused, and so is any that
 * recovers to a key other than the account's own. A digest stays under the EIP-712 domain of its
 * own purpose, so a proof for one purpose never passes for another: the reader works out the digest
 * it expects and asks whether the proof says it.
 */

export const rootProofJson = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('signature'), signature: hexBytes }),
  /** The signed transaction as it was sent, serialized. */
  z.strictObject({ kind: z.literal('transaction'), transaction: hexBytes }),
])
export type RootProof = z.infer<typeof rootProofJson>

export function parseRootProof(json: unknown): Parsed<RootProof> {
  const parsed = rootProofJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/**
 * The call that carries a digest in a transaction: a zero `transferWithMemo` from the account to
 * itself, on the token the transaction pays its fees in, with the digest as its memo. It moves
 * nothing, and its log puts the digest on the chain beside the account. The transaction has to name
 * that token as its `feeToken`.
 */
export const digestCall = (c: { account: Address; digest: Hex; token: Address }) => ({
  to: c.token,
  data: encodeFunctionData({
    abi: Abis.tip20,
    functionName: 'transferWithMemo',
    args: [c.account, 0n, c.digest],
  }),
})

/** What a root proof proved: the transaction's hash, for a reader that also reads the chain. */
export type RootProofCheck = { ok: true; transaction: Hex | null } | { ok: false; detail: string }

/**
 * The single key's signature a proof carries and the challenge it signs: the digest itself for a
 * signature, and the sign payload of a transaction, with the transaction read. It checks nothing
 * the signature says, so a reader goes on to `rootProofCheck`.
 */
export type SignedChallenge =
  | {
      ok: true
      signature: Hex
      challenge: Hex
      transaction: TxEnvelopeTempo.TxEnvelopeTempo | null
    }
  | { ok: false; detail: string }

export function signedChallengeOf(
  proof: RootProof,
  c: { digest: Hex; chainId: number },
): SignedChallenge {
  if (proof.kind === 'signature') {
    return { ok: true, signature: proof.signature, challenge: c.digest, transaction: null }
  }
  let tx: TxEnvelopeTempo.TxEnvelopeTempo
  try {
    if (!proof.transaction.startsWith(TxEnvelopeTempo.serializedType)) {
      return { ok: false, detail: "The transaction isn't a Tempo transaction" }
    }
    tx = TxEnvelopeTempo.deserialize(proof.transaction as TxEnvelopeTempo.Serialized)
  } catch {
    return { ok: false, detail: "The transaction can't be read" }
  }
  if (tx.chainId !== c.chainId) return { ok: false, detail: 'The transaction is for another chain' }
  if (tx.feePayerSignature !== undefined) {
    return { ok: false, detail: 'A transaction with a fee payer is not taken as a proof yet' }
  }
  if (!tx.signature) return { ok: false, detail: "The transaction isn't signed" }
  try {
    const signature = SignatureEnvelope.serialize(tx.signature)
    return { ok: true, signature, challenge: TxEnvelopeTempo.getSignPayload(tx), transaction: tx }
  } catch {
    return { ok: false, detail: "The transaction's signature can't be read" }
  }
}

/** The memo of each `transferWithMemo` a call makes on the token, or null for any other call. */
function memoCall(call: { to?: Address | undefined; data?: Hex | undefined }, token: Address) {
  if (!call.to || !call.data) return null
  // A call on any other token is no digest call, and neither is one on this token with other data.
  if (!isAddressEqual(call.to, token)) return memoOf(call.data) === null ? null : 'elsewhere'
  return memoOf(call.data)
}

function memoOf(data: Hex) {
  try {
    const decoded = decodeFunctionData({ abi: Abis.tip20, data })
    return decoded.functionName === 'transferWithMemo' ? decoded.args : null
  } catch {
    return null
  }
}

/**
 * Whether a proof says the account's root key said `digest`, the one check every reader of a root
 * proof runs. A signature has to be the root key's own over the digest, as `isKeySignature` reads
 * it. A transaction has to be a Tempo transaction for `chainId` that names its fee token and has
 * no fee payer, signed by the root key's own signature over its sign payload, and make exactly one
 * `transferWithMemo`, on its fee token, which sends nothing from the account to itself with the
 * digest as its memo. A `transferWithMemo` on any other token is refused too, so a transaction
 * carries one digest and one only. It reads no chain, so a transaction proves what its root key
 * signed, not that it landed.
 */
export function rootProofCheck(
  proof: RootProof,
  c: { account: Address; digest: Hex; chainId: number },
): RootProofCheck {
  const signed = signedChallengeOf(proof, c)
  if (!signed.ok) return signed
  const tx = signed.transaction
  if (proof.kind === 'signature' || tx === null) {
    return isKeySignature(c.digest, signed.signature, c.account)
      ? { ok: true, transaction: null }
      : { ok: false, detail: "The account's root key didn't sign this" }
  }
  const token = typeof tx.feeToken === 'string' ? tx.feeToken : null
  if (!token) return { ok: false, detail: "The transaction doesn't name the token it pays fees in" }
  // `isKeySignature` refuses a keychain envelope, which is how an access key signs for the account.
  if (!isKeySignature(signed.challenge, signed.signature, c.account)) {
    return { ok: false, detail: "The account's root key didn't sign the transaction" }
  }
  const memos = tx.calls.map((call) => memoCall(call, token)).filter((m) => m !== null)
  if (memos.length !== 1 || memos[0] === 'elsewhere') {
    return { ok: false, detail: 'The transaction carries one digest call, on its fee token' }
  }
  const [to, amount, memo] = memos[0] as readonly [Address, bigint, Hex]
  if (!isAddressEqual(to, c.account) || amount !== 0n) {
    return { ok: false, detail: 'The digest call sends nothing, from the account to itself' }
  }
  if (memo.toLowerCase() !== c.digest.toLowerCase()) {
    return { ok: false, detail: "The transaction's digest isn't this one" }
  }
  return { ok: true, transaction: keccak256(proof.transaction) }
}
