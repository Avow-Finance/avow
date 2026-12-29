import {
  type Approval,
  type AvowDomain,
  approvalCaps,
  approvalDigest,
  approvalMandateProblem,
  approvalPartiesProblem,
  approvalTermsProblem,
  approvalTokenProblem,
  asksAPerson,
  budgetDependenciesProblem,
  type ChainedTerms,
  type CheckedDependency,
  type CommittedInPeriod,
  chainedTermsShapeProblem,
  checkEnvelope,
  checkMandate,
  digestOf,
  enforceableTerms,
  type HumanApproval,
  humanApprovalFits,
  isChainedTerms,
  isKeySignature,
  isSetupBudgetMandate,
  isTermsV1,
  lockTerms,
  type Mandate,
  type MandateCheck,
  type MandateCheckInput,
  type MandateProof,
  MESSAGE_VERSIONS,
  mandateHash,
  newSalt,
  periodLimitProblem,
  priceLimitProblem,
  type RailToken,
  type ReasonCode,
  type RefusalLayer,
  type ReserveRequest,
  type SameItemRead,
  type Signed,
  type SignedAgreement,
  type StartReceipt,
  type SupplierProfile,
  startReceiptTypedData,
  type Terms,
  type TermsAgreement,
  type TermsProfile,
  termsAgreementTypedData,
  termsAgreementVersion,
  termsHash,
  termsShapeProblem,
} from '@avow-finance/spec'
import {
  type DependencyDeps,
  type DependencyRefusal,
  type LockedBacking,
  readBacking,
  verifyDependencies,
} from '@avow-finance/verifier'
import {
  type Address,
  type Chain,
  type Client,
  type Hex,
  hexToBigInt,
  isAddressEqual,
  type Transport,
  toHex,
} from 'viem'
import { getBlock, getTransactionReceipt } from 'viem/actions'
import type { Account as TempoAccount } from 'viem/tempo'
import type { AvowApi, AvowRecords } from './avow-api.js'
import { type Call, reserveCalls } from './lock.js'
import { SEND_LIMITS, SendError, type SendLimits, sendSponsored } from './send.js'
import type { SupplierConnection } from './supplier.js'

/** An agent's access key on its business account, as Tempo signs with it. */
export type AgentKey = TempoAccount.AccessKeyAccount

/** Where the transaction that funded a reserve landed. */
export interface Landed {
  transactionHash: Hex
  blockNumber: bigint
}

/**
 * Who signs and funds for a worker, which holds no key on the business account. The agent's own
 * process signs for it with the agent's key, inside the worker's slice, through
 * `createParentSigner`. Each call answers a refusal with its reason instead of throwing.
 */
export interface AgentBuyer {
  /** Signs the buyer's side of an agreement for version 2 terms, given the request Avow will see. */
  signAgreement(a: {
    agreement: TermsAgreement
    request: Omit<ReserveRequest, 'terms'> & { terms: Terms }
    salt: Hex
  }): Promise<{ ok: true; signature: Hex } | { ok: false; reason: ReasonCode }>
  /**
   * Funds an approved reserve with the agent's key. A refusal says whether anything may have been
   * sent, so a booking whose funding nothing sent is settled at once and any other is read from the
   * lock. The hash and block are null when only the lock showed where the reserve landed.
   */
  fund(
    approval: Signed<Approval>,
  ): Promise<
    | { ok: true; transactionHash: Hex | null; blockNumber: bigint | null }
    | { ok: false; reason: ReasonCode; sent: boolean }
  >
}

/** The agent's key as a worker knows it: its address on the business account, and nothing to sign with. */
export interface AgentIdentity {
  readonly address: Address
  readonly accessKeyAddress: Address
}

/**
 * How an agent signs: with its own key, or, for a worker, through the agent that started it, which
 * signs with the agent's key inside the worker's slice. A worker gives the agent's key's addresses
 * and a buyer, and never the key.
 */
export type AgentSigning =
  | { key: AgentKey; buyer?: never }
  | { key: AgentIdentity; buyer: AgentBuyer }

/** What an agent is made with. */
export type AgentConfig<A extends AvowApi = AvowApi> = AgentConfigFields<A> & AgentSigning

interface AgentConfigFields<A extends AvowApi = AvowApi> {
  /** A client for the chain the business's lock is on, with the chain's fee token set. */
  client: Client<Transport, Chain>
  /**
   * The mandate the business's administrator authorized for this agent, by signing it or by the
   * transaction that put the agent's key on. It names the chain and lock.
   */
  mandate: MandateProof
  /**
   * The mandate the agent's key was put on with, first in its chain, when `mandate` replaced it.
   * Left out, `mandate` is that first one. A key that began under a setup's weekly budget, as
   * `isSetupBudgetMandate` reads this, books nothing that relies on another commitment for as long
   * as its chain runs, so a replacement never lifts the rule.
   */
  keyMandate?: Mandate
  /** The token the business's lock holds reserves in, on the mandate's chain. */
  token: RailToken
  /** The rules the terms have to meet, the profile Avow and the supplier check them under. */
  profile: TermsProfile
  /**
   * Avow's side of the commitments. The agent has `cancel` and `start` only when it has `records`,
   * which `httpAvowApi` serves.
   */
  avow: A
  /** How long, in seconds, an offer stays open for the supplier and Avow. Ten minutes by default. */
  offerValidity?: bigint
  /**
   * The longest, in seconds, Avow's approval may stay valid. A failed funding is settled once the
   * approval stops working, so a long one would leave it unsettled. Five minutes by default.
   */
  maxApprovalValidity?: bigint
  /** The clock, in unix seconds. The system clock by default. */
  now?: () => bigint
  /**
   * What the agent's key committed within the last `period` seconds, as the sum of each
   * commitment's price, for a mandate with a limit over a period. `excluding` is the commitment
   * being checked, which Avow counts once it approved it, so a count of Avow's leaves it out. The
   * sandbox agent reads Avow's count. Left out, the agent counts nothing, and only Avow holds it to
   * that limit.
   */
  committedInPeriod?: (period: bigint, excluding: Hex) => Promise<CommittedInPeriod>
  /**
   * Whether the same item asks a person about a booking the mandate's amounts let through, read from
   * Avow, which alone holds the record. Asked only for a mandate that asks a person at all. Left
   * out, only Avow holds the agent to it, and refuses a reserve it asks about.
   */
  sameItem?: (request: MandateCheckInput['request']) => Promise<SameItemRead>
  /**
   * Sends the transaction that funds a reserve and returns where it landed. By default the key
   * signs it and Avow's relay pays its fee, through `sendSponsored`. An agent whose wallet pays
   * its own fees, or a test, passes its own, and throws a `SendError` when it fails.
   */
  send?: (calls: Call[]) => Promise<Landed>
  limits?: SendLimits
  /**
   * The chain and factory pairs whose locks a booking relied on may sit in, each with its reader,
   * such as `tempoLockReader`. `commitToQuote` refuses version 3 terms with
   * `dependency.lock_unknown` when this is left out.
   */
  dependencies?: DependencyDeps
}

