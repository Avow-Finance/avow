import { Base64, Bytes, Hash, Address as OxAddress } from 'ox'
import { SignatureEnvelope, type TxEnvelopeTempo } from 'ox/tempo'
import { type Address, type Hex, isAddressEqual, keccak256 } from 'viem'
import { z } from 'zod'
import type { ReasonCode } from './reasons.js'
import { type RootProof, rootProofCheck, signedChallengeOf } from './root-proof.js'

/**
 * A setup is approved only with a passkey assertion made for Avow's own site, so the root key's
 * word has to come as a WebAuthn assertion, in either form a root proof takes. It stops an approval
 * made with a bare key, and an agent approving its own setup by accident. A software passkey built
 * on purpose for Avow's site still passes every check here, and the user-verification flag is the
 * authenticator's own claim, so this never stops a determined agent and never proves a person
 * approved. A business's verification and its administrator's authority stay separate
 * requirements before any real money.
 */

/** The site a setup's passkey signs for, from the deployment's settings and never the request. */
export interface PasskeySite {
  /** The console's origin, such as `https://testnet.avow.finance`. */
  origin: string
  /** The relying party the console's passkeys are made for, the console's host name. */
  rpId: string
}

/**
 * The least time, in seconds, a setup's transaction proof needs left before its `validBefore` when
 * Avow records it, so the bytes still have time to reach Tempo once they're recorded.
 */
export const SETUP_PROOF_MARGIN = 5n

/**
 * The most time, in seconds, a setup's transaction proof may have left before its `validBefore`
 * when Avow records it. Tempo bounds an expiring nonce's window itself, and this holds Avow to a
 * window of its own, so a recorded transaction that hasn't landed is shown unable to land within
 * about a minute.
 */
export const SETUP_PROOF_LONGEST = 60n

/**
 * Why a transaction proof that stays good until `validBefore` can't be recorded at `now`, or null
 * when it can. One with `SETUP_PROOF_MARGIN` or less left is lapsing, since it couldn't reach Tempo
 * in time, and one with more than `SETUP_PROOF_LONGEST` left stays good too long. A signature's
 * proof has no end, and `validBefore` is null for it.
 */
export function setupProofWindowProblem(
  validBefore: bigint | null,
  now: bigint,
): 'setup.proof_lapsing' | 'setup.proof_endless' | null {
  if (validBefore === null) return null
  if (validBefore <= now + SETUP_PROOF_MARGIN) return 'setup.proof_lapsing'
  if (validBefore > now + SETUP_PROOF_LONGEST) return 'setup.proof_endless'
  return null
}

/**
 * Tempo's expiring nonce lane, the nonce key a transaction names to be taken only inside the
 * short window before its `validBefore`, once, with no nonce of its own to use up.
 */
export const EXPIRING_NONCE_KEY = 2n ** 256n - 1n

/** When a serialized transaction for `chainId` stops being good, or null for one with no end. */
export function transactionValidBefore(transaction: Hex, chainId: number): bigint | null {
  const tx = transactionOf(transaction, chainId)
  if (!tx) throw new RangeError("The transaction can't be read for this chain")
  return tx.validBefore === undefined ? null : BigInt(tx.validBefore)
}

/** How a setup's approval was said: a passkey's signature over its digest, or the transaction. */
export const SETUP_PROOF_KINDS = ['webauthn_signature', 'webauthn_transaction'] as const
export type SetupProofKind = (typeof SETUP_PROOF_KINDS)[number]

/** The reasons `setupProofCheck` refuses with, each naming the one thing that didn't hold. */
export type SetupProofRefusal = Extract<
  ReasonCode,
  | 'passkey.required'
  | 'passkey.type_invalid'
  | 'passkey.challenge_mismatch'
  | 'passkey.origin_mismatch'
  | 'passkey.rp_id_mismatch'
  | 'passkey.user_not_present'
  | 'passkey.user_not_verified'
  | 'passkey.credential_mismatch'
  | 'message.signature_invalid'
  | 'setup.proof_endless'
