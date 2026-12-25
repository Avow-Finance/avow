import { SPONSORED_RESERVE_GAS_CAP } from '@avow-finance/spec'
import { TxEnvelopeTempo } from 'ox/tempo'
import {
  type Account,
  type Address,
  type Chain,
  type Client,
  type Hex,
  keccak256,
  type TransactionReceipt,
  type Transport,
} from 'viem'
import {
  getBlock,
  getBlockNumber,
  getTransaction,
  getTransactionReceipt,
  prepareTransactionRequest,
  signTransaction,
} from 'viem/actions'
import type { Call } from './lock.js'

/** How hard the sender tries before it gives up. */
export interface SendLimits {
  /** How many times it prepares a transaction the node refuses, a few seconds apart. */
  prepareTries: number
  /** How many times it sends the same signed bytes while the node answers with an error. */
  sendTries: number
  /** How many times it signs, when each transaction before expired in no block. */
  signings: number
  /**
   * Milliseconds between tries and between reads of the chain. While a transaction is fresh the
   * sender also looks for its receipt within that wait.
   */
  wait: number
  /** Milliseconds it waits for one transaction's outcome before it gives up, not knowing it. */
  receiptTimeout: number
}

export const SEND_LIMITS: SendLimits = {
  prepareTries: 4,
  sendTries: 4,
  signings: 3,
  wait: 2000,
  receiptTimeout: 180_000,
}

/**
 * Why a send failed, with the hash of every transaction it sent and how many the key signed. Its
 * outcome is `failed` when nothing it sent took effect or still can, and `unknown` when a
 * transaction may have landed, so the caller has to read the chain before acting again. A `failed`
 * after signing assumes nobody sent the signed transaction but the sender, which the relay's
 * contract promises.
 */
export class SendError extends Error {
  readonly outcome: 'failed' | 'unknown'
  /** The hash of every transaction the sender sent, each of them one the key signed. */
  readonly hashes: readonly Hex[]
  readonly signings: number
  /** Another hash the node answered a send with, which may name any transaction. */
  readonly answered: Hex | null
  /** Where the send stopped, or null when the thrower didn't say. */
  readonly stage: SendStage | null

  constructor(
    message: string,
    outcome: 'failed' | 'unknown',
    sent: { hashes: readonly Hex[]; signings: number; answered?: Hex },
    options?: { cause?: unknown; stage?: SendStage },
  ) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'SendError'
    this.outcome = outcome
    this.hashes = [...sent.hashes]
    this.signings = sent.signings
    this.answered = sent.answered ?? null
    this.stage = options?.stage ?? null
  }
}

/**
 * Where a send stopped. `prepare` is the node refusing to prepare it, a revert there included.
 * `head` is the node not giving its latest block, `relay` Avow's relay not co-signing, and
 * `altered` the relay handing back other bytes than the transaction the key signed. `submit` is
 * the node never taking it, and `expired` a transaction that expired in no block. `landed` is one
 * that landed and reverted, or whose outcome after landing the chain didn't show in time.
 */
export type SendStage = 'prepare' | 'head' | 'relay' | 'altered' | 'submit' | 'expired' | 'landed'

/** The send error somewhere in an error's causes, such as inside a booking's error. */
export function sendErrorIn(error: unknown): SendError | null {
  let e: unknown = error
  for (let i = 0; i < 6 && e instanceof Error; i++) {
    if (e instanceof SendError) return e
    e = e.cause
  }
  return null
}

/** Whether a transaction a sender sent landed and reverted, somewhere in an error's causes. */
export function landedReverted(error: unknown): boolean {
  const stopped = sendErrorIn(error)
  return stopped?.stage === 'landed' && stopped.outcome === 'failed'
}

/** What a send has done so far, which every error it throws carries. */
interface Sent {
  hashes: Hex[]
  signings: number
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

function checked(limits: SendLimits): SendLimits {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new RangeError(`The send limit ${name} has to be a whole number of at least 1`)
    }
  }
  return limits
}

/** The fields of a prepared transaction the sender reads. */
interface Prepared {
  gas?: bigint
  validBefore?: number
  maxFeePerGas?: bigint
  maxPriorityFeePerGas?: bigint
}