/** One booking the agent makes with one supplier. */
export interface Booking {
  supplier: SupplierConnection
  /**
   * The commitment's version 2 terms, built with the template the booking falls under, such as
   * `gpuReservationTerms` for a GPU reservation. The agent checks them against their template's
   * rules and the profile before anyone sees them.
   */
  terms: Terms
  /** The mandate category the booking falls under, such as `compute`. */
  category: string
}

/**
 * A booking agreed with its supplier and not yet put to Avow: the commitment id and salt the agent
 * fixed, the version 2 terms and the agreement both sides signed. It holds no key. A booking the
 * mandate hands to a person waits as this while the administrator decides, so the terms they
 * approve are exactly the ones Avow is then asked about.
 */
export interface PreparedBooking {
  supplier: SupplierProfile
  category: string
  terms: Terms
  salt: Hex
  agreement: SignedAgreement
}

/**
 * A prepared booking, saying whether the mandate hands it to a person, or the reason it was
 * refused before Avow was asked.
 */
export type PrepareResult =
  | { ok: true; prepared: PreparedBooking; needsPerson: boolean }
  | { ok: false; reason: ReasonCode }

/** Terms a commitment can be made under: version 2, or version 3 through `commitToQuote`. */
export type CommittedTerms = Terms | ChainedTerms

/** A commitment the agent agreed and Avow approved, before any money moved. */
export interface ApprovedCommitment<T extends CommittedTerms = Terms> {
  commitmentId: Hex
  supplier: SupplierProfile
  terms: T
  /**
   * The commitment's salt, which keeps the terms hash from revealing standard terms. Keep it
   * private, since showing a section of the terms or checking the commitment later needs it.
   */
  salt: Hex
  termsHash: Hex
  agreement: SignedAgreement
  approval: Signed<Approval>
}

/** A commitment the agent made and funded. */
export interface Commitment<T extends CommittedTerms = Terms> extends ApprovedCommitment<T> {
  /**
   * The transaction that funded the reserve. It's null when the reserve landed in a transaction
   * the agent didn't send, or when the receipt of the agent's own couldn't be read.
   */
  reservedIn: Hex | null
}

/**
 * What the lock says about an approved commitment once Avow's approval can no longer land:
 * `funded` when it holds the reserve under the approval, `failed` when it doesn't, and `unknown`
 * when the chain didn't show it in time.
 */
export type Reconciled =
  | { outcome: 'funded'; reservedIn: Hex | null }
  | { outcome: 'failed' | 'unknown' }

/** A booking's outcome. A refusal carries the reason code, and Avow's decision id once it decided. */
export type BookResult<T extends CommittedTerms = Terms> =
  | { ok: true; commitment: Commitment<T> }
  | { ok: false; reason: ReasonCode; decisionId?: string }

/**
 * Who refused a quote: `avow` is Avow's API declining to approve the reserve, and `sdk` is the
 * agent's own check, before Avow is asked or of what Avow approved. Either way no money moved.
 */
export type QuoteRefusalLayer = Extract<RefusalLayer, 'sdk' | 'avow'>

/**
 * A quote's outcome. Once funded it lists each booking version 3 terms rely on with the block the
 * agent read it at, just before it funded. A refusal names who refused, and a refusal by that check
 * says which booking failed and the block it was read at.
 */
export type QuoteResult =
  | { ok: true; commitment: Commitment<CommittedTerms>; dependencies: readonly CheckedDependency[] }
  | { ok: false; reason: ReasonCode; layer: QuoteRefusalLayer; decisionId?: string }
  | (DependencyRefusal & { layer: 'sdk'; decisionId?: string })

/** A quote a supplier already signed, which the agent commits to as the buyer. */
export interface SignedQuote {
  /** The supplier as Avow registered it. Its signing key has to have signed the agreement. */
  supplier: SupplierProfile
  /** Version 2 terms, or version 3 terms in full. */
  terms: CommittedTerms
  salt: Hex
  /**
   * The terms agreement the supplier signed. It names this agent's business as the buyer, the
   * agent's mandate, the supplier and the terms hash of these terms under this salt.
   */
  agreement: TermsAgreement
  supplierSignature: Hex
  /**
   * For version 3 terms, the section of each booking they rely on that the supplier shows, as
   * JSON, in the terms' order.
   */
  disclosed?: readonly unknown[]
  /**
   * The administrator's approval of exactly this booking, as a setup that approved one booking
   * carries it. One the setup's approval bound comes with `BOUND_SIGNATURE` and goes to Avow
   * unchanged. Where the mandate hands the reserve to a person it's read only after every limit has
   * passed, so it lifts none, and Avow's reserve check reads it again, a bound one against Avow's
   * record of the setup.
   */
  humanApproval?: Signed<HumanApproval>
}

/**
 * A booking whose funding failed after Avow approved it. The agent has already read the lock
 * after the approval stopped working, so `failed` means no reserve was funded and none can be.
 * `unknown` means the chain didn't show the outcome in time. It carries the commitment and every
 * transaction hash sent, so the agent can `reconcile` this booking later instead of making
 * another one.
 */