>

/**
 * What a setup's proof said once it passed: the transaction's hash for a transaction proof, how the
 * passkey said it, and the transaction's `validBefore`, the chain time from which no block can take
 * it, or null for a signature.
 */
export type SetupProofCheck =
  | { ok: true; transaction: Hex | null; kind: SetupProofKind; validBefore: bigint | null }
  | { ok: false; reason: SetupProofRefusal; detail: string }

/** The fields of a WebAuthn assertion's client data that the check reads. Others may come too. */
const clientDataJson = z.looseObject({
  type: z.string(),
  challenge: z.string(),
  origin: z.string(),
  crossOrigin: z.boolean().optional(),
})

/** The authenticator data's flags: the user was present, and the user was verified. */
const USER_PRESENT = 0x01
const USER_VERIFIED = 0x04

/** The challenge a client data's base64url names, as hex, or null when it can't be read. */
function challengeOf(text: string): Hex | null {
  try {
    return Bytes.toHex(Base64.toBytes(text))
  } catch {
    return null
  }
}

const sameHex = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase()

/**
 * Whether a setup approval's proof is the account's passkey saying `digest` on Avow's site. The
 * root key's signature, over the digest or over the transaction carrying it, has to be a WebAuthn
 * assertion: its client data a `webauthn.get` from the site's origin and not from a frame of
 * another, over the digest for a signature and over the transaction's sign payload for a
 * transaction; its authenticator data for the site's relying party, with the user present and
 * verified, as the authenticator reports; and its public key the account's own key, since a
 * passkey account's address is its public key's. Then `rootProofCheck` holds the rest: the
 * signature verifies, and a transaction carries this digest in its one digest call. A bare
 * secp256k1 or P-256 signature is refused, and so is an access key's.
 */
export function setupProofCheck(
  proof: RootProof,
  c: { account: Address; digest: Hex; chainId: number; site: PasskeySite },
): SetupProofCheck {
  const no = (reason: SetupProofRefusal, detail: string): SetupProofCheck => ({
    ok: false,
    reason,
    detail,
  })
  const signed = signedChallengeOf(proof, c)
  if (!signed.ok) return no('message.signature_invalid', signed.detail)
  let envelope: SignatureEnvelope.SignatureEnvelope
  try {
    envelope = SignatureEnvelope.deserialize(signed.signature)
  } catch {
    return no('message.signature_invalid', "The signature can't be read")
  }
  if (envelope.type !== 'webAuthn') {
    return no(
      'passkey.required',
      "A setup is approved with a passkey on Avow's site, not a bare key",
    )
  }
  const { authenticatorData, clientDataJSON } = envelope.metadata
  let client: z.infer<typeof clientDataJson>
  try {
    const read = clientDataJson.safeParse(JSON.parse(clientDataJSON))
    if (!read.success) return no('passkey.type_invalid', "The passkey's client data can't be read")
    client = read.data
  } catch {
    return no('passkey.type_invalid', "The passkey's client data can't be read")
  }
  if (client.type !== 'webauthn.get') {
    return no('passkey.type_invalid', 'The passkey made a credential instead of signing')
  }
  const challenge = challengeOf(client.challenge)
  if (challenge === null || !sameHex(challenge, signed.challenge)) {
    return no('passkey.challenge_mismatch', 'The passkey signed another challenge')
  }
  if (client.origin !== c.site.origin || client.crossOrigin === true) {
    return no('passkey.origin_mismatch', "The passkey signed on another site than Avow's console")
  }
  const data = Bytes.fromHex(authenticatorData)
  const rpIdHash = Hash.sha256(Bytes.fromString(c.site.rpId))
  if (data.length < 37 || !Bytes.isEqual(data.slice(0, 32), rpIdHash)) {
    return no('passkey.rp_id_mismatch', "The passkey belongs to another site than Avow's console")
  }
  const flags = data[32] ?? 0
  if ((flags & USER_PRESENT) === 0) {
    return no('passkey.user_not_present', "The authenticator doesn't report anyone present")
  }
  if ((flags & USER_VERIFIED) === 0) {
    return no('passkey.user_not_verified', "The authenticator doesn't report verifying its user")
  }
  if (!isAddressEqual(OxAddress.fromPublicKey(envelope.publicKey), c.account)) {
    return no('passkey.credential_mismatch', "Another key than the account's own signed")
  }
  const said = rootProofCheck(proof, c)
  if (!said.ok) return no('message.signature_invalid', said.detail)
  if (signed.transaction === null) {
    return { ok: true, transaction: null, kind: 'webauthn_signature', validBefore: null }
  }
  // A transaction with no end, or on a nonce lane that lets it wait, could land long after its
  // setup failed, and nothing could show it can't land in the meantime. Only Tempo's expiring lane,
  // which takes a transaction once inside a short window before its end, is taken.
  const validBefore = signed.transaction.validBefore
  if (validBefore === undefined) {
    return no('setup.proof_endless', 'The transaction names no time it stops being good')
  }
  if (signed.transaction.nonceKey !== EXPIRING_NONCE_KEY) {
    return no('setup.proof_endless', "The transaction isn't on Tempo's expiring nonce lane")
  }
  return {
    ok: true,
    transaction: said.transaction,
    kind: 'webauthn_transaction',
    validBefore: BigInt(validBefore),
  }
}