async function prepare(
  client: Client<Transport, Chain>,
  account: Account,
  calls: readonly Call[],
  fields: Record<string, unknown>,
  limits: SendLimits,
  sent: Sent,
) {
  for (let i = 1; ; i++) {
    try {
      // `calls`, `feePayer`, `nonceKey` and `keyAuthorization` are Tempo's transaction fields,
      // which viem's generic types omit.
      return (await prepareTransactionRequest(client, {
        account,
        calls,
        ...fields,
      } as never)) as Prepared
    } catch (error) {
      // A node a block behind can see a step as not due yet, so a refusal counts once it holds.
      if (i >= limits.prepareTries) {
        throw new SendError(
          `The node refused to prepare the transaction: ${reason(error)}`,
          'failed',
          sent,
          { cause: error, stage: 'prepare' },
        )
      }
      await sleep(limits.wait)
    }
  }
}

/** The fields a sender signs, named when the relay's bytes change one. */
const SIGNED_FIELDS = [
  'chainId',
  'calls',
  'nonce',
  'nonceKey',
  'validBefore',
  'validAfter',
  'gas',
  'maxFeePerGas',
  'maxPriorityFeePerGas',
  'accessList',
  'authorizationList',
  'keyAuthorization',
] as const

const same = (a: unknown, b: unknown) =>
  JSON.stringify(a, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ===
  JSON.stringify(b, (_, v) => (typeof v === 'bigint' ? v.toString() : v))

/**
 * Why the relay's bytes aren't the transaction the key signed with a fee payer's signature added,
 * or null when they are. The payload the key signed has to be the same in both, which covers every
 * call with its destination, data and value, the nonce, the validity window, the gas and fees, and
 * any key authorization, and the key's signature has to be the same too. Only the fee token, which
 * a sender doesn't sign, and the fee payer's signature may differ.
 */
export function cosignProblem(signed: Hex, cosigned: Hex): string | null {
  let before: TxEnvelopeTempo.TxEnvelopeTempo
  let after: TxEnvelopeTempo.TxEnvelopeTempo
  try {
    before = TxEnvelopeTempo.deserialize(signed as TxEnvelopeTempo.Serialized)
    after = TxEnvelopeTempo.deserialize(cosigned as TxEnvelopeTempo.Serialized)
  } catch {
    return "the bytes aren't a Tempo transaction"
  }
  if (!after.feePayerSignature) return 'they carry no fee payer signature'
  if (!before.signature || !same(before.signature, after.signature)) {
    return "they change the key's signature"
  }
  if (TxEnvelopeTempo.getSignPayload(before) !== TxEnvelopeTempo.getSignPayload(after)) {
    const changed = SIGNED_FIELDS.find((field) => !same(before[field], after[field]))
    return `they change what the key signed${changed ? `, its ${changed} among it` : ''}`
  }
  return null
}

/**
 * Sends the bytes, and returns null once the node has them, or the node's last error when it
 * never took them. The public RPC can answer with an error after taking a transaction, so an
 * error counts only while the node doesn't know the hash. The same bytes are the same
 * transaction, so sending them again never sends a second one.
 */
async function submit(
  client: Client<Transport, Chain>,
  bytes: Hex,
  hash: Hex,
  limits: SendLimits,
  sent: Sent,
): Promise<unknown> {
  let last: unknown = null
  for (let i = 0; i < limits.sendTries; i++) {
    try {
      const answer = await client.request({ method: 'eth_sendRawTransaction', params: [bytes] })
      if (typeof answer === 'string' && answer.toLowerCase() !== hash.toLowerCase()) {
        throw new SendError(
          `The node answered with the hash ${answer}, not ${hash}`,
          'unknown',
          { ...sent, answered: answer as Hex },
          { stage: 'submit' },
        )
      }
      return null
    } catch (error) {
      if (error instanceof SendError) throw error
      last = error
    }
    await sleep(limits.wait)
    if (await getTransaction(client, { hash }).catch(() => null)) return null
  }
  return last ?? new Error('The node never took the transaction')
}

/**
 * The fees the key signs, from a prepared transaction's fees and the base fee of the block read as
 * latest, or no change when the transaction or the block carries no fees. The block is read again
 * while the node answers with an error.
 */
async function feesAt(
  client: Client<Transport, Chain>,
  request: Prepared,
  blockNumber: bigint,
  feesFor: (fees: GasFees, baseFee: bigint) => GasFees,
  limits: SendLimits,
  sent: Sent,
): Promise<Partial<GasFees>> {
  const { maxFeePerGas, maxPriorityFeePerGas } = request
  if (maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) return {}
  for (let i = 1; ; i++) {
    try {
      const block = await getBlock(client, { blockNumber })
      if (block.baseFeePerGas == null) return {}
      return feesFor({ maxFeePerGas, maxPriorityFeePerGas }, block.baseFeePerGas)
    } catch (error) {
      if (i >= limits.prepareTries) {
        throw new SendError(
          `The node didn't give the latest block's base fee: ${reason(error)}`,
          'failed',
          sent,
          { cause: error, stage: 'head' },
        )
      }
      await sleep(limits.wait)
    }
  }
}

/** The latest block's number, read again while the node answers with an error. */
async function latestBlock(
  client: Client<Transport, Chain>,
  limits: SendLimits,
  sent: Sent,
): Promise<bigint> {
  for (let i = 1; ; i++) {
    try {
      return await getBlockNumber(client, { cacheTime: 0 })
    } catch (error) {
      if (i >= limits.prepareTries) {
        throw new SendError(
          `The node didn't give its latest block: ${reason(error)}`,
          'failed',
          sent,
          {
            cause: error,
            stage: 'head',
          },
        )
      }
      await sleep(limits.wait)
    }
  }
}

/**
 * Waits for a transaction's outcome. It looks for the receipt, and reads each block by number for
 * the transaction's hash, from the block the node was at before the key signed. It reads only
 * blocks at or below the chain's finalized block, which no later answer can change, and a block
 * read by number comes whole or not at all, so a node that's behind can't hide a block. Each block
 * has to name the one read before it as its parent, or the scan starts again. A failed or missing
 * read stops the scan at that block until a later read gets it. Once the scan reads a block
 * later than the transaction's expiry, and no block before it held the hash, the transaction never
 * landed and no later block can include it. Tempo only includes a transaction in a block before its
 * `validBefore`, and a block later than it counts here, one second more cautious than that rule.
 */
async function outcomeOf(
  client: Client<Transport, Chain>,
  hash: Hex,
  from: bigint,
  validBefore: number | undefined,
  limits: SendLimits,
  sent: Sent,
): Promise<TransactionReceipt | 'expired'> {
  const started = Date.now()
  const deadline = started + limits.receiptTimeout
  const late = () => Date.now() > deadline
  const wanted = hash.toLowerCase()
  let next = from
  let parent: Hex | null = null
  let includedIn: bigint | null = null
  for (;;) {
    const receipt = await getTransactionReceipt(client, { hash }).catch(() => null)
    if (receipt) return receipt
    if (validBefore !== undefined && includedIn === null) {
      const final = await getBlock(client, { blockTag: 'finalized' }).catch(() => null)
      while (final && next <= final.number && includedIn === null && !late()) {
        const block = await getBlock(client, { blockNumber: next }).catch(() => null)
        if (!block) break
        // Each block has to follow the one read before it. One that doesn't means the blocks
        // read so far weren't all one chain, so the scan starts again.
        if (parent !== null && block.parentHash.toLowerCase() !== parent.toLowerCase()) {
          next = from
          parent = null
          break
        }
        if (block.transactions.some((t) => String(t).toLowerCase() === wanted)) includedIn = next
        else if (block.timestamp > BigInt(validBefore)) return 'expired'
        else {
          parent = block.hash
          next++
        }
      }
    }
    if (late()) {
      throw new SendError(
        includedIn === null
          ? `No receipt for ${hash} after waiting, so whether it landed is unknown`
          : `${hash} landed in block ${includedIn}, but its receipt never came, so its outcome is unknown`,
        'unknown',
        sent,
        { stage: 'landed' },
      )
    }
    const early = await restForReceipt(client, hash, limits.wait, started)
    if (early) return early
  }
}

/** How often the sender looks for a receipt while a transaction is fresh, in milliseconds. */
const RECEIPT_LOOK_MS = 500

/** How long after sending a transaction counts as fresh, in milliseconds. */
const RECEIPT_LOOKS_FOR_MS = 10_000

/**
 * Rests for `wait` before the chain is read again, and ends early with the receipt once the node
 * has it. A transaction usually lands within a second or two, so for `RECEIPT_LOOKS_FOR_MS` from
 * `started` it looks every `RECEIPT_LOOK_MS`, one read a look, and then rests whole. The rest
 * lasts no longer than `wait` either way but for the read under way, so the block scan and the
 * time the sender gives up keep their pace. A look that fails says nothing.
 */
async function restForReceipt(
  client: Client<Transport, Chain>,
  hash: Hex,
  wait: number,
  started: number,
): Promise<TransactionReceipt | null> {
  const until = Date.now() + wait
  for (;;) {
    const left = until - Date.now()
    if (left <= RECEIPT_LOOK_MS || Date.now() - started >= RECEIPT_LOOKS_FOR_MS) {
      if (left > 0) await sleep(left)
      return null
    }
    await sleep(RECEIPT_LOOK_MS)
    const receipt = await getTransactionReceipt(client, { hash }).catch(() => null)
    if (receipt) return receipt
  }
}

/**
 * How much gas a sponsored transaction asks for beyond the node's estimate, in percent. Tempo's
 * estimate for a business's first reserve leaves little room, and the relay pays only up to the
 * gas limit the key signed, so a little headroom lets a run that needs slightly more land.
 */
export const SPONSORED_GAS_HEADROOM_PERCENT = 15n

/**
 * A gas estimate with the sponsored headroom added, rounded up, and held to the relay's gas cap,
 * so the headroom never turns a transaction the relay would pay for into one over its cap. An
 * estimate already at or over the cap stays as it is, so the relay's refusal names the real need.
 */
export function withGasHeadroom(gas: bigint, cap: bigint = SPONSORED_RESERVE_GAS_CAP): bigint {
  if (gas >= cap) return gas
  const padded = (gas * (100n + SPONSORED_GAS_HEADROOM_PERCENT) + 99n) / 100n
  return padded < cap ? padded : cap
}

/**
 * The most priority fee a sponsored transaction offers a gas, in percent of the latest base fee.
 * Avow's relay pays only while what a transaction pays a gas at the latest base fee, the base fee
 * and its priority fee, stays within twice that base fee. A node suggests a priority fee from
 * what recent transactions offered, which can run to several times the base fee, so the sender
 * holds it to half the base fee and leaves the relay's cap room for a base fee that falls before
 * the relay reads it.
 */
export const SPONSORED_PRIORITY_FEE_PERCENT = 50n

/** The fees a transaction offers a gas, in attodollars. */
export interface GasFees {
  maxFeePerGas: bigint
  maxPriorityFeePerGas: bigint
}

/**
 * The fees a sponsored transaction offers, from the fees the node prepared it with and the latest
 * base fee. Its priority fee is held to `SPONSORED_PRIORITY_FEE_PERCENT` of the base fee, and its
 * max fee falls by what the priority fee gave up, so the room the node left for a rising base fee
 * stays as it was. Fees already within the hold stay as they are. Neither fee ever rises, and a
 * max fee already under its priority fee stays as it is, with the priority fee held to it as well.
 */
export function sponsoredFees(fees: GasFees, baseFee: bigint): GasFees {
  const most = (baseFee * SPONSORED_PRIORITY_FEE_PERCENT) / 100n
  if (fees.maxPriorityFeePerGas <= most) return fees
  if (fees.maxFeePerGas < fees.maxPriorityFeePerGas) {
    const held = fees.maxFeePerGas < most ? fees.maxFeePerGas : most
    return { maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: held }
  }
  return {
    maxFeePerGas: fees.maxFeePerGas - (fees.maxPriorityFeePerGas - most),
    maxPriorityFeePerGas: most,
  }
}

/** Called with each transaction's hash and `validBefore` before its bytes go to the node. */
export type OnSent = (hash: Hex, validBefore: bigint | null) => unknown

/**
 * Sends a transaction whose fee Avow's relay pays. The key signs it locally with `feePayer: true`
 * and a gas limit 15% over the node's estimate, up to the relay's gas cap, the relay co-signs it, and the sender checks the relay's bytes are the transaction the key
 * signed before sending them and tracking their hash from the start, since the public RPC can
 * answer with an error after a transaction has landed. viem makes a sponsored transaction valid
 * for under half a minute. The sender signs again only once it has read every finalized block,
 * from before the key signed up to one later than that expiry, and found the transaction in none,
 * up to the limit's number of signings. It throws a `SendError` when the transaction can't be
 * prepared, lands reverted, never lands, or has an outcome the chain didn't show in time.
 */
export function sendSponsored(args: {
  client: Client<Transport, Chain>
  account: Account
  calls: readonly Call[]
  /**
   * Has the relay co-sign the signed transaction and returns the co-signed bytes. It must never
   * send the transaction itself or pass it on, since anyone holding it could land it until it
   * expires, and the sender's outcomes assume only the sender sends it.
   */
  sponsor: (transaction: Hex) => Promise<Hex>
  /** Called with each hash before its bytes go to the node, and awaited. */
  onSent?: OnSent
  limits?: SendLimits
  /**
   * The most gas the relay pays for in this transaction, which the headroom never goes past. A
   * reserve's cap by default, for a deployment that sets a lower one.
   */
  gasCap?: bigint
}): Promise<TransactionReceipt> {
  const cap = args.gasCap ?? SPONSORED_RESERVE_GAS_CAP
  if (cap < 1n) throw new RangeError('The sponsored gas cap has to be at least 1')
  return send(
    args,
    { feePayer: true },
    (gas) => withGasHeadroom(gas, cap),
    sponsoredFees,
    async (signed, sent) => {
      let bytes: Hex
      try {
        bytes = await args.sponsor(signed)
      } catch (error) {
        throw new SendError(`The relay didn't co-sign: ${reason(error)}`, 'failed', sent, {
          cause: error,
          stage: 'relay',
        })
      }
      const problem = cosignProblem(signed, bytes)
      if (problem) {
        throw new SendError(
          `The relay's bytes aren't the transaction the key signed: ${problem}`,
          'failed',
          sent,
          { stage: 'altered' },
        )
      }
      return bytes
    },
  )
}

/**
 * Sends a transaction the account pays its own fee for, as a business account's root key does to
 * create its lock or approve a supplier, or a supplier does to send its acceptance. It's signed
 * locally on an expiring nonce and tracked by hash from the start, with every outcome
 * `sendSponsored` gives, and it can carry a key authorization that puts an agent's key on the
 * account in the same transaction.
 */
export function sendOwn(args: {
  client: Client<Transport, Chain>
  account: Account
  calls: readonly Call[]
  /** A key authorization the account's root key signed, as `Account.signKeyAuthorization` gives. */
  keyAuthorization?: unknown
  /** Called with each hash before its bytes go to the node, and awaited. */
  onSent?: OnSent
  limits?: SendLimits
}): Promise<TransactionReceipt> {
  const fields: Record<string, unknown> = { nonceKey: 'expiring' }
  if (args.keyAuthorization !== undefined) fields.keyAuthorization = args.keyAuthorization
  return send(
    args,
    fields,
    (gas) => gas,
    null,
    async (signed) => signed,
  )
}

/**
 * The send both senders share. `gasFor` turns the node's gas estimate into the gas limit the key
 * signs, `feesFor`, when there is one, turns the node's fees and the base fee of the latest block
 * into the fees the key signs, and `finish` turns the bytes the key signed into the bytes that go
 * to the node, and throws a `SendError` when it can't.
 */
async function send(
  args: {
    client: Client<Transport, Chain>
    account: Account
    calls: readonly Call[]
    onSent?: OnSent
    limits?: SendLimits
  },
  fields: Record<string, unknown>,
  gasFor: (estimate: bigint) => bigint,
  feesFor: ((fees: GasFees, baseFee: bigint) => GasFees) | null,
  finish: (signed: Hex, sent: Sent) => Promise<Hex>,
): Promise<TransactionReceipt> {
  const limits = checked(args.limits ?? SEND_LIMITS)
  const sent: Sent = { hashes: [], signings: 0 }
  for (;;) {
    const request = await prepare(args.client, args.account, args.calls, fields, limits, sent)
    // Read before the key signs, so no block that could hold the transaction comes before it.
    const from = await latestBlock(args.client, limits, sent)
    const fees = feesFor ? await feesAt(args.client, request, from, feesFor, limits, sent) : {}
    const signed = await signTransaction(args.client, {
      ...request,
      ...(request.gas === undefined ? {} : { gas: gasFor(request.gas) }),
      ...fees,
      account: args.account,
    } as never)
    sent.signings++
    const bytes = await finish(signed, sent)
    const hash = keccak256(bytes)
    sent.hashes.push(hash)
    await args.onSent?.(
      hash,
      request.validBefore === undefined ? null : BigInt(request.validBefore),
    )
    const refused = await submit(args.client, bytes, hash, limits, sent)
    const outcome = await outcomeOf(args.client, hash, from, request.validBefore, limits, sent)
    if (outcome !== 'expired') {
      if (outcome.status !== 'success') {
        throw new SendError(`The transaction ${hash} reverted`, 'failed', sent, { stage: 'landed' })
      }
      return outcome
    }
    if (refused !== null) {
      throw new SendError(
        `The node never took the transaction: ${reason(refused)}`,
        'failed',
        sent,
        {
          cause: refused,
          stage: 'submit',
        },
      )
    }
    if (sent.signings >= limits.signings) {
      throw new SendError(
        `The transaction expired in no block, ${sent.signings} times`,
        'failed',
        sent,
        { stage: 'expired' },
      )
    }
  }
}

/**
 * Signs, without sending, a transaction the account pays its own fee for, on an expiring nonce and
 * in the fee token named, as `sendOwn` would sign it. A setup page signs this way so it can post
 * the signed bytes to Avow as the root key's proof before it sends them, and the fee token is named
 * since the proof's digest call has to be on it. It returns the signed transaction, serialized.
 */
export async function signOwn(args: {
  client: Client<Transport, Chain>
  account: Account
  calls: readonly Call[]
  feeToken: Address
  limits?: SendLimits
}): Promise<Hex> {
  const limits = checked(args.limits ?? SEND_LIMITS)
  const sent: Sent = { hashes: [], signings: 0 }
  const fields = { nonceKey: 'expiring', feeToken: args.feeToken }
  const request = await prepare(args.client, args.account, args.calls, fields, limits, sent)
  return signTransaction(args.client, { ...request, account: args.account } as never)
}

/**
 * Sends a transaction already signed, as `signOwn` gives it, and tracks it by its hash from the
 * start, since the public RPC can answer with an error after a transaction has landed. It never
 * signs again, so a transaction that expires in no block, lands reverted or that the node never
 * takes throws a `SendError`, and the caller signs afresh.
 */
export async function sendSigned(args: {
  client: Client<Transport, Chain>
  transaction: Hex
  limits?: SendLimits
}): Promise<TransactionReceipt> {
  const limits = checked(args.limits ?? SEND_LIMITS)
  const sent: Sent = { hashes: [], signings: 1 }
  const validBefore = TxEnvelopeTempo.deserialize(
    args.transaction as TxEnvelopeTempo.Serialized,
  ).validBefore
  const from = await latestBlock(args.client, limits, sent)
  const hash = keccak256(args.transaction)
  sent.hashes.push(hash)
  const refused = await submit(args.client, args.transaction, hash, limits, sent)
  const outcome = await outcomeOf(args.client, hash, from, validBefore, limits, sent)
  if (outcome === 'expired') {
    const why = refused === null ? 'expired in no block' : `was never taken: ${reason(refused)}`
    throw new SendError(`The transaction ${hash} ${why}`, 'failed', sent, {
      stage: refused === null ? 'expired' : 'submit',
    })
  }
  if (outcome.status !== 'success') {
    throw new SendError(`The transaction ${hash} reverted`, 'failed', sent, { stage: 'landed' })
  }
  return outcome
}