export class BookingError extends Error {
  readonly outcome: 'failed' | 'unknown'
  /** The commitment, whose terms are version 3 only when `commitToQuote` made it. */
  readonly commitment: ApprovedCommitment<CommittedTerms>
  readonly hashes: readonly Hex[]

  constructor(
    message: string,
    outcome: 'failed' | 'unknown',
    commitment: ApprovedCommitment<CommittedTerms>,
    hashes: readonly Hex[],
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'BookingError'
    this.outcome = outcome
    this.commitment = commitment
    this.hashes = [...hashes]
  }
}

/** What every agent does, whatever its `AvowApi` serves. */
export interface AgentCalls {
  /** The business account the agent acts for. */
  account: Address
  /** The business's lock, where its reserves sit. */
  lock: Address
  /** The chain and the business's lock, which every message the agent signs is signed under. */
  domain: AvowDomain
  /** The mandate's hash under the business's lock. */
  mandateHash: Hex
  /**
   * Books with a supplier under the booking's terms and funds the reserve. Before any money
   * moves it refuses, with a reason code, terms of another version than 2, terms or a booking
   * the mandate doesn't allow, a reserve the mandate sends to the administrator, a supplier
   * signature from another key, Avow's refusal, and an approval that differs from the terms or
   * the mandate or that the lock would refuse as late. Once the reserve is funded it checks the
   * lock holds it under Avow's approval. When funding fails it reads the lock after the approval
   * stops working, and returns the commitment if the reserve landed anyway. Otherwise it throws
   * a `BookingError`.
   */
  book(b: Booking): Promise<BookResult>
  /**
   * Agrees a booking with its supplier and asks nobody else. It fixes the commitment id and salt,
   * runs the mandate check, has the supplier sign the agreement and signs it as the buyer. It
   * refuses what `book` refuses before Avow is asked, except a reserve the mandate hands to a
   * person, which it prepares and marks, so the agent can ask the administrator about exactly
   * these terms. It moves no money.
   */
  prepare(b: Booking): Promise<PrepareResult>
  /**
   * Has Avow approve a prepared booking and funds it, as `book` does from that point. A booking
   * the mandate hands to a person goes ahead only with `humanApproval`, the administrator's signed
   * approval of exactly this booking, which has to name its mandate, commitment, terms hash,
   * supplier, payee and reserve and have an hour at most left. The mandate check runs again
   * first, so an approval never gets a booking past any limit, and Avow's API and the lock refuse
   * one again on their own.
   */
  commitPrepared(p: PreparedBooking, humanApproval?: Signed<HumanApproval>): Promise<BookResult>
  /**
   * Commits as the buyer to a quote the supplier already signed, and funds the reserve. Before
   * anything is signed it refuses terms that don't hash to the agreement's terms hash, an
   * agreement naming another buyer, mandate or supplier, or one expired or valid too long, and a
   * supplier signature from another key. Version 2 terms then go through the mandate check, as
   * `book` runs it. It signs as the buyer, asks Avow, and checks the approval as `book` does. For
   * version 3 terms it then checks every booking they rely on with `verifyDependencies`, taking
   * the owner from Avow's approval, and runs the mandate check on the checked terms. Only then does
   * it fund, settling a failed funding as `book` does.
   *
   * So for version 3 terms Avow is asked before the agent's own mandate check runs. Avow's API runs
   * the same check first, so a version 3 quote over the mandate's caps comes back as Avow's refusal,
   * with the layer `avow`. Every other refusal is the SDK's, and no money moves before any of them.
   */
  commitToQuote(q: SignedQuote): Promise<QuoteResult>
  /**
   * Signs a supplier's version 2 quote as the buyer and asks nobody else, as `prepare` does for a
   * booking, so the agent can ask the administrator about exactly these terms. It refuses what
   * `commitToQuote` refuses before Avow is asked, except a reserve the mandate hands to a person,
   * which it marks. It moves no money, and Avow approves no reserve on it by itself.
   */
  prepareQuote(q: SignedQuote): Promise<PrepareResult>
  /**
   * Reads the lock for a commitment `book` or `commitToQuote` approved but couldn't settle, once
   * Avow's approval can no longer land, so the agent learns whether that same booking was funded.
   * It takes what a `BookingError` carries.
   */
  reconcile(
    approved: Pick<ApprovedCommitment<CommittedTerms>, 'commitmentId' | 'approval'>,
    hashes?: readonly Hex[],
  ): Promise<Reconciled>
  /** What the lock holds for one of the business's commitments, or null when it holds nothing. */
  commitment(commitmentId: Hex): Promise<LockedBacking | null>
}

/** What an agent does once its `AvowApi` serves Avow's records of cancellations and job starts. */
export interface AgentRecordCalls {
  /**
   * Tells Avow the business cancels a commitment, which Avow timestamps. Before free
   * cancellation ends the reserve can go back in full, and after it a late cancellation charge
   * can apply.
   */
  cancel(
    commitmentId: Hex,
  ): Promise<{ ok: true; cancelledAt: bigint } | { ok: false; reason: ReasonCode }>
  /**
   * Starts the job with the supplier. The lock has to hold the commitment with this supplier's
   * signing key. Avow timestamps the request, the supplier returns its signed start receipt,
   * which the agent checks answers the request and comes from that key, and Avow records the
   * start the kept booking rests on.
   */
  start(
    commitmentId: Hex,
    supplier: SupplierConnection,
  ): Promise<{ ok: true; receipt: Signed<StartReceipt> } | { ok: false; reason: ReasonCode }>
}

/**
 * An agent that makes commitments under its mandate, as `createAgent` returns it for an `AvowApi`
 * of type `A`. It has `cancel` and `start` only when `A` has `records`, Avow's records of
 * cancellations and job starts, so code that calls one on an `AvowApi` without them doesn't
 * compile. An agent made with `httpAvowApi` has both.
 */