/** A transaction proof read back from its bytes, or null when they aren't one. */
function transactionOf(bytes: Hex, chainId: number): TxEnvelopeTempo.TxEnvelopeTempo | null {
  const signed = signedChallengeOf(
    { kind: 'transaction', transaction: bytes },
    { digest: bytes, chainId },
  )
  return signed.ok ? signed.transaction : null
}

/** A value with every bigint as text, so two parts of a transaction compare as JSON. */
const plain = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)) ?? 'none'

/**
 * The fields a fresh transaction may set afresh: its nonce, the window it's good in, what it pays
 * for gas and its signature, and the sender the signature names. Every other field it carries, or
 * leaves out, has to be exactly the kept transaction's.
 */
const MAY_DIFFER: ReadonlySet<string> = new Set([
  'nonce',
  'validBefore',
  'validAfter',
  'gas',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'signature',
  'from',
])

/** The first field outside `MAY_DIFFER` the two transactions don't hold alike, or null. */
function fixedFieldDiffering(
  a: TxEnvelopeTempo.TxEnvelopeTempo,
  b: TxEnvelopeTempo.TxEnvelopeTempo,
): string | null {
  const fields = new Set([...Object.keys(a), ...Object.keys(b)])
  const at = (tx: TxEnvelopeTempo.TxEnvelopeTempo, k: string) =>
    plain((tx as Record<string, unknown>)[k])
  return [...fields].sort().find((k) => !MAY_DIFFER.has(k) && at(a, k) !== at(b, k)) ?? null
}

/** One call of a transaction, as an envelope holds it and as a builder of calls gives it. */
interface TransactionCall {
  to?: Address | null | undefined
  data?: Hex | undefined
  value?: bigint | undefined
}

/** Whether two transactions make exactly the same calls, in the same order. */
function sameCalls(
  a: { calls: readonly TransactionCall[] },
  b: { calls: readonly TransactionCall[] },
) {
  return (
    a.calls.length === b.calls.length &&
    a.calls.every((call, i) => {
      const other = b.calls[i]
      return (
        other !== undefined &&
        (call.to ?? '').toLowerCase() === (other.to ?? '').toLowerCase() &&
        (call.data ?? '0x').toLowerCase() === (other.data ?? '0x').toLowerCase() &&
        (call.value ?? 0n) === (other.value ?? 0n)
      )
    })
  )
}

/** The reasons `setupProofReplacementCheck` refuses with. */
export type SetupProofReplacementRefusal = SetupProofRefusal | 'setup.approval_mismatch'