export type Agent<A extends AvowApi = AvowApi> = AgentCalls &
  (A extends { records: AvowRecords } ? AgentRecordCalls : unknown)

/** Every call of Avow's records, so a JavaScript caller's `records` is checked for each. */
const RECORD_CALLS = Object.keys({
  cancel: true,
  requestStart: true,
  recordStart: true,
} satisfies Record<keyof AvowRecords, true>) as (keyof AvowRecords)[]

const randomUint = () => hexToBigInt(toHex(crypto.getRandomValues(new Uint8Array(16))))
const systemClock = () => BigInt(Math.floor(Date.now() / 1000))
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * An agent that makes commitments under its mandate. It agrees terms with a supplier, asks Avow to
 * approve the reserve, checks Avow's approval against the terms and the mandate before any money
 * moves, and funds the reserve from the business's account with its own key while Avow's relay
 * pays the fee. It cancels and starts jobs only through an `AvowApi` that has `records`.
 */
export function createAgent<A extends AvowApi>(config: AgentConfig<A>): Agent<A> {
  const { client, key, avow, token } = config
  // A worker's buyer signs and funds with the agent's key in the agent's process. Without one, the
  // agent's own key does.
  const buyer = config.buyer ?? null
  const ownKey = buyer ? null : (config.key as AgentKey)
  const mandate = config.mandate.message
  const d: AvowDomain = {
    chainId: config.mandate.chainId,
    verifyingContract: config.mandate.lock,
  }
  const envelope = checkEnvelope(config.mandate, { type: 'Mandate', chainId: client.chain.id })
  if (envelope) throw new Error(`The mandate can't be used on this chain (${envelope})`)
  if (!isAddressEqual(mandate.agentKey, key.accessKeyAddress)) {
    throw new Error("The mandate names another agent key than this agent's")
  }
  if (!isAddressEqual(mandate.account, key.address)) {
    throw new Error("The mandate names another business account than the key's")
  }
  if (token.chainId !== d.chainId || token.currency !== mandate.currency) {
    throw new Error("The token isn't on the mandate's chain or in its currency")
  }
  const mHash = mandateHash(mandate, d)
  // Read on the first mandate in the key's chain, so a replacement never lifts what the key began
  // under.
  const beganAsBudget = isSetupBudgetMandate(config.keyMandate ?? mandate)
  const now = config.now ?? systemClock
  const offerValidity = config.offerValidity ?? 600n
  const maxApprovalValidity = config.maxApprovalValidity ?? 300n
  const permits = (action: Mandate['actions'][number]) => mandate.actions.includes(action)
  // An AvowApi serves all of Avow's record calls or none. TypeScript refuses a partial group, and
  // this refuses one from a JavaScript caller when the agent is made, before any call needs it.
  const served: Partial<AvowRecords> | null | undefined = avow.records
  if (served) {
    const missing = RECORD_CALLS.filter((call) => typeof served[call] !== 'function')
    if (missing.length > 0) {
      throw new Error(
        `The AvowApi's records lack ${missing.join(' and ')}. An AvowApi serves all of Avow's record calls or none.`,
      )
    }
  }
  /**
   * Avow's records of cancellations and starts. TypeScript gives an agent `cancel` and `start` only
   * when its `AvowApi` has them, so this refusal is for a JavaScript caller, before anything is
   * read or sent.
   */
  const records = (what: string): AvowRecords => {
    if (!served) {
      throw new Error(
        `The AvowApi this agent uses has no records, so it can't ${what}. httpAvowApi serves them.`,
      )
    }
    return served as AvowRecords
  }
  const send =
    config.send ??
    ((calls: Call[]) =>
      sendSponsored({
        client,
        account: ownKey as AgentKey,
        calls,
        sponsor: (transaction) => avow.sponsor(transaction),
        ...(config.limits ? { limits: config.limits } : {}),
      }))

  /**
   * Why an approval differs from what the agent asked for, or null when it doesn't. The lock
   * enforces what the approval says, so the agent funds only an approval that names exactly the
   * terms, parties and mandate it agreed, and that the lock will still take.
   */
  function approvalProblem(
    approval: Signed<Approval>,
    expected: {
      commitmentId: Hex
      supplier: SupplierProfile
      terms: CommittedTerms
      termsHash: Hex
    },
  ): ReasonCode | null {
    const envelopeProblem = checkEnvelope(approval, {
      type: 'Approval',
      chainId: d.chainId,
      lock: d.verifyingContract,
    })
    if (envelopeProblem) return envelopeProblem
    const a = approval.message
    if (a.commitmentId.toLowerCase() !== expected.commitmentId.toLowerCase()) {
      return 'approval.commitment_mismatch'
    }
    const parties = approvalPartiesProblem(a, expected.supplier)
    if (parties) return parties
    const tokenProblem = approvalTokenProblem(a, token.token)
    if (tokenProblem) return tokenProblem
    const termsProblem = approvalTermsProblem(a, {
      lock: lockTerms(expected.terms, token.decimals),
      termsHash: expected.termsHash,
    })
    if (termsProblem) return termsProblem
    // The agent funds the reserve with its own key, so the approval has to name that key.
    const mandateProblem = approvalMandateProblem(a, {
      mandateHash: mHash,
      caps: approvalCaps(mandate, token.decimals),
      fundingKeys: [key.accessKeyAddress],
    })
    if (mandateProblem) return mandateProblem
    // The lock refuses an approval past its expiry or its acceptance deadline.
    if (a.expiry <= now()) return 'message.expired'
    if (a.acceptBy <= now()) return 'authorization.accept_by_passed'
    if (a.expiry > now() + maxApprovalValidity) return 'message.validity_too_long'
    return null
  }

  /**
   * What the lock holds for the commitment as of the block the funding landed in, read again
   * while the node answers with an error, since a node without the block refuses the read.
   */
  async function backingAt(commitmentId: Hex, blockNumber: bigint) {
    for (let i = 1; ; i++) {
      try {
        return await readBacking(client, d.verifyingContract, commitmentId, 'buyer', {
          blockNumber,
        })
      } catch (error) {
        if (i >= 6) throw error
        await sleep(1500)
      }
    }
  }

  const limits = config.limits ?? SEND_LIMITS

  /**
   * The first of the agent's own transactions whose receipt shows it succeeded with a log from the
   * lock, or null when none shows one. That's when the reserve landed in a transaction the agent
   * didn't send, or when a receipt couldn't be read.
   */
  async function landedOf(hashes: readonly Hex[]): Promise<Hex | null> {
    for (const hash of hashes) {
      const receipt = await getTransactionReceipt(client, { hash }).catch(() => null)
      if (
        receipt?.status === 'success' &&
        receipt.logs.some((l) => isAddressEqual(l.address, d.verifyingContract))
      ) {
        return hash
      }
    }
    return null
  }

  /**
   * Reads the lock for an approved commitment once no transaction carrying Avow's approval can
   * still land. The lock takes the approval only in a block before its expiry and before the
   * acceptance deadline, so it reads the lock as of a finalized block at or past the earlier of
   * the two, which no later block can change. It waits for that block up to the limit's receipt
   * timeout.
   */
  async function reconcile(
    approved: Pick<ApprovedCommitment<CommittedTerms>, 'commitmentId' | 'approval'>,
    hashes: readonly Hex[] = [],
  ): Promise<Reconciled> {
    const a = approved.approval.message
    const closes = a.expiry < a.acceptBy ? a.expiry : a.acceptBy
    const digest = approvalDigest(a, d).toLowerCase()
    const deadline = Date.now() + limits.receiptTimeout
    for (;;) {
      const final = await getBlock(client, { blockTag: 'finalized' }).catch(() => null)
      if (final && final.timestamp >= closes) {
        const read = (at?: bigint) =>
          readBacking(
            client,
            d.verifyingContract,
            approved.commitmentId,
            'buyer',
            at === undefined ? {} : { blockNumber: at },
          ).catch(() => undefined)
        // A read that fails is read again, never taken as an empty lock.
        const held = await read(final.number)
        if (held) {
          if (held.approvalHash.toLowerCase() !== digest) return { outcome: 'unknown' }
          return { outcome: 'funded', reservedIn: await landedOf(hashes) }
        }
        if (held === null) {
          // Nothing carrying the approval can land after that block, so the latest block has to
          // agree. A node that answered the past block from other state shows up here.
          const latest = await read()
          if (latest === null) return { outcome: 'failed' }
          if (latest) return { outcome: 'unknown' }
        }
      }
      if (Date.now() > deadline) return { outcome: 'unknown' }
      await sleep(limits.wait)
    }
  }

  /** Why a supplier's start receipt doesn't answer the start request, or null when it does. */
  function receiptProblem(
    receipt: Signed<StartReceipt>,
    expected: { commitmentId: Hex; startRequestHash: Hex; requestedAt: bigint; signer: Address },
  ): ReasonCode | null {
    const envelopeProblem = checkEnvelope(receipt, {
      type: 'StartReceipt',
      chainId: d.chainId,
      lock: d.verifyingContract,
    })
    if (envelopeProblem) return envelopeProblem
    const m = receipt.message
    if (
      m.commitmentId.toLowerCase() !== expected.commitmentId.toLowerCase() ||
      m.startRequestHash.toLowerCase() !== expected.startRequestHash.toLowerCase() ||
      m.side !== 'buyer' ||
      m.startedAt < expected.requestedAt
    ) {
      return 'message.invalid'
    }
    if (m.expiry <= now()) return 'message.expired'
    const digest = digestOf(startReceiptTypedData(m, d))
    if (!isKeySignature(digest, receipt.signature, expected.signer)) {
      return 'message.signature_invalid'
    }
    return null
  }

  // Every agent has `cancel` and `start` at run time, so a JavaScript caller whose `AvowApi` has
  // no records learns why from the error. `Agent<A>` shows them only when `A` has records.

  /** The reserve request Avow approves and the mandate check reads, for terms of either version. */
  function requestOf<T extends CommittedTerms>(
    commitmentId: Hex,
    supplier: SupplierProfile,
    category: string,
    terms: T,
  ) {
    return {
      commitmentId,
      agentKey: key.accessKeyAddress,
      supplier: supplier.businessId,
      payee: supplier.payee,
      category,
      terms,
    }
  }

  /** What the key committed within the mandate's period, when it has one and the agent counts. */
  async function committedFor(m: Mandate, checking: Hex): Promise<CommittedInPeriod> {
    const period = m.pricePeriodLimit?.period
    return period === undefined || !config.committedInPeriod
      ? 'not_counted'
      : config.committedInPeriod(period, checking)
  }

  /**
   * The same check Avow and a supplier's verifier run. The lock enforces the open reserves cap,
   * so this check counts none open, as the verifier does. What the key committed over the
   * mandate's period comes from `committedInPeriod`, when the agent was given it.
   */
  async function mandateResult(
    request: MandateCheckInput['request'],
    /** Whether a person approved this booking, or Avow its reserve, so the same item is settled. */
    settled = false,
  ): Promise<MandateCheck> {
    const committed = await committedFor(mandate, request.commitmentId)
    const checked = (sameItem: SameItemRead) =>
      checkMandate({
        mandate,
        request,
        token,
        openReserves: 0n,
        committedInPeriod: committed,
        sameItem,
        beganAsBudget,
        revoked: false,
        now: now(),
        profile: config.profile,
      })
    const allowed = checked('not_read')
    // Read last, since an answer that asks counts toward what the agent may open in an hour.
    if (allowed.result !== 'approved' || settled || !asksAPerson(mandate)) return allowed
    return config.sameItem ? checked(await config.sameItem(request)) : allowed
  }

  /**
   * The mandate check, or null when it lets the booking through. A reserve the mandate hands to a
   * person goes through only with that person's approval of exactly this booking, within its hour,
   * and every limit is read before the approval is, so none lifts a limit.
   */
  async function mandateCheck(
    request: MandateCheckInput['request'],
    person?: { approval: Signed<HumanApproval>; termsHash: Hex },
  ): Promise<ReasonCode | null> {
    const allowed = await mandateResult(request, person !== undefined)
    if (allowed.result === 'approved') return null
    if (allowed.result === 'denied' || !person || isChainedTerms(request.terms)) {
      return allowed.reason
    }
    // The SDK reads no signature here, so a setup's bound approval, served with `BOUND_SIGNATURE`,
    // reads as any other. Avow's reserve check takes a bound one only against its record of the
    // setup, whose one proof proves it.
    const envelope = checkEnvelope(person.approval, {
      type: 'HumanApproval',
      chainId: d.chainId,
      lock: d.verifyingContract,
    })
    const fits = humanApprovalFits(
      person.approval.message,
      {
        mandateHash: mHash,
        commitmentId: request.commitmentId,
        termsHash: person.termsHash,
        supplier: request.supplier,
        payee: request.payee,
        amount: enforceableTerms(request.terms).reserve,
      },
      now(),
    )
    return envelope === null && fits ? null : 'approval.human_invalid'
  }

  /** The agreement signed as the buyer, once the supplier's signature on it checks out. */
  async function signAsBuyer(a: {
    supplier: SupplierProfile
    agreement: TermsAgreement
    supplierSignature: Hex
    terms: CommittedTerms
    salt: Hex
  }): Promise<SignedAgreement | ReasonCode> {
    let digest: Hex
    try {
      digest = digestOf(termsAgreementTypedData(a.agreement, d))
    } catch {
      // An agreement that names a hash no seller's mandate has can't be signed, so it's refused.
      return 'message.invalid'
    }
    if (!isKeySignature(digest, a.supplierSignature, a.supplier.signingKey)) {
      return 'message.signature_invalid'
    }
    let buyerSignature: Hex
    if (buyer) {
      // A worker commits to version 2 terms only, as the agent's signer takes them.
      if (isChainedTerms(a.terms)) return 'terms.version_unknown'
      const { agreement } = a
      const asked = await buyer.signAgreement({
        agreement,
        request: requestOf(agreement.commitmentId, a.supplier, agreement.category, a.terms),
        salt: a.salt,
      })
      if (!asked.ok) return asked.reason
      buyerSignature = asked.signature
    } else {
      buyerSignature = await (ownKey as AgentKey).sign({ hash: digest, raw: true })
    }
    return {
      type: 'TermsAgreement',
      schemaVersion: termsAgreementVersion(a.agreement),
      chainId: d.chainId,
      lock: d.verifyingContract,
      message: a.agreement,
      buyerSignature,
      supplierSignature: a.supplierSignature,
    }
  }

  /**
   * Signs the agreement as the buyer once the supplier's signature checks out, then commits to it
   * as `commitSigned` does.
   */
  async function commitAgreed(a: {
    supplier: SupplierProfile
    terms: CommittedTerms
    salt: Hex
    agreement: TermsAgreement
    supplierSignature: Hex
    disclosed?: readonly unknown[]
    humanApproval?: Signed<HumanApproval>
  }): Promise<QuoteResult> {
    // Version 3 terms meet the whole mandate check only once Avow's approval names the owner of
    // each booking they rely on. The limits on the price read no lock, so they're held here, before
    // the agent signs anything or asks Avow, and so is the beta rule that a key that began under a
    // setup's weekly budget books nothing that relies on another commitment, which `checkMandate`
    // reads too.
    const overPrice =
      budgetDependenciesProblem(beganAsBudget, a.terms) ??
      priceLimitProblem(mandate, a.terms) ??
      periodLimitProblem(mandate, a.terms, await committedFor(mandate, a.agreement.commitmentId))
    if (overPrice) return { ok: false, reason: overPrice, layer: 'sdk' }
    const signed = await signAsBuyer(a)
    if (typeof signed === 'string') return { ok: false, reason: signed, layer: 'sdk' }
    return commitSigned({ ...a, signed })
  }

  /**
   * Asks Avow to approve the reserve on an agreement both sides signed, with a person's approval
   * when the mandate hands the reserve to one, and checks the approval against the terms and the
   * mandate. Version 3 terms then pass `verifyDependencies` on that approval, which names the
   * owner of each booking they rely on, and the mandate check on the checked terms. Only then is
   * the reserve funded.
   */
  async function commitSigned(a: {
    supplier: SupplierProfile
    terms: CommittedTerms
    salt: Hex
    signed: SignedAgreement
    disclosed?: readonly unknown[]
    humanApproval?: Signed<HumanApproval>
  }): Promise<QuoteResult> {
    const { supplier, terms, salt, signed } = a
    const agreement = signed.message
    const { commitmentId } = agreement
    const request = requestOf(commitmentId, supplier, agreement.category, terms)
    const answer = await avow.approveReserve({
      request,
      salt,
      agreement: signed,
      fundedBy: 'agent',
      // A bound approval goes back exactly as Avow served it, with its empty signature.
      ...(a.humanApproval ? { humanApproval: a.humanApproval } : {}),
    })
    if (!answer.ok) {
      return { ok: false, reason: answer.reason, layer: 'avow', decisionId: answer.decisionId }
    }
    const { decisionId } = answer
    const problem = approvalProblem(answer.approval, {
      commitmentId,
      supplier,
      terms,
      termsHash: agreement.termsHash,
    })
    if (problem) return { ok: false, reason: problem, layer: 'sdk', decisionId }

    let dependencies: readonly CheckedDependency[] = []
    if (isChainedTerms(terms)) {
      const relied = await verifyDependencies(
        { terms, approval: answer.approval.message, disclosed: a.disclosed ?? [], now: now() },
        config.dependencies ?? { readers: [] },
      )
      if (!relied.ok) return { ...relied, layer: 'sdk', decisionId }
      const allowed = await mandateResult({ ...request, terms: relied.terms }, true)
      if (allowed.result !== 'approved') {
        return { ok: false, reason: allowed.reason, layer: 'sdk', decisionId }
      }
      dependencies = relied.checked
    }
    const approved: ApprovedCommitment<CommittedTerms> = {
      commitmentId,
      supplier,
      terms,
      salt,
      termsHash: agreement.termsHash,
      agreement: signed,
      approval: answer.approval,
    }
    const reservedIn = await fund(approved)
    return { ok: true, commitment: { ...approved, reservedIn }, dependencies }
  }

  /**
   * Funds an approved reserve with the agent's key and returns the transaction that funded it,
   * once the lock holds the commitment under exactly the approval the agent checked. When funding
   * fails it reads the lock after the approval stops working, returns if the reserve landed
   * anyway, and otherwise throws a `BookingError`.
   */
  async function fund(approved: ApprovedCommitment<CommittedTerms>): Promise<Hex | null> {
    const { commitmentId, approval } = approved
    let landed: { transactionHash: Hex | null; blockNumber: bigint | null } | null = null
    let failure: unknown = null
    if (buyer) {
      const funded = await buyer.fund(approval)
      if (funded.ok) landed = funded
      else {
        // A refusal that sent nothing is a send that never signed, which settles the booking.
        failure = new SendError(`The agent refused to fund it (${funded.reason})`, 'failed', {
          hashes: [],
          signings: funded.sent ? 1 : 0,
        })
      }
    } else {
      try {
        landed = await send(reserveCalls(approval, d))
      } catch (error) {
        failure = error
      }
    }
    if (landed) {
      const read =
        landed.blockNumber === null
          ? readBacking(client, d.verifyingContract, commitmentId, 'buyer')
          : backingAt(commitmentId, landed.blockNumber)
      const held = await read.catch(() => null)
      const expected = approvalDigest(approval.message, d).toLowerCase()
      if (held && held.approvalHash.toLowerCase() === expected) return landed.transactionHash
    }
    const hashes =
      failure instanceof SendError
        ? failure.hashes
        : landed?.transactionHash
          ? [landed.transactionHash]
          : []
    const what = failure
      ? failure instanceof Error
        ? failure.message
        : String(failure)
      : `${landed?.transactionHash} landed, but the lock didn't show the reserve under Avow's approval`
    // A transaction the key never signed can't land, so a send that failed before signing
    // settles the booking.
    if (failure instanceof SendError && failure.signings === 0) {
      throw new BookingError(
        `Funding ${commitmentId} failed: ${what}`,
        'failed',
        approved,
        hashes,
        {
          cause: failure,
        },
      )
    }
    const settled = await reconcile(approved, hashes)
    if (settled.outcome === 'funded') return settled.reservedIn
    throw new BookingError(
      settled.outcome === 'failed'
        ? `Funding ${commitmentId} failed, and the lock holds no reserve for it: ${what}`
        : `Whether ${commitmentId} was funded is unknown: ${what}`,
      settled.outcome,
      approved,
      hashes,
      { cause: failure ?? undefined },
    )
  }
  /**
   * Agrees a booking with its supplier: fixes the commitment id and salt, runs the mandate check,
   * and has both sides sign the agreement. A reserve the mandate hands to a person is prepared only
   * when `forPerson` says the caller can put it to one.
   */
  async function prepareWith(b: Booking, forPerson: boolean): Promise<PrepareResult> {
    const { terms } = b
    // A new commitment takes version 2 terms. Version 1 is only for commitments made under it,
    // and version 3 terms come signed by their supplier through `commitToQuote`, so both stop
    // here, before anything is signed.
    if (isTermsV1(terms) || isChainedTerms(terms)) {
      return { ok: false, reason: 'terms.version_unknown' }
    }
    const supplier = b.supplier.profile
    const commitmentId = toHex(crypto.getRandomValues(new Uint8Array(32)))
    const allowed = await mandateResult(requestOf(commitmentId, supplier, b.category, terms))
    if (allowed.result === 'denied') return { ok: false, reason: allowed.reason }
    const needsPerson = allowed.result === 'needs_human'
    if (needsPerson && !forPerson) return { ok: false, reason: allowed.reason }

    const salt = newSalt()
    const agreement: TermsAgreement = {
      commitmentId,
      termsHash: termsHash(terms, salt),
      category: b.category,
      buyerBusinessId: mandate.businessId,
      supplierBusinessId: supplier.businessId,
      mandateHash: mHash,
      nonce: randomUint(),
      expiry: now() + offerValidity,
    }
    const supplierSignature = await b.supplier.signAgreement({
      agreement,
      terms,
      salt,
      domain: d,
    })
    const signed = await signAsBuyer({ supplier, agreement, supplierSignature, terms, salt })
    if (typeof signed === 'string') return { ok: false, reason: signed }
    return {
      ok: true,
      prepared: { supplier, category: b.category, terms, salt, agreement: signed },
      needsPerson,
    }
  }

  /** Why a quote isn't one this agent can agree to, read before its mandate check, or null. */
  function quoteProblem(q: SignedQuote): ReasonCode | null {
    const { terms, agreement: a } = q
    if (isTermsV1(terms)) return 'terms.version_unknown'
    const shape = isChainedTerms(terms) ? chainedTermsShapeProblem(terms) : termsShapeProblem(terms)
    if (shape) return shape
    if (termsHash(terms, q.salt).toLowerCase() !== a.termsHash.toLowerCase()) {
      return 'terms.hash_mismatch'
    }
    const parties =
      a.buyerBusinessId === mandate.businessId &&
      a.mandateHash.toLowerCase() === mHash.toLowerCase() &&
      a.supplierBusinessId === q.supplier.businessId
    if (!parties) return 'agreement.parties_mismatch'
    if (a.expiry <= now()) return 'message.expired'
    return a.expiry > now() + offerValidity ? 'message.validity_too_long' : null
  }

  const agent: AgentCalls & AgentRecordCalls = {
    account: mandate.account,
    lock: d.verifyingContract,
    domain: d,
    mandateHash: mHash,

    async book(b: Booking): Promise<BookResult> {
      const ready = await prepareWith(b, false)
      return ready.ok ? agent.commitPrepared(ready.prepared) : ready
    },

    prepare: (b: Booking) => prepareWith(b, true),

    async commitPrepared(p, humanApproval) {
      const { terms, salt, agreement: signed } = p
      const a = signed.message
      const refuse = (reason: ReasonCode): BookResult => ({ ok: false, reason })
      if (isTermsV1(terms) || isChainedTerms(terms)) return refuse('terms.version_unknown')
      const shape = termsShapeProblem(terms)
      if (shape) return refuse(shape)
      // A booking read back from where it waited holds to what both sides signed, or nothing goes.
      if (termsHash(terms, salt).toLowerCase() !== a.termsHash.toLowerCase()) {
        return refuse('terms.hash_mismatch')
      }
      const parties =
        a.buyerBusinessId === mandate.businessId &&
        a.mandateHash.toLowerCase() === mHash.toLowerCase() &&
        a.supplierBusinessId === p.supplier.businessId &&
        a.category === p.category
      if (!parties) return refuse('agreement.parties_mismatch')
      if (a.expiry <= now()) return refuse('message.expired')
      const digest = digestOf(termsAgreementTypedData(a, d))
      const bothSigned =
        isKeySignature(digest, signed.supplierSignature, p.supplier.signingKey) &&
        isKeySignature(digest, signed.buyerSignature, key.accessKeyAddress)
      if (!bothSigned) return refuse('message.signature_invalid')
      const request = requestOf(a.commitmentId, p.supplier, p.category, terms)
      const allowed = await mandateCheck(
        request,
        humanApproval ? { approval: humanApproval, termsHash: a.termsHash } : undefined,
      )
      if (allowed) return refuse(allowed)
      const done = await commitSigned({
        supplier: p.supplier,
        terms,
        salt,
        signed,
        ...(humanApproval ? { humanApproval } : {}),
      })
      if (done.ok) return { ok: true, commitment: { ...done.commitment, terms } }
      return done.decisionId === undefined
        ? { ok: false, reason: done.reason }
        : { ok: false, reason: done.reason, decisionId: done.decisionId }
    },

    async commitToQuote(q: SignedQuote): Promise<QuoteResult> {
      const { terms, agreement: a } = q
      const problem = quoteProblem(q)
      if (problem) return { ok: false, reason: problem, layer: 'sdk' }
      // Version 2 terms go through the mandate check before anything is signed, as in `book`.
      // Version 3 terms go through it once their bookings are checked, since it takes them only as
      // checked terms.
      if (!isChainedTerms(terms)) {
        const allowed = await mandateCheck(
          requestOf(a.commitmentId, q.supplier, a.category, terms),
          q.humanApproval ? { approval: q.humanApproval, termsHash: a.termsHash } : undefined,
        )
        if (allowed) return { ok: false, reason: allowed, layer: 'sdk' }
      } else if (q.humanApproval) {
        // A person's approval of version 3 terms isn't read here, so none goes to Avow with them.
        return { ok: false, reason: 'approval.human_invalid', layer: 'sdk' }
      }
      return commitAgreed({
        supplier: q.supplier,
        terms,
        salt: q.salt,
        agreement: a,
        supplierSignature: q.supplierSignature,
        disclosed: q.disclosed ?? [],
        ...(q.humanApproval ? { humanApproval: q.humanApproval } : {}),
      })
    },

    async prepareQuote(q: SignedQuote): Promise<PrepareResult> {
      const { supplier, terms, salt, agreement, supplierSignature } = q
      const problem = quoteProblem(q)
      if (problem) return { ok: false, reason: problem }
      // Version 3 terms are checked once Avow's approval names who owns what they rely on, so none
      // is put to a person, and version 1 is only for commitments made under it.
      if (isChainedTerms(terms) || isTermsV1(terms)) {
        return { ok: false, reason: 'terms.version_unknown' }
      }
      const { category } = agreement
      const allowed = await mandateResult(
        requestOf(agreement.commitmentId, supplier, category, terms),
      )
      if (allowed.result === 'denied') return { ok: false, reason: allowed.reason }
      const signed = await signAsBuyer({ supplier, agreement, supplierSignature, terms, salt })
      if (typeof signed === 'string') return { ok: false, reason: signed }
      return {
        ok: true,
        prepared: { supplier, category, terms, salt, agreement: signed },
        needsPerson: allowed.result === 'needs_human',
      }
    },
    reconcile,

    async cancel(commitmentId: Hex) {
      const served = records('record a cancellation')
      if (!permits('cancel')) return { ok: false, reason: 'mandate.action_not_permitted' }
      const { cancelledAt } = await served.cancel({ commitmentId })
      return { ok: true, cancelledAt }
    },

    async start(commitmentId: Hex, supplier: SupplierConnection) {
      const served = records('start the job')
      if (!permits('start')) return { ok: false, reason: 'mandate.action_not_permitted' }
      // The receipt has to come from the signing key the lock holds for the commitment.
      const held = await readBacking(client, d.verifyingContract, commitmentId, 'buyer')
      if (!held) return { ok: false, reason: 'chain.reserve_missing' }
      if (!isAddressEqual(held.supplierSigner, supplier.profile.signingKey)) {
        return { ok: false, reason: 'chain.supplier_mismatch' }
      }
      const request = await served.requestStart({ commitmentId })
      const receipt = await supplier.startJob({ commitmentId, ...request })
      const problem = receiptProblem(receipt, {
        commitmentId,
        ...request,
        signer: held.supplierSigner,
      })
      if (problem) return { ok: false, reason: problem }
      const recorded = await served.recordStart({ commitmentId, receipt })
      if (!recorded.ok) return { ok: false, reason: recorded.reason }
      return { ok: true, receipt }
    },

    commitment(commitmentId: Hex): Promise<LockedBacking | null> {
      return readBacking(client, d.verifyingContract, commitmentId, 'buyer')
    },
  }
  return agent
}