/**
 * What a fresh transaction said once it passed, as `setupProofCheck` says it, with the kept
 * transaction's `validBefore`, which the caller holds the chain's clock to before it takes the
 * fresh one.
 */
export type SetupProofReplacementCheck =
  | (Extract<SetupProofCheck, { ok: true }> & { keptValidBefore: bigint | null })
  | { ok: false; reason: SetupProofReplacementRefusal; detail: string }

/**
 * Whether `fresh` can stand in for `kept` as a setup's transaction proof, once `kept` lapsed before
 * it landed. A transaction on an expiring nonce lands only before its `validBefore`, and a passkey
 * signs it a few seconds before that, so a setup page that lost the race signs the same transaction
 * afresh. The fresh one has to pass `setupProofCheck` for the same account and digest, which is the
 * account's passkey on Avow's site saying the same approval, and be another transaction than the
 * one kept, with an end of its own, since `setupProofCheck` takes no transaction without one. Then
 * it has to make exactly the calls the kept one made, in order, so it puts the same agent key on
 * with the same limits and the same mandate's hash as its witness, approves the same suppliers on
 * the same lock and carries the same digest call. Every other field outside `MAY_DIFFER` has to be
 * the kept one's too, among them the fee token, the nonce lane, the key authorization, the
 * authorization list and the access list, so a fresh transaction can't move to a lane it could
 * land on at any time or carry anything the kept one didn't. It reads no chain, so whether `kept`
 * lapsed and whether any key is already on the account are the caller's to read.
 */
export function setupProofReplacementCheck(
  kept: Hex,
  fresh: Hex,
  c: { account: Address; digest: Hex; chainId: number; site: PasskeySite },
): SetupProofReplacementCheck {
  const no = (detail: string): SetupProofReplacementCheck => ({
    ok: false,
    reason: 'setup.approval_mismatch',
    detail,
  })
  const was = transactionOf(kept, c.chainId)
  if (!was) return no("The transaction kept for the setup can't be read for this chain")
  const said = setupProofCheck({ kind: 'transaction', transaction: fresh }, c)
  if (!said.ok) return said
  const now = transactionOf(fresh, c.chainId)
  if (!now || said.transaction === null) return no("The fresh transaction can't be read")
  if (sameHex(said.transaction, keccak256(kept))) {
    return no('The fresh transaction is the one kept, so it replaces nothing')
  }
  if (!sameCalls(was, now)) {
    return no('The fresh transaction makes other calls than the one kept')
  }
  const differing = fixedFieldDiffering({ ...was, calls: [] }, { ...now, calls: [] })
  if (differing !== null) {
    return no(`The fresh transaction's ${differing} isn't the one kept's`)
  }
  const keptValidBefore = was.validBefore === undefined ? null : BigInt(was.validBefore)
  return { ...said, keptValidBefore }
}

/** The fields a join's transaction may carry beside its calls and the ones in `MAY_DIFFER`. */
const JOIN_FIELDS: ReadonlySet<string> = new Set([
  ...MAY_DIFFER,
  'type',
  'chainId',
  'calls',
  'nonceKey',
  'feeToken',
])

/**
 * Whether a signed transaction does exactly `calls`, in order, and nothing beside them. A passkey
 * signs a whole transaction, so one that joins a business is read whole: a call left out could be
 * the guard on the lock, and one added, a key authorization or a delegation of the account's code
 * would be something its person never saw. Any field this doesn't know is refused.
 */
export function transactionMakesOnly(
  transaction: Hex,
  calls: readonly { to: Address; data: Hex }[],
  chainId: number,
): boolean {
  const tx = transactionOf(transaction, chainId)
  if (!tx || !sameCalls(tx, { calls })) return false
  return Object.entries(tx).every(
    ([field, value]) =>
      JOIN_FIELDS.has(field) ||
      value === undefined ||
      value === null ||
      (Array.isArray(value) && value.length === 0),
  )
}
