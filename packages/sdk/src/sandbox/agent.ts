import {
  type AgentSource,
  type ApprovalRequest,
  type AuctionCheckBase,
  type AvowDomain,
  applyMandateChange,
  approvalCaps,
  approvalDigest,
  approvalMandateProblem,
  approvalPartiesProblem,
  approvalTermsProblem,
  approvalTokenProblem,
  asksAPerson,
  bidMandateCheck,
  bidParties,
  bookingRequestCovers,
  bookingRequestMismatch,
  COMPUTE_CATEGORY,
  type CommitmentReference,
  type CommittedInPeriod,
  checkEnvelope,
  checkMandate,
  DEMO_SUPPLIER_NAME,
  dailyLimitOf,
  discloseSection,
  GPU_RESERVATION,
  type GpuBookingRequest,
  type GpuReservationTerms,
  gpuGoods,
  type HumanApproval,
  isSessionId,
  isSetupBudgetMandate,
  lockTerms,
  type Mandate,
  type MandateChain,
  type MandateChangeTerms,
  type MandateProof,
  oneTimeLimitOf,
  PASSKEY_FUNDING_KEY,
  type PricePeriodLimit,
  type PurchaseAsk,
  purchaseIdOf,
  type RailState,
  type RaisableLimit,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  type RequestKey,
  rankBookingQuotes,
  refusalSentence,
  type SameItemRead,
  type SandboxDeployment,
  type SandboxTool,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceTerms,
  type SessionEvent,
  type Signed,
  serviceOfferTerms,
  serviceOrderProblem,
  TESTNET_DEMO_PROFILE,
  type TopUp,
  tempoKeychainCheck,
  termsPrice,
  toTokenUnits,
} from '@avow-finance/spec'
import {
  type LockedBacking,
  readAgentKey,
  readBacking,
  verifyCommitmentReference,
  verifyCommitmentTerms,
} from '@avow-finance/verifier'
import { type Address, type Hex, isAddressEqual, zeroAddress, zeroHash } from 'viem'
import { Abis, Account, Addresses } from 'viem/tempo'
import {
  type AgentKey,
  BookingError,
  type BookResult,
  type Commitment,
  createAgent,
  type PreparedBooking,
} from '../agent.js'
import type { AvowApi } from '../avow-api.js'
import { agentRequestKey, avowRequests, httpAvowApi, relayReason } from '../http.js'
import { readOpenReserves } from '../lock.js'
import { moderatoClient, moderatoUsdToken } from '../moderato.js'
import { landedReverted, sendErrorIn, sendSponsored } from '../send.js'
import { SupplierDeclined } from '../supplier.js'
import {
  type AgentCountInput,
  approvalRoom,
  type CountedLimits,
  CountedUnderAnother,
  CountUnread,
  countedInFolder,
  countedLimits,
} from './agent-count.js'
import { findGpuQuotes, type GpuQuote, type GpuQuotes } from './booking-quotes.js'
import { type BoughtItem, boughtItem, keptSubject } from './bought.js'
import { type CancellationStanding, cancellationStanding } from './cancellation.js'
import { stopLink } from './connect.js'
import { loadSandboxDeployment, madeOn, processFetch, trustedFactory } from './deployment.js'
import type { SandboxClient } from './fees.js'
import { type BuyingIntent, intentDesk, orderLiveAt, PurchaseUnsettled } from './intents.js'
import { saysRevoked, signsOnlyReader } from './key-standing.js'
import {
  type LateCancellationSeen,
  lateCancellationSeen,
  lateCancellations,
} from './late-cancellations.js'
import {
  type MandateLimits,
  mandateLimitsOf,
  type SignedLimits,
  withSignedLimits,
} from './mandate-limits.js'
import { heldMandates } from './mandates.js'
import {
  type OfferSearchInput,
  type OfferSearchOutcome,
  offerSearchOf,
  searchOffers,
} from './offer-search.js'
import {
  type AskedChange,
  askForChange,
  bookingAsk,
  type MandateChangeInput,
  MandateChangeRefused,
  mandateChangeAsk,
  namedChange,
  openModeAsk,
  raiseAsk,
  readOwnRequest,
  supplierAsk,
} from './requests.js'
import { beforeMandateEnds, heldComesBackBy, keyDayEnds, periodFreesAt } from './resumption.js'
import { sameItemReader } from './same-item.js'
import { receiptUrl, SANDBOX_SCREEN_URL, sessionRelay, verifyUrl } from './session.js'
import { askPriceUnavailable, readSetupCeilings, readSetupChoices } from './setup-request.js'
import {
  addCommitment,
  loadAgentItem,
  loadCommitments,
  onLock,
  type SandboxStore,
  type SandboxSupplier,
  storedCommitments,
  whileSending,
} from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { connectSupplier } from './suppliers.js'
import { micros, type SandboxResource, sandboxTerms, toDollars } from './terms.js'
import { sandboxTestSellers } from './test-sellers.js'
import { sandboxTopUp } from './top-up.js'
import { trustedChainReader } from './trusted-readers.js'
import { dropWaitingBooking, keepWaitingBooking, waitingBooking } from './waiting-bookings.js'
import { wantLinker, wantOfChange } from './want-report.js'

/**
 * A booking refused before any money moved, by the SDK, Avow, Avow's relay, the lock or the
 * account's keychain, or a reserve that never landed for no reason anyone gave. Its message is the sentence `refusalSentence` writes from the reason code,
 * the layer and the amounts.
 */
export class Refusal extends Error {
  readonly code: ReasonCode
  readonly layer: RefusalLayer
  /** What the booking needed, the authority left and the key's daily limit, in micros. */
  readonly amounts: RefusalAmounts
  /** Avow's decision id, when Avow decided. */
  readonly decisionId: string | null
  /**
   * When the limit that refused lets the same booking pass, in unix seconds, as the agent read it:
   * the end of the key's day, the release date by which enough held reserves come back, or when
   * enough of what it committed leaves the mandate's period. Null when no wait lets it pass or
   * nothing names a time.
   */
  readonly resumesAt: bigint | null

  constructor(
    r: {
      code: ReasonCode
      layer: RefusalLayer
      amounts: RefusalAmounts
      decisionId?: string | null
      resumesAt?: bigint | null
    },
    options?: { cause?: unknown },
  ) {
    super(refusalSentence(r, r.resumesAt), options)
    this.name = 'Refusal'
    this.code = r.code
    this.layer = r.layer
    this.amounts = r.amounts
    this.decisionId = r.decisionId ?? null
    this.resumesAt = r.resumesAt ?? null
  }
}

/**
 * A booking the mandate hands to the administrator. Nothing was funded. The agent asked the
 * business about this one booking, keeps it in its folder, and funds it with `confirmBooking` once
 * the request is approved. The link is the request's signing page, which grants nothing by itself.
 */
export class AwaitingAdministrator extends Error {
  readonly asked: AskedChange

  constructor(asked: AskedChange) {
    super(
      `The mandate asks the administrator before this booking, so nothing was booked. It waits for them at ${asked.link}.`,
    )
    this.name = 'AwaitingAdministrator'
    this.asked = asked
  }
}

/**
 * A booking `confirmBooking` won't fund, since its request doesn't cover it now, with where the
 * request stands, or null when this folder holds no booking for it. Nothing was sent to fund it.
 */
export class BookingNotCovered extends Error {
  readonly state: ApprovalRequest['status']['state'] | null

  constructor(message: string, state: ApprovalRequest['status']['state'] | null) {
    super(message)
    this.name = 'BookingNotCovered'
    this.state = state
  }
}

/** A session a runner opened, and which run of the agent this is. */
export interface SandboxSession {
  id: string
  run: number
}

/**
 * What the platform gives the sandbox by default. Importing the SDK in Node sets a store in the
 * `.avow` folder, and the session its runner passes to the agent's process.
 */
export interface SandboxPlatform {
  store?: () => SandboxStore
  session?: () => SandboxSession | null
}

let platform: SandboxPlatform = {}

/** Sets what the sandbox uses when it isn't told otherwise. */
export function setSandboxPlatform(next: SandboxPlatform): void {
  platform = next
}

/** The platform's store, when it has one. */
export const platformStore = (): SandboxStore | undefined => platform.store?.()

/** The session the platform passes, when there is one. */
export const platformSession = (): SandboxSession | null => platform.session?.() ?? null

export interface SandboxAgentOptions {
  /** Where the business keeps the agent's key and mandate. The `.avow` folder in Node, by default. */
  store?: SandboxStore
  /** The sandbox's screen, which publishes the deployment's facts and checks shared links. */
  screenUrl?: string
  /** The deployment's facts, read from the screen when left out. */
  deployment?: SandboxDeployment
  /** The session to report to, or null for none. In Node, the one the runner opened. */
  session?: SandboxSession | null
  /** Who drives the agent, the developer's file by default, or a model through the MCP server. */
  source?: 'script' | 'mcp'
  /** The MCP tool this run answers, when a model called one. */
  tool?: SandboxTool | null
  /** Where warnings go, a line at a time. `console.log` by default. */
  log?: (line: string) => void
  fetch?: typeof fetch
}

/** One booking: the supplier's id, what it's for, and the reserve backing it, in dollars. */
export interface SandboxBooking extends Omit<BuyingIntent, 'words' | 'asked'> {
  supplier: string
  resource: SandboxResource
  reserve: number
}

/**
 * Whether a booking would pass the checks the agent can make before anyone signs, with the amounts
 * behind the answer. A booking that fails names the code and the layer that would refuse it, as a
 * `Refusal` does. Avow's relay budget and the supplier's own answer aren't checked, since only
 * sending the booking asks them.
 */
export type SandboxPreflight =
  /** It passes, and the mandate hands it to the administrator when `needsAdministrator` says so. */
  | { passes: true; amounts: RefusalAmounts; needsAdministrator: boolean }
  | {
      passes: false
      code: ReasonCode
      layer: RefusalLayer
      amounts: RefusalAmounts
      /**
       * When the limit that refused lets the same booking pass, as `Refusal.resumesAt` says, or
       * null or left out when nothing names a time.
       */
      resumesAt?: bigint | null
    }

/** The refusal most of the quotes got, with its amounts, or null when none was refused. */
function mostCommonRefusal(quotes: readonly CheckedGpuQuote[]): CheckedGpuQuotes['refusedBy'] {
  const counts = new Map<ReasonCode, number>()
  let best: Extract<SandboxPreflight, { passes: false }> | null = null
  for (const { preflight: p } of quotes) {
    if (p.passes) continue
    const n = (counts.get(p.code) ?? 0) + 1
    counts.set(p.code, n)
    if (best === null || n > (counts.get(best.code) ?? 0)) best = p
  }
  return best && { code: best.code, layer: best.layer, amounts: best.amounts }
}

/** A GPU quote with what the mandate check makes of it now, for the card to show. */
export type CheckedGpuQuote = GpuQuote & { preflight: SandboxPreflight }

/**
 * What quoting a GPU request found. `quotes` holds the best of those that fit and that the mandate
 * check passes now, at most three. When some fit and the mandate refuses them all, `refusedBy` is
 * the reason most of them got.
 */
export type CheckedGpuQuotes = Omit<GpuQuotes, 'fits'> & {
  quotes: CheckedGpuQuote[]
  /** How many quotes fit the request. */
  fitting: number
  refusedBy: { code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts } | null
}

/** What a check can't know without sending the booking. */
export const PREFLIGHT_UNCHECKED = ["Avow's relay budget", "the supplier's own answer"] as const

/**
 * Whether ordering units of a service from an offer would pass the checks the buyer's agent can
 * make before it sends anything, with the price and the amounts behind the answer. An order whose
 * offer can't be priced in that quantity has no price or amounts to give.
 *
 * The mandate's limits count the reserve, which is the larger of the offer's two charges. The
 * price is paid outside the lock, and no limit a person signed counts it yet, so the answer
 * carries it for the agent to weigh itself.
 */
export type ServicePreflight =
  | {
      passes: true
      price: bigint
      amounts: RefusalAmounts
      terms: ServiceTerms
      /** The limits of the mandate the check ran under. */
      authorized: MandateLimits
      /**
       * Set when every limit passes and the mandate hands this booking to a person, so it's funded
       * only once the administrator approves it. Only a check asked `forPerson` answers so.
       */
      needsAdministrator?: true
    }
  | {
      passes: false
      code: ReasonCode
      layer: RefusalLayer
      price: bigint | null
      amounts: RefusalAmounts | null
      /** The terms the check read, or null when the offer can't be priced in that quantity. */
      terms: ServiceTerms | null
      /**
       * When the limit that refused lets the same order pass, as `Refusal.resumesAt` says, or null
       * or left out when nothing names a time.
       */
      resumesAt?: bigint | null
    }

/** What the buyer's mandate says of a bid, before anything is signed. */
export type BidPreflight =
  | { passes: true }
  | { passes: false; code: ReasonCode; layer: RefusalLayer }

/**
 * What a check of a service order can't know without sending it. The offer in an order is the
 * buyer's copy, so only the seller can say it still publishes that version and has capacity left.
 */
export const SERVICE_PREFLIGHT_UNCHECKED = [
  "Avow's relay budget",
  'whether the seller still publishes this version of the offer',
  "how much of the seller's capacity is left",
  'how many orders your business already has waiting',
] as const

/** One check the agent's machine made, and why it failed if it did. */
export interface SandboxCheck {
  name: string
  passed: boolean
  reason: ReasonCode | null
}

/** A commitment the agent made, with its reserve funded in the business's lock. */
export interface SandboxCommitment {
  /** Where the backing sits and the terms hash, which anyone can check against the lock. */
  readonly reference: CommitmentReference
  /** A link anyone can open to check the commitment, which carries the reference. */
  readonly link: string
  /**
   * A link anyone can open to read the commitment as a receipt, which carries the reference, the
   * terms' subject and the funding transaction, and nothing of the mandate.
   */
  readonly receipt: string
  /**
   * The console link where the business's administrator revokes the agent with the passkey, which
   * stops its new commitments. It grants nothing, and the agent only offers it.
   */
  readonly stop: string
  /**
   * The supplier as a report names it: Avow's demo GPU supplier, labelled a test business, or a
   * sandbox business no check has verified.
   */
  readonly seller: string
  /** The reserve, in dollars. */
  readonly amount: number
  /** The authority the agent has left after this booking, in dollars. */
  readonly left: number
  /** The limits of the mandate the booking ran under. */
  readonly authorized: MandateLimits
  /** Everything the SDK knows about the commitment, its salt included. Keep the salt private. */
  readonly commitment: Commitment
  /**
   * Checks the commitment on this machine with the open verifier, every check the buyer's side can
   * make. Avow's approval has to name this commitment, the supplier, the lock's token, the terms
   * and the mandate's caps and hash. The lock has to be one its business's trusted factory made,
   * holding the commitment under the terms hash, enforcing what the terms map to, under the
   * approval checked.
   * The agent's key has to be on the account, bound to the mandate's hash.
   */
  verify(): Promise<SandboxCheck[]>
  /**
   * Waits for the supplier to accept on the lock. It resolves true once the acceptance lands, and
   * false once the acceptance deadline passes without one, after which the reserve goes back.
   */
  accepted(): Promise<boolean>
}

/** A commitment the business's agent made, as the lock holds it now. */
export interface SandboxCommitmentRecord {
  reference: CommitmentReference
  link: string
  /** The reserve in dollars, as the lock holds it, or as the folder says while the lock is `unread`. */
  amount: number
  /** The supplier's business id, as the folder recorded it. The lock holds only its account. */
  supplier: string
  /** Unix seconds. */
  madeAt: bigint
  /** The lock's state for it now, or `unread` when the chain didn't answer. */
  state: RailState | 'unread'
  /**
   * Whether this agent's own key funded it, as the lock records the key that did, or null while the
   * lock wasn't read or holds nothing for it. One another key funded is another agent's, or was made
   * under a key this folder held before.
   */
  mine: boolean | null
  /** The key that funded it, as the lock records it, or null where `mine` is. */
  fundedBy: Address | null
  /** Whether a charge its supplier reported stands on the lock, once it's read. */
  reported: boolean | null
  /** What the lock still holds for it, in dollars, once it's read. */
  held: number | null
  /** Until when the supplier can accept on the lock, in unix seconds, once it's read. */
  acceptBy: bigint | null
  /**
   * What was bought and by when, from the folder's copy of the terms' subject, which hashes to the
   * terms hash the lock holds, or to the reference's while the lock is `unread`. Null when the
   * folder kept none, as before the SDK did, or its copy matches no such hash.
   */
  bought: BoughtItem | null
  /** The price the folder recorded, in dollars, which the lock never reads, or null for none. */
  price: number | null
  /**
   * What's known of a late cancellation of it. Avow is asked only about a booking this agent's key
   * funded that its supplier accepted, past free cancellation, since no other can have been
   * cancelled late and still count. Any other is `unseen` unless the folder kept one.
   */
  lateCancellation: LateCancellationSeen
  /** Why the agent chose this supplier, in the words the SDK wrote as it ordered, or null for none. */
  chosen: string | null
  /** The `#receipt=` link anyone can open to read the commitment. */
  receipt: string
  /** Whether it was made under the agent's current mandate, or under an earlier authority. */
  current: boolean
  /** When the lock gives back what it still holds, in unix seconds, once it's read. */
  releaseDate: bigint | null
  /**
   * Where cancelling it stands by this machine's clock, read from the lock: free, late with the
   * most it can cost, too late to change what can be charged, or closed. Null when the lock wasn't
   * read or holds nothing for it.
   */
  cancellation: CancellationStanding | null
}

/**
 * A booking whose reserve went out but which the agent couldn't see through. `landed` is `unknown`
 * when the funding transaction was sent and the chain didn't show whether it landed, and `yes` when
 * it landed and the agent's folder couldn't save the commitment. Either way the business's lock may
 * hold the reserve, which it gives back by the release date when nothing is charged.
 */
export class UnsettledCommitment extends Error {
  readonly reference: CommitmentReference
  readonly link: string
  /** The reserve, in micros. */
  readonly amount: bigint
  readonly releaseDate: bigint
  readonly landed: 'yes' | 'unknown'
  constructor(
    message: string,
    o: {
      reference: CommitmentReference
      link: string
      amount: bigint
      releaseDate: bigint
      landed: 'yes' | 'unknown'
      cause: unknown
    },
  ) {
    super(message, { cause: o.cause })
    this.name = 'UnsettledCommitment'
    this.reference = o.reference
    this.link = o.link
    this.amount = o.amount
    this.releaseDate = o.releaseDate
    this.landed = o.landed
  }
}

/**
 * What counts toward an agent's limits at one moment, in dollars, all from one count, or `unread`
 * where Avow serves a count and couldn't give it. Then nothing says what's left, and the folder
 * may know less than Avow, so no figure stands in.
 */
export type CountedNow = Counted | { by: 'unread' }

/** What an agent's limits have left, by a count that was read. */
export interface Counted {
  /** Whose count it is, Avow's or the agent's own folder's. */
  by: CountedLimits['by']
  /** What the agent committed within its limit's period, or null when its mandate has no such limit. */
  committedInPeriod: number | null
  /** What the agent's key can still move today, or null when its mandate sets no daily limit. */
  dailyLeft: number | null
  /** What the agent's key has left of a one-time limit, or null when its mandate sets none. */
  oneTimeLeft: number | null
}

/** An agent with authority to commit a sandbox business, within the mandate it holds. */
export interface SandboxAgent {
  /** The most the agent can hold in bookings at once, in dollars. */
  readonly authority: number
  /** The most the agent's key can move in a day, in dollars, or null when it has no daily limit. */
  readonly dailyLimit: number | null
  /**
   * The most one commitment's price may come to, in dollars, or null when the agent's mandate has
   * no price limit. The lock never reads a price, so the SDK and Avow are the two layers that hold
   * the agent to it.
   */
  readonly priceCapPerCommitment: number | null
  /**
   * The most the prices of the agent's commitments may come to within any rolling window, in
   * dollars, with the window in seconds, or null when its mandate has no such limit. The SDK and
   * Avow hold the agent to it, and the lock never reads a price.
   */
  readonly pricePeriodLimit: { limit: number; periodSeconds: bigint } | null
  /**
   * What the agent committed within that window, in dollars, or null when its mandate has no such
   * limit. It's Avow's count, the one that binds, or the folder's own where the deployment serves
   * none, as `counted` says. It throws `CountUnread` where Avow couldn't give its count.
   */
  committedInPeriod(): Promise<number | null>
  /** What counts toward the agent's limits now, from one read of the count, with whose count it is. */
  counted(): Promise<CountedNow>
  readonly suppliers: readonly SandboxSupplier[]
  readonly business: { account: Address; lock: Address; businessId: string }
  /** The mandate the business's root key authorized for the agent. */
  readonly mandate: MandateProof
  readonly mandateHash: Hex
  /**
   * Whether the agent's key only signs, so it moves no money and its person's passkey funds each
   * booking they approve. It throws when the chain couldn't say.
   */
  signsOnly(): Promise<boolean>
  /** The authority the agent has left, in dollars, as the lock counts it. */
  left(): Promise<number>
  /**
   * The limits of the newest mandate the agent acts under, read as every check reads them, for a
   * report to state as the mandate states them.
   */
  limits(): Promise<MandateLimits>
  /**
   * What the agent's key can still move today, in dollars, by the account's keychain and by Avow's
   * count, whichever leaves less. It throws `CountUnread` where Avow couldn't give its count.
   */
  dailyLeft(): Promise<number | null>
  /**
   * What the key has left of a one-time limit, in dollars, or null when its mandate sets it none.
   * It never refills, so once a booking spends it the key moves nothing more. A reserve Avow
   * approved counts from then, before it reaches the lock. It throws `CountUnread` as `dailyLeft`
   * does.
   */
  oneTimeLeft(): Promise<number | null>
  /**
   * Why Avow's newest mandate for this agent couldn't be read, or null when it was. Until it's
   * read the limits here are the last ones the agent held, and it checks and books nothing.
   */
  limitsProblem(): Promise<string | null>
  /**
   * Every commitment this folder's agent made, each with its state on the lock now. Another
   * agent's commitments, and those of this agent's workers, are kept in their own folders.
   */
  commitments(): Promise<SandboxCommitmentRecord[]>
  /**
   * How many of the folder's records `commitments` leaves out, since they don't read as a commitment
   * or name a lock that isn't the business's own.
   */
  unreadableRecords(): Promise<number>
  /**
   * Whether a booking would pass now, without moving money or signing anything: the mandate check
   * Avow runs, against what the lock holds under the mandate and every one it replaced, and what
   * the keychain lets the key move today. It reads the chain, sends nothing to the supplier, and
   * asks Avow only for the agent's mandates, at most every half minute.
   */
  check(booking: SandboxBooking): Promise<SandboxPreflight>
  /**
   * Whether ordering `quantity` units from a service offer would pass now, without sending the
   * order, signing or moving money. It prices the offer, asks Avow whether it knows the seller,
   * then runs the mandate check Avow runs on the terms the offer builds, under the mandate the
   * agent holds now: the seller and the service category, the reserve against each cap, what the
   * lock already holds, the mandate's end against the commitment's window, and what the keychain
   * lets the key move today. Nothing is sent to the seller.
   */
  checkOrder(order: {
    offer: ServiceOfferVersion
    quantity: number
    /** When the order's terms are built, in unix seconds, now when left out. */
    builtAt?: bigint
    /**
     * A change to the mandate nobody has approved, which the check reads as though it applied, so
     * an agent can find every change a booking needs before it asks for them in one request. It
     * changes no mandate and grants nothing, an answer under it books nothing, and `buy` and
     * `book` never pass one.
     */
    assume?: MandateChangeTerms
    /**
     * Limits only a mandate the administrator signs in the console raises, which the check reads as
     * though they were signed, in the same way as `assume`. A higher daily limit is read on the
     * key's chain limit too, since the administrator sets both together.
     */
    assumeSigned?: SignedLimits
    /**
     * Set by a caller that can put the booking to the administrator, as `buy` and `negotiate` do.
     * A booking that passes every limit and that the mandate hands to a person then passes with
     * `needsAdministrator`. Left out, it's refused as `approval.human_required`.
     */
    forPerson?: true
  }): Promise<ServicePreflight>
  /**
   * Whether the agent's mandate lets it stand behind a bid on an offer auction, as the buyer, by
   * the spec's `bidMandateCheck`, under the mandate it holds now and with what the lock holds open
   * under it and every one it replaced and what its key committed in the mandate's period. It reads
   * the chain and Avow's record of the seller, and signs and sends nothing. A bid the mandate hands
   * to a person is refused as `approval.human_required`, since the award passes such a bid over,
   * and one whose mandate doesn't name the auction's seller as `mandate.supplier_not_allowed`.
   */
  checkBid(base: AuctionCheckBase): Promise<BidPreflight>
  /**
   * Searches Avow's directory of offers, signed by the agent's key under its business's lock. Avow
   * answers with the listed offers that fit, each priced for the quantity and checked against the
   * agent's current mandate and what its lock holds, the ones the mandate allows first. With
   * `needingApproval`, those it doesn't allow yet follow, each with what the administrator would
   * have to change. Every supplier listed is a sandbox business no check has verified, and the
   * result says so on each.
   *
   * A result grants nothing. It says each offer passed the agent's mandate when Avow searched, and
   * booking one checks the mandate and the funds again. Avow refuses a version replaced or
   * withdrawn since. The answer is taken only once it answers this search under the mandate the
   * agent holds, checked just now, and anything else throws. A sandbox that holds no seller's
   * mandates lists nothing, and answers `{ ok: false }` with a notice saying so.
   */
  searchOffers(search: OfferSearchInput): Promise<OfferSearchOutcome>
  /**
   * Books with one of the agent's suppliers. It resolves with the commitment once the reserve is
   * funded, and throws a `Refusal` when the booking is refused before any money moves. The same
   * booking made again within the hour throws `AlreadyBought`, which says where the first stands, and
   * one whose reserve may still land throws `PurchaseUnsettled`. Neither signs or sends anything.
   */
  book(booking: SandboxBooking): Promise<SandboxCommitment>
  /**
   * Books with one of the agent's suppliers on terms already written, such as an offer's, with the
   * reserve those terms set. It checks, refuses and funds as `book` does.
   */
  bookTerms(
    booking: {
      supplier: string
      terms: GpuReservationTerms
      /**
       * What the person asked for. When it's given, terms that break any part of it are refused
       * with its `booking.*` code before anything is signed.
       */
      request?: GpuBookingRequest
    } & Omit<BuyingIntent, 'words' | 'asked'>,
  ): Promise<SandboxCommitment>
  /**
   * Asks each of the agent's suppliers for offers over the request's window, or only the one named,
   * runs the mandate check on every quote that carries the request out, and gives the best of those
   * that pass, at most three. It signs nothing, moves no money and picks no quote, so the person
   * chooses on the card.
   */
  quoteGpu(request: GpuBookingRequest, options?: { supplier?: string }): Promise<CheckedGpuQuotes>
  /**
   * The suppliers the agent can book with now, as `bookableSuppliers` says, under the newest
   * mandate it holds, which it reads again from Avow at most every half minute. A replacement
   * mandate that names another supplier shows here once it's read.
   */
  bookable(): Promise<SandboxSupplier[]>
  /**
   * Asks the business's administrator to raise one of the agent's limits, to `to` dollars, from
   * what its current mandate holds. It only asks: the administrator decides with their passkey on
   * the page the link opens, and the agent can use the new limit once the request is active.
   */
  askToRaise(raise: { limit: RaisableLimit; to: number }): Promise<AskedChange>
  /**
   * Asks the business's administrator to name a supplier, by its Avow business id, on the lock and
   * in the agent's mandate. Naming it on the lock lets every agent whose mandate allows it commit
   * with it, which the signing page says.
   */
  askToNameSupplier(supplier: string): Promise<AskedChange>
  /**
   * Asks the business's administrator to open the lock to suppliers listed in the testnet's
   * registry, up to `cap` dollars held with them at once, for every agent whose limits allow one.
   */
  askToOpen(cap: number): Promise<AskedChange>
  /**
   * Asks the business's administrator for every change in `change` at once, in one request, each
   * with the agent's own line saying why: suppliers added and removed, the categories its mandate
   * commits to, and its limits. `test_sellers` in place of the suppliers to add names every test
   * seller the sandbox lists. Each value it replaces is read from the mandate the agent holds now.
   * It only asks: the administrator decides with their passkey on the page the link opens, and the
   * agent acts on the change once the request is active, as `agentRequest` says.
   */
  askToChange(change: MandateChangeInput): Promise<AskedChange>
  /**
   * Funds a booking the administrator approved, by the id of the request `bookTerms` or `book`
   * filed for it when it threw `AwaitingAdministrator`. It funds only the booking the agent kept for
   * that request, only while the request is approved under the mandate the agent holds now, and
   * with the administrator's signed approval of exactly it. The mandate check runs again first, so
   * a booking over any limit is still refused. It resolves and throws as `book` does.
   */
  confirmBooking(requestId: string): Promise<SandboxCommitment>
}

const DAY = 86_400n
const systemClock = () => BigInt(Math.floor(Date.now() / 1000))
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const describe = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

/** Posts a business's events to its session in order, never holding up the caller. */
export function sessionReporter(m: {
  session: SandboxSession
  key: RequestKey
  domain: AvowDomain
  apiUrl: string
  fetch: typeof fetch
  log: (line: string) => void
}): (event: SessionEvent) => void {
  const relay = sessionRelay({
    baseUrl: m.apiUrl,
    sessionId: m.session.id,
    key: m.key,
    domain: m.domain,
    fetch: m.fetch,
    retryFor: 15n,
    attemptTimeout: 10_000,
  })
  let queue: Promise<void> = Promise.resolve()
  let warned = false
  return (event) => {
    queue = queue.then(
      () =>
        relay.post(event).then(
          () => {},
          (error) => {
            if (warned) return
            warned = true
            m.log(`The screen didn't get this run's events: ${describe(error)}`)
          },
        ),
      () => {},
    )
  }
}

/** Checks a session a caller passed. */
export function checkSession(session: SandboxSession | null): SandboxSession | null {
  if (session && (!isSessionId(session.id) || !Number.isInteger(session.run) || session.run < 1)) {
    throw new RangeError('The session needs a session id and a run number from 1 up')
  }
  return session
}

/** The daily limit the root key set on the agent's key for the lock's token, in micros. */
export { dailyLimitOf }

/** What the agent's key can still move today, in micros, as the account's keychain counts it. */
export async function keyLeftToday(
  client: SandboxClient,
  account: Address,
  key: Address,
  token: Address,
): Promise<bigint> {
  return (await keyLimitNow(client, account, key, token)).remaining
}

/**
 * What the agent's key can still move in its current period, and when that period ends in unix
 * seconds, as the account's keychain counts them. The keychain refills the key's limit once its
 * period ends, so the end is when a key held to its daily limit can move again.
 */
export async function keyLimitNow(
  client: SandboxClient,
  account: Address,
  key: Address,
  token: Address,
): Promise<{ remaining: bigint; periodEnd: bigint }> {
  const [remaining, periodEnd] = await client.readContract({
    address: Addresses.accountKeychain,
    abi: Abis.accountKeychain,
    functionName: 'getRemainingLimitWithPeriod',
    args: [account, key, token],
  })
  return { remaining, periodEnd }
}

/**
 * What any call the agent makes stands on: its item from the store, the deployment its business
 * was set up on, its own key with the business's account, and the business's lock as the domain
 * its requests are signed under. It never reads the business's key.
 */
export async function agentContext(
  options: Pick<SandboxAgentOptions, 'fetch' | 'store' | 'screenUrl' | 'deployment'>,
) {
  const send = options.fetch ?? processFetch
  const store = options.store ?? platform.store?.()
  if (!store) {
    throw new Error(
      'The agent needs the folder its business set up. In Node that is the .avow folder, and anywhere else pass a store.',
    )
  }
  const item = await loadAgentItem(store)
  if (!item) {
    throw new Error(
      "This agent has no authority yet. Connect it with avow-sandbox connect, or in a folder create-avow-agent made run npm start, which sets up your business and asks you before it signs your agent's mandate.",
    )
  }
  const screenUrl = options.screenUrl ?? SANDBOX_SCREEN_URL
  const deployment = options.deployment ?? (await loadSandboxDeployment(screenUrl, send))
  if (!madeOn(item.business, deployment)) {
    throw new Error(
      'The sandbox runs a new deployment now. Run npm start to set your business up on it.',
    )
  }
  const agentKey: AgentKey = Account.fromSecp256k1(item.agentKey, {
    access: item.business.account,
  })
  if (!isAddressEqual(agentKey.accessKeyAddress, item.mandate.message.agentKey)) {
    throw new Error("The agent's key isn't the one its mandate names")
  }
  const domain: AvowDomain = { chainId: deployment.chainId, verifyingContract: item.business.lock }
  return { send, store, item, screenUrl, deployment, agentKey, domain }
}

/**
 * The agent of a sandbox business, acting with only its own key under the mandate its business
 * signed. It reads the agent's item from the store and never the business's key, and it has no
 * call that signs a mandate, enrolls a key or changes the authority. Run `npm start` first, which
 * sets the business up and asks before it signs the agent's mandate.
 */
export async function sandboxAgent(options: SandboxAgentOptions = {}): Promise<SandboxAgent> {
  const log = options.log ?? ((line: string) => console.log(line))
  const { send, store, item, screenUrl, deployment, agentKey, domain } = await agentContext(options)
  const client: SandboxClient = moderatoClient(deployment.rpcUrl)
  const session = checkSession(
    options.session !== undefined ? options.session : (platform.session?.() ?? null),
  )
  const report = session
    ? sessionReporter({
        session,
        key: agentRequestKey(agentKey),
        domain,
        apiUrl: deployment.apiUrl,
        fetch: send,
        log,
      })
    : () => {}
  const run = session?.run ?? 0
  const source = options.source ?? 'script'
  report({ type: 'run_started', run, source, tool: options.tool ?? null })
  const mandates = () =>
    heldMandates({
      apiUrl: deployment.apiUrl,
      client,
      agentKey,
      account: item.business.account,
      keyAuthorizedIn: item.keyAuthorizedIn,
      domain,
      send,
      isAccountSignature: tempoKeychainCheck(client),
    })
  // The administrator may have replaced the mandate since this folder was set up, so the agent
  // starts under the one Avow holds now. With no such route on Avow it keeps the one it enrolled
  // with, and when the read fails it checks and books nothing until a later read succeeds.
  const started = await mandates().then(
    (chain) => ({ chain, problem: null, revoked: false }),
    (error: unknown) => ({
      chain: null,
      problem: error instanceof Error ? error.message : String(error),
      revoked: saysRevoked(error),
    }),
  )
  if (started.problem) log(`Couldn't read this agent's mandates: ${started.problem}`)
  return booker({
    mandates,
    started,
    log,
    deployment,
    client,
    store,
    agentKey,
    mandate: item.mandate,
    mandateHash: item.mandateHash,
    keyAuthorizedIn: item.keyAuthorizedIn,
    business: {
      account: item.business.account,
      lock: item.business.lock,
      businessId: item.business.businessId,
    },
    suppliers: item.suppliers,
    screenUrl,
    run,
    source,
    report,
    send,
  })
}

/**
 * The suppliers an agent can book with: those its folder reaches that its mandate names, in the
 * folder's order. It's the one rule for it, which the SDK's check, the quotes it finds and the
 * MCP server's tools all read, and the mandate check refuses any other supplier.
 */
export const bookableSuppliers = (a: {
  suppliers: readonly SandboxSupplier[]
  mandate: MandateProof
}): SandboxSupplier[] => a.suppliers.filter((s) => a.mandate.message.suppliers.includes(s.id))

/** The mandate an agent acts under, and the hashes of those it replaced, newest first. */
interface Held {
  mandate: MandateProof
  hash: Hex
  earlier: Hex[]
}

/** What the booker holds from a chain of mandates, or null when there's none to hold. */
function heldFrom(chain: MandateChain | null): Held | null {
  return chain && { mandate: chain.current.proof, hash: chain.current.hash, earlier: chain.earlier }
}

const sameHash = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase()

/** The agent's side of booking, under the mandate it holds. */
function booker(m: {
  deployment: SandboxDeployment
  client: SandboxClient
  store: SandboxStore
  agentKey: AgentKey
  mandate: MandateProof
  mandateHash: Hex
  keyAuthorizedIn: Hex
  business: { account: Address; lock: Address; businessId: string }
  suppliers: SandboxSupplier[]
  screenUrl: string
  run: number
  source: AgentSource
  report: (event: SessionEvent) => void
  send: typeof fetch
  /** Every mandate the agent has held, from Avow, or null when Avow has no such route. */
  mandates: () => Promise<MandateChain | null>
  /** What reading the chain gave when the agent started. */
  started: { chain: MandateChain | null; problem: string | null; revoked: boolean }
  log: (line: string) => void
}): SandboxAgent {
  const { deployment, client, run, source, report, send } = m
  const { lock, account } = m.business
  const domain: AvowDomain = { chainId: deployment.chainId, verifyingContract: lock }
  /** The one place this agent's commitments sit, whatever the folder's records name. */
  const here = { chainId: deployment.chainId, lock }
  const token = moderatoUsdToken(deployment.token)
  const asking = { apiUrl: deployment.apiUrl, agentKey: m.agentKey, domain, send }
  const linkWant = wantLinker({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(m.agentKey),
    domain,
    fetch: send,
  })
  /** What holds every way of booking to one purchase, with this folder's service orders too. */
  const asAgent = avowRequests({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 120n,
    fetch: send,
  })
  const intents = intentDesk({
    store: m.store,
    domain,
    asAgent,
    held: (commitmentId) => readBacking(client, lock, commitmentId, 'buyer'),
    finalizedTime: async () => (await client.getBlock({ blockTag: 'finalized' })).timestamp,
    orderLive: orderLiveAt({ asAgent, domain, now: systemClock }),
    now: systemClock,
    screenUrl: m.screenUrl,
  })
  /** The commitments Avow was asked to fund in this run, by commitment id in lower case. */
  const askedAvow = new Set<string>()

  // The mandate the agent acts under, which the administrator can replace without touching its
  // key, and the hashes of those it replaced, whose open reserves count against its limit too.
  // Avow is asked again at most every half minute. While the last read failed, or served a chain
  // the agent can't take, the agent keeps what it held and checks and books nothing, since the
  // administrator may have lowered its limits. An API with no such route isn't a failure.
  let held: Held = heldFrom(m.started.chain) ?? {
    mandate: m.mandate,
    hash: m.mandateHash,
    earlier: [],
  }
  let problem = m.started.problem
  /** Whether the read failed since the business revoked this agent's key, which is for good. */
  let revoked = m.started.revoked
  /** Why nothing is checked or booked while the mandates can't be read. */
  const unread = (): ReasonCode => (revoked ? 'agent.revoked' : 'service.unavailable')
  let readAt = Date.now()
  async function current(fresh = false): Promise<Held> {
    if (!fresh && Date.now() - readAt < 30_000) return held
    readAt = Date.now()
    const before = problem
    try {
      const next = heldFrom(await m.mandates())
      problem = null
      // A chain without the mandate the agent holds would take it back to limits the
      // administrator replaced. This holds within one process, and a new process starts from
      // whatever Avow serves, checked against the key.
      const keeps = next && [next.hash, ...next.earlier].some((h) => sameHash(h, held.hash))
      if (next && keeps) held = next
      else if (next) problem = 'Avow served mandates that leave out the one this agent holds'
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error)
      revoked ||= saysRevoked(error)
    }
    if (problem && problem !== before) m.log(`Couldn't read this agent's mandates: ${problem}`)
    return held
  }
  const capOf = (h: Held) => h.mandate.message.capOpenReserves
  const priceCapOf = (h: Held) => h.mandate.message.priceCapPerCommitment ?? null
  const counting: AgentCountInput = { ...asking, store: m.store, now: systemClock }
  const messageOf = (h: Held) => ({ mandate: h.mandate.message, hash: h.hash })
  const sameItem = sameItemReader({ ...asking, now: systemClock })
  /**
   * What counts toward the mandate's limits for the check a booking or a bid makes just before
   * Avow makes its own: Avow's count, or the folder's where it can't be read, since Avow refuses
   * what the folder doesn't know of. Nothing shown to a person or a model reads this.
   */
  const countedBeforeAvow = (h: Held, excluding?: Hex): Promise<CountedLimits> =>
    countedLimits(counting, messageOf(h), excluding).catch(() =>
      countedInFolder(counting, h.mandate.message),
    )
  /**
   * What counts toward the mandate's limits, for a figure that's shown. A count Avow couldn't give
   * throws, since the folder may know less and would show more left than there is. One made under
   * another mandate has the agent read its own again.
   */
  async function countedShown(): Promise<{ h: Held; counted: CountedLimits }> {
    const h = await current()
    try {
      return { h, counted: await countedLimits(counting, messageOf(h)) }
    } catch (error) {
      if (!(error instanceof CountedUnderAnother)) throw new CountUnread({ cause: error })
    }
    const newer = await current(true)
    try {
      return { h: newer, counted: await countedLimits(counting, messageOf(newer)) }
    } catch (error) {
      throw new CountUnread({ cause: error })
    }
  }
  /** The mandate's limit over a period as a refusal gives it, with what the key committed. */
  const periodAmounts = (limit: PricePeriodLimit, committed: CommittedInPeriod) => ({
    limit: limit.amount,
    period: limit.period,
    committed: committed === 'not_counted' ? null : committed,
  })
  const dailyLimitOf_ = (h: Held) => dailyLimitOf(h.mandate.message, deployment.token)

  /** What the lock holds open under the current mandate and every one it replaced. */
  async function openAcross(h: Held): Promise<bigint> {
    const each = await Promise.all(
      [h.hash, ...h.earlier].map((hash) => readOpenReserves(client, lock, hash)),
    )
    return each.reduce((a, b) => a + b, 0n)
  }

  /** The authority left, read from the lock, which Avow's reserve check reads too. */
  async function leftNow(): Promise<bigint> {
    const h = await current()
    const cap = capOf(h)
    for (let i = 1; ; i++) {
      try {
        const open = await openAcross(h)
        return open >= cap ? 0n : cap - open
      } catch (error) {
        if (i >= 3) throw error
        await pause(1000)
      }
    }
  }

  /**
   * Whether the key only signs. A person's passkey then funds what it agrees, so the keychain's
   * limits, which let the key move nothing, say nothing of what can be booked.
   */
  const readSignsOnly = signsOnlyReader(client, account, m.agentKey.accessKeyAddress)
  const signsOnly = (h: Held) => readSignsOnly(h.mandate.message)

  const dailyLeftUnder = async (h: Held) =>
    dailyLimitOf_(h) === null || (await signsOnly(h))
      ? null
      : keyLeftToday(client, account, m.agentKey.accessKeyAddress, deployment.token)

  /**
   * What the key can still move under a limit the keychain gave as `onChain`, by Avow's count too,
   * the lesser one. Avow counts a reserve from its approval, and the keychain once it landed.
   */
  const lessApproved = (h: Held, onChain: bigint | null, counted: CountedLimits) => {
    const room = approvalRoom(h.mandate.message, deployment.token, counted)
    return onChain !== null && room !== null && room < onChain ? room : onChain
  }
  /** What the key can still move today, or null where the mandate sets it no daily limit. */
  async function dailyLeftNow(): Promise<bigint | null> {
    const { h, counted } = await countedShown()
    return lessApproved(h, await dailyLeftUnder(h), counted)
  }

  /**
   * What the key has left of a one-time limit, read from the keychain the same way as the daily
   * limit, or null when the mandate sets the key no one-time limit. It never refills, so once a
   * booking spends it nothing more moves with this key.
   */
  const oneTimeLeftUnder = async (h: Held) =>
    oneTimeLimitOf(h.mandate.message, deployment.token) === null || (await signsOnly(h))
      ? null
      : keyLeftToday(client, account, m.agentKey.accessKeyAddress, deployment.token)
  /** What's left of the key's one-time limit once each reserve on its way is counted, or null. */
  async function oneTimeLeftNow(): Promise<bigint | null> {
    const { h, counted } = await countedShown()
    return lessApproved(h, await oneTimeLeftUnder(h), counted)
  }

  /**
   * When the limit that refused lets the same booking pass, as `Refusal.resumesAt` says. A read
   * that fails names no time, and the refusal stands either way.
   */
  async function resumesAtFor(
    h: Held,
    code: ReasonCode,
    amounts: RefusalAmounts,
  ): Promise<bigint | null> {
    try {
      return beforeMandateEnds(await limitFreesAt(h, code, amounts), h.mandate.message.expiry)
    } catch {
      return null
    }
  }

  /** When the limit behind `code` lets the same booking pass, before the mandate's end is read. */
  async function limitFreesAt(
    h: Held,
    code: ReasonCode,
    amounts: RefusalAmounts,
  ): Promise<bigint | null> {
    const now = systemClock()
    if (code === 'keychain.over_daily_limit') {
      if (dailyLimitOf_(h) === null) return null
      const { periodEnd } = await keyLimitNow(
        client,
        account,
        m.agentKey.accessKeyAddress,
        deployment.token,
      )
      return keyDayEnds(periodEnd, now)
    }
    if (code === 'mandate.over_open_reserves_cap') {
      const hashes = new Set([h.hash, ...h.earlier].map((x) => x.toLowerCase()))
      const mine = onLock(await loadCommitments(m.store), here).commitments.filter((c) =>
        hashes.has(c.mandateHash.toLowerCase()),
      )
      const read = await Promise.all(
        mine.map((c) => readBacking(client, lock, c.reference.commitmentId, 'buyer')),
      )
      return heldComesBackBy(
        read.flatMap((b) => (b ? [b] : [])),
        { needed: amounts.needed, left: amounts.left, cap: amounts.authority },
      )
    }
    if (code === 'mandate.over_price_period_limit') {
      const limit = h.mandate.message.pricePeriodLimit
      if (!limit || amounts.price === null) return null
      const committed = (await loadCommitments(m.store)).map((c) => ({
        madeAt: c.madeAt,
        price: c.price ?? 0n,
      }))
      // The folder knows when each commitment it keeps leaves the window. Where Avow counts another
      // total, the folder's times say nothing about it, so no time is named.
      const inFolder = (await countedInFolder(counting, h.mandate.message)).committed
      if (amounts.pricePeriodLimit?.committed !== inFolder) return null
      return periodFreesAt(committed, {
        limit: limit.amount,
        period: limit.period,
        price: amounts.price,
        now,
      })
    }
    return null
  }

  /** `limitsNow`, with when the limit that refused lets the same booking pass. */
  async function limits(
    h: Held,
    ask: Parameters<typeof limitsNow>[1],
  ): Promise<Awaited<ReturnType<typeof limitsNow>> & { resumesAt: bigint | null }> {
    const r = await limitsNow(h, ask)
    return {
      ...r,
      resumesAt: r.refused ? await resumesAtFor(h, r.refused.code, r.amounts) : null,
    }
  }

  /**
   * Whether a booking passes every check the agent can make before anyone signs, under one
   * mandate, with the amounts behind the answer. It's the same check Avow runs, with the open
   * reserves the lock holds under that mandate and every one it replaced and what Avow counts
   * toward its other limits, then the keychain's daily limit or what's left of its one-time limit.
   * A count Avow serves but can't give now refuses, since a booking promised without it could be
   * one Avow refuses. `check` answers with it, and `book` runs it first.
   */
  async function limitsNow(
    h: Held,
    ask: {
      supplier: string
      category: string
      terms: GpuReservationTerms | ServiceTerms
      /** Whether the SDK refuses the supplier itself, before the mandate is read. */
      unreachable: boolean
      /**
       * Whether the agent can put a booking the mandate hands to a person to the administrator,
       * as it can a GPU booking. Where it can't, such a booking is refused.
       */
      forPerson: boolean
      /**
       * Whether the check assumes a higher daily limit than the key has on the chain, which then
       * says nothing of what the key could move. Avow's count of what it approved still does.
       */
      assumesDaily?: boolean
      /** A person approved exactly this booking, so the same item asks nothing more. */
      approvedByPerson?: boolean
    },
    /** A booking Avow may have approved already, which its count then holds. */
    excluding?: Hex,
  ): Promise<{
    refused: { code: ReasonCode; layer: RefusalLayer } | null
    amounts: RefusalAmounts
    /** The booking's price, as the mandate check reads it. */
    price: bigint
    needsPerson: boolean
  }> {
    const { terms } = ask
    const reserve = terms.backing.amount
    const { mandate } = h
    const cap = capOf(h)
    const price = termsPrice(terms)
    // With the mandates unread the check refuses below, so nothing more is asked of Avow.
    const counted = problem
      ? null
      : countedLimits(counting, messageOf(held), excluding).catch(async (error: unknown) => {
          // The mandate was replaced since the agent read it, so the next check starts from the
          // new one.
          if (error instanceof CountedUnderAnother) await current(true)
          // Its mandates are kept for half a minute, so the count can be the first to say it.
          revoked ||= saysRevoked(error)
          return null
        })
    const [open, onChainToday, oneTimeLeft, count, inFolder] = await Promise.all([
      openAcross(h),
      ask.assumesDaily ? null : dailyLeftUnder(h),
      oneTimeLeftUnder(h),
      counted,
      countedInFolder(counting, h.mandate.message),
    ])
    const period = h.mandate.message.pricePeriodLimit
    // Avow counts over the periods of the mandate it holds. A check under a change that sets another
    // period reads the folder's count over that one.
    const samePeriod = period?.period === held.mandate.message.pricePeriodLimit?.period
    const committed = count !== null && samePeriod ? count.committed : inFolder.committed
    const room = count && approvalRoom(h.mandate.message, deployment.token, count)
    const dailyLeft =
      onChainToday !== null && room !== null && room < onChainToday ? room : onChainToday
    const amounts: RefusalAmounts = {
      needed: reserve,
      left: open >= cap ? 0n : cap - open,
      authority: cap,
      capPerCommitment: mandate.message.capPerCommitment,
      price,
      priceCapPerCommitment: priceCapOf(h),
      pricePeriodLimit: period ? periodAmounts(period, committed) : null,
      dailyLimit: dailyLimitOf_(h),
      dailyLeft,
    }
    const no = (code: ReasonCode, layer: RefusalLayer) => ({
      refused: { code, layer },
      amounts,
      price,
      needsPerson: false,
    })
    if (problem || count === null) return no(unread(), 'avow')
    if (ask.unreachable) return no('mandate.supplier_not_allowed', 'sdk')
    const check = (read: SameItemRead) =>
      checkMandate({
        mandate: mandate.message,
        request: {
          commitmentId: zeroHash,
          agentKey: m.agentKey.accessKeyAddress,
          supplier: ask.supplier,
          payee: zeroAddress,
          category: ask.category,
          terms,
        },
        token,
        openReserves: open,
        committedInPeriod: committed,
        sameItem: read,
        // The folder's mandate is the one the key was put on with, first in its chain.
        beganAsBudget: isSetupBudgetMandate(m.mandate.message),
        revoked: false,
        now: systemClock(),
        profile: TESTNET_DEMO_PROFILE,
      })
    const amountsAllow = check('not_read')
    const allowed =
      amountsAllow.result === 'approved' && !ask.approvedByPerson && asksAPerson(mandate.message)
        ? check(
            await sameItem.read({ supplier: ask.supplier, terms, commitmentId: excluding ?? null }),
          )
        : amountsAllow
    const needsPerson = allowed.result === 'needs_human' && ask.forPerson
    if (allowed.result !== 'approved' && !needsPerson) {
      // Only the open reserves come from the lock, which Avow's check reads too.
      return no(
        allowed.reason,
        allowed.reason === 'mandate.over_open_reserves_cap' ? 'avow' : 'sdk',
      )
    }
    const units = toTokenUnits(reserve, token.decimals)
    if (onChainToday !== null && units > onChainToday) {
      const refused = no('keychain.over_daily_limit', 'keychain')
      return { ...refused, amounts: { ...amounts, dailyLeft: onChainToday } }
    }
    // A one-time limit never refills, so no change to the mandate and no person's approval gets a
    // reserve past what's left of it.
    if (oneTimeLeft !== null && units > oneTimeLeft) {
      return no('keychain.over_one_time_limit', 'keychain')
    }
    // Avow counts each reserve it approved from when it approved it, so it can hold the key to less
    // than the keychain has left, such as while an approved reserve is still on its way.
    if (room !== null && units > room) return no('mandate.over_payment_limit', 'avow')
    return { refused: null, amounts, price, needsPerson }
  }

  /**
   * A GPU booking as `limits` takes it. The SDK refuses a supplier the mandate doesn't name, or
   * one this deployment can't reach, before anything else.
   */
  const gpuAsk = (h: Held, supplierId: string, terms: GpuReservationTerms) => ({
    supplier: supplierId,
    category: COMPUTE_CATEGORY,
    terms,
    forPerson: true,
    unreachable: !bookableSuppliers({ suppliers: m.suppliers, mandate: h.mandate }).some(
      (s) => s.id === supplierId,
    ),
  })

  /** A refusal under the mandate the booking ran under, with what's left now. */
  async function refusal(
    h: Held,
    r: {
      code: ReasonCode
      layer: RefusalLayer
      needed: bigint
      price: bigint
      leftBefore: bigint
    },
    extra: { decisionId?: string | null; cause?: unknown },
  ): Promise<Refusal> {
    const open = await openAcross(h).catch(() => null)
    const cap = capOf(h)
    const left = open === null ? r.leftBefore : open >= cap ? 0n : cap - open
    // What Avow couldn't count goes unsaid, and the refusal stands either way.
    const counted = await countedLimits(counting, messageOf(h)).catch(() => null)
    const dailyLeft =
      counted &&
      (await dailyLeftUnder(h).then(
        (onChain) => lessApproved(h, onChain, counted),
        () => null,
      ))
    const period = h.mandate.message.pricePeriodLimit
    const amounts: RefusalAmounts = {
      needed: r.needed,
      left,
      authority: cap,
      capPerCommitment: h.mandate.message.capPerCommitment,
      price: r.price,
      priceCapPerCommitment: priceCapOf(h),
      pricePeriodLimit: period ? periodAmounts(period, counted?.committed ?? 'not_counted') : null,
      dailyLimit: dailyLimitOf_(h),
      dailyLeft,
    }
    report({ type: 'refused', run, source, code: r.code, layer: r.layer, amounts })
    const resumesAt = await resumesAtFor(h, r.code, amounts)
    return new Refusal(
      { code: r.code, layer: r.layer, amounts, decisionId: extra.decisionId ?? null, resumesAt },
      extra.cause === undefined ? undefined : { cause: extra.cause },
    )
  }

  return {
    get authority() {
      return toDollars(capOf(held))
    },
    get dailyLimit() {
      const limit = dailyLimitOf_(held)
      return limit === null ? null : toDollars(limit)
    },
    get priceCapPerCommitment() {
      const cap = priceCapOf(held)
      return cap === null ? null : toDollars(cap)
    },
    get pricePeriodLimit() {
      const limit = held.mandate.message.pricePeriodLimit
      return limit ? { limit: toDollars(limit.amount), periodSeconds: limit.period } : null
    },
    async committedInPeriod() {
      const { committed } = (await countedShown()).counted
      return committed === 'not_counted' ? null : toDollars(committed)
    },
    async counted() {
      const read = await countedShown().catch((error: unknown) => {
        if (error instanceof CountUnread) return null
        throw error
      })
      if (read === null) return { by: 'unread' }
      const { h, counted } = read
      const [today, once] = await Promise.all([dailyLeftUnder(h), oneTimeLeftUnder(h)])
      const left = (onChain: bigint | null) => {
        const least = lessApproved(h, onChain, counted)
        return least === null ? null : toDollars(least)
      }
      return {
        by: counted.by,
        committedInPeriod:
          counted.committed === 'not_counted' ? null : toDollars(counted.committed),
        dailyLeft: left(today),
        oneTimeLeft: left(once),
      }
    },
    suppliers: m.suppliers,
    business: m.business,
    get mandate() {
      return held.mandate
    },
    get mandateHash() {
      return held.hash
    },
    signsOnly: async () => signsOnly(await current()),
    left: async () => toDollars(await leftNow()),
    limits: async () => mandateLimitsOf((await current()).mandate.message),
    async askToRaise(raise) {
      // Read afresh, since Avow takes an ask only from the limit the agent holds now.
      const now = await current(true)
      const ask = raiseAsk(now.mandate.message, raise.limit, micros(raise.to, 'limit'))
      return askForChange(asking, ask)
    },
    askToNameSupplier: (supplier) => askForChange(asking, supplierAsk(supplier)),
    askToOpen: (cap) => askForChange(asking, openModeAsk(micros(cap, 'cap'))),
    async askToChange(change) {
      const sellers =
        change.suppliers?.add === 'test_sellers'
          ? await sandboxTestSellers({ screenUrl: m.screenUrl, fetch: m.send })
          : null
      const named = namedChange(change, sellers)
      // A price to ask above is taken only where Avow's pages show one, so it stops here elsewhere.
      if (named.approvalAbovePrice !== undefined) {
        const unavailable = askPriceUnavailable(await readSetupChoices(deployment, send))
        if (unavailable) throw new MandateChangeRefused(unavailable)
      }
      // A change that widens a limit past the setup ceilings Avow publishes stops here.
      const ceilings = await readSetupCeilings(deployment, send)
      // Read afresh, since Avow takes an ask only from the mandate the agent holds now.
      const now = await current(true)
      const ask = mandateChangeAsk(now.mandate.message, named, {
        now: BigInt(Math.floor(Date.now() / 1000)),
        ceilings,
      })
      const asked = await askForChange(asking, ask)
      // The want that found it needs this change names the request, and never holds it up.
      const wantId = await wantOfChange(m.store, named)
      if (wantId) void linkWant(wantId, { requestId: asked.request.id })
      return asked
    },
    dailyLeft: async () => {
      const left = await dailyLeftNow()
      return left === null ? null : toDollars(left)
    },
    oneTimeLeft: async () => {
      const left = await oneTimeLeftNow()
      return left === null ? null : toDollars(left)
    },
    limitsProblem: async () => {
      await current()
      return problem
    },

    async commitments() {
      const { hash, earlier } = await current()
      // A booking its person's passkey funded names no agent's key on the lock. It names the mandate
      // it was agreed under, and each mandate is one agent's alone, so it has to be one this agent
      // holds or held. The folder's own record can be of an agent that was here before it.
      const own = new Set([hash, ...earlier].map((x) => x.toLowerCase()))
      const isOwn = (b: LockedBacking) =>
        isAddressEqual(b.fundingKey, m.agentKey.accessKeyAddress) ||
        (isAddressEqual(b.fundingKey, PASSKEY_FUNDING_KEY) && own.has(b.mandateHash.toLowerCase()))
      const stored = onLock(await loadCommitments(m.store), here).commitments
      const read = await Promise.all(
        stored.map(async (c) => {
          const backing = await readBacking(client, lock, c.reference.commitmentId, 'buyer').catch(
            () => undefined,
          )
          return {
            c,
            backing,
            mine: backing ? isOwn(backing) : null,
            cancellation: backing ? cancellationStanding(backing, systemClock()) : null,
          }
        }),
      )
      const late = await lateCancellations(
        asking,
        read.flatMap(({ c, backing, mine, cancellation }) =>
          mine && backing?.state === 'accepted' && cancellation?.kind !== 'free'
            ? [c.reference.commitmentId]
            : [],
        ),
      )
      return read.map(
        ({ c, backing, mine, cancellation }): SandboxCommitmentRecord => ({
          reference: c.reference,
          link: verifyUrl(c.reference, m.screenUrl),
          amount: toDollars(backing ? backing.amount : c.amount),
          supplier: c.supplier,
          madeAt: c.madeAt,
          state: backing === undefined ? 'unread' : (backing?.state ?? 'none'),
          mine,
          // The passkey's own reserve names no agent, so there's none to point at.
          fundedBy:
            backing && !isAddressEqual(backing.fundingKey, PASSKEY_FUNDING_KEY)
              ? backing.fundingKey
              : null,
          reported: backing === undefined ? null : (backing?.hasReport ?? false),
          held: backing === undefined ? null : toDollars(backing?.held ?? 0n),
          acceptBy: backing ? backing.acceptBy : null,
          bought: c.subject
            ? boughtItem(c.subject, backing ? backing.termsHash : c.reference.termsHash)
            : null,
          price: c.price === undefined ? null : toDollars(c.price),
          chosen: c.chosen ?? null,
          lateCancellation: lateCancellationSeen(
            late.get(c.reference.commitmentId.toLowerCase()),
            c.cancelledAt,
          ),
          receipt: receiptUrl(
            {
              reference: c.reference,
              subject: c.subject ?? null,
              fundedIn: c.fundedIn ?? null,
            },
            m.screenUrl,
          ),
          current: c.mandateHash.toLowerCase() === hash.toLowerCase(),
          releaseDate: backing ? backing.releaseDate : null,
          cancellation,
        }),
      )
    },

    async unreadableRecords() {
      const { commitments, unreadable } = await storedCommitments(m.store)
      return unreadable.length + onLock(commitments, here).elsewhere
    },

    async check(b: SandboxBooking): Promise<SandboxPreflight> {
      const reserve = micros(b.reserve, 'reserve')
      const terms = sandboxTerms({ deployment, resource: b.resource, reserve, now: systemClock() })
      const h = await current()
      const { refused, amounts, needsPerson, resumesAt } = await limits(
        h,
        gpuAsk(h, b.supplier, terms),
      )
      return refused
        ? { passes: false, ...refused, amounts, resumesAt }
        : { passes: true, amounts, needsAdministrator: needsPerson }
    },

    async checkOrder(o): Promise<ServicePreflight> {
      const now = o.builtAt ?? systemClock()
      const early = (code: ReasonCode, layer: RefusalLayer): ServicePreflight => ({
        passes: false,
        code,
        layer,
        price: null,
        amounts: null,
        terms: null,
      })
      // The order's own times are set when it's sent, so the check gives it ones that pass and
      // reads only whether the offer can be priced in this quantity.
      const unpriced = serviceOrderProblem(
        {
          orderId: '0'.repeat(32),
          commitmentId: zeroHash,
          offer: o.offer,
          quantity: o.quantity,
          builtAt: now,
          expiry: now + 1n,
        },
        now,
      )
      if (unpriced) return early(unpriced, 'sdk')
      const terms = serviceOfferTerms(o.offer, o.quantity, now, {
        arbiter: deployment.arbiter,
        day90SupplierShareBps: deployment.day90SupplierShareBps,
      })
      const { supplier } = o.offer
      const held = await current()
      // The same check under the mandate as the change would leave it. The lock's open reserves
      // and the key's daily limit are read as they are, since no change to a mandate moves them.
      const changed = o.assume
        ? applyMandateChange(held.mandate.message, o.assume)
        : held.mandate.message
      const message = o.assumeSigned
        ? withSignedLimits(changed, o.assumeSigned, deployment.token)
        : changed
      // The proof's signature no longer covers a changed message, which only the check reads.
      const h =
        message === held.mandate.message
          ? held
          : { ...held, mandate: { ...held.mandate, message } as MandateProof }
      const { refused, amounts, price, needsPerson, resumesAt } = await limits(h, {
        supplier,
        category: SERVICE_CATEGORY,
        terms,
        unreachable: false,
        forPerson: o.forPerson === true,
        assumesDaily: o.assumeSigned?.dailyLimit !== undefined,
      })
      // Avow refuses an order a business sends itself, or one for a seller it doesn't know.
      const outright: ReasonCode | null =
        supplier === m.business.businessId
          ? 'order.supplier_mismatch'
          : (await sandboxSupplierProfile(deployment.apiUrl, supplier, send))
            ? null
            : 'supplier.unknown'
      // The price is the one the mandate check read, so the answer and the check agree.
      if (outright) {
        return {
          passes: false,
          code: outright,
          layer: 'avow',
          price,
          amounts,
          terms,
          resumesAt: null,
        }
      }
      return refused
        ? { passes: false, ...refused, price, amounts, terms, resumesAt }
        : {
            passes: true,
            price,
            amounts,
            terms,
            authorized: mandateLimitsOf(h.mandate.message),
            ...(needsPerson ? { needsAdministrator: true as const } : {}),
          }
    },

    async checkBid(base): Promise<BidPreflight> {
      const h = await current()
      if (problem) return { passes: false, code: unread(), layer: 'avow' }
      const { supplier } = bidParties(base.posted, base.bid.bid.message)
      const profile = await sandboxSupplierProfile(deployment.apiUrl, supplier, send)
      if (!profile) return { passes: false, code: 'supplier.unknown', layer: 'avow' }
      const [openReserves, { committed: committedInPeriod }] = await Promise.all([
        openAcross(h),
        countedBeforeAvow(h),
      ])
      const checked = bidMandateCheck(base, {
        side: 'buyer',
        buyer: {
          mandate: h.mandate.message,
          payee: profile.payee,
          token,
          openReserves,
          committedInPeriod,
          // A bid books nothing, and Avow reads the same item when it awards and approves.
          sameItem: 'not_read',
          revoked: false,
          now: systemClock(),
          profile: TESTNET_DEMO_PROFILE,
        },
      })
      if (checked.result === 'approved') return { passes: true }
      // Only the open reserves come from the lock, which Avow's check reads too.
      const layer = checked.reason === 'mandate.over_open_reserves_cap' ? 'avow' : 'sdk'
      return { passes: false, code: checked.reason, layer }
    },

    searchOffers: async (input) =>
      searchOffers({
        ...asking,
        search: offerSearchOf(input),
        heldMandate: async (fresh) => (await current(fresh)).hash,
        now: systemClock,
      }),

    book(b: SandboxBooking): Promise<SandboxCommitment> {
      const reserve = micros(b.reserve, 'reserve')
      const terms = sandboxTerms({ deployment, resource: b.resource, reserve, now: systemClock() })
      // The window opens as soon as it can, so its time and place are nobody's choice.
      return bookOn(b.supplier, terms, reserve, b, { startsAt: null, place: null })
    },

    bookTerms(b): Promise<SandboxCommitment> {
      const { windowStart, resource } = b.terms.subject
      // A region the person didn't name is the supplier's pick, which another quote can change.
      const place = b.request ? (b.request.region ?? null) : resource.region
      const chosen = { startsAt: windowStart, place }
      return bookOn(b.supplier, b.terms, b.terms.backing.amount, b, chosen, b.request)
    },

    async bookable(): Promise<SandboxSupplier[]> {
      return bookableSuppliers({ suppliers: m.suppliers, mandate: (await current()).mandate })
    },

    async confirmBooking(requestId: string): Promise<SandboxCommitment> {
      const { request } = await readOwnRequest(asking, requestId)
      const h = await current(true)
      sameItem.decided()
      if (!bookingRequestCovers(request, h.hash, systemClock())) {
        throw new BookingNotCovered(
          request.kind !== 'booking'
            ? `Request ${requestId} doesn't ask about a booking, so nothing was booked.`
            : request.status.state === 'active'
              ? `Avow already approved the reserve request ${requestId} asked for, so nothing new was sent. Read this agent's commitments to hear where that booking stands.`
              : `Request ${requestId} is ${request.status.state} and doesn't cover funding the booking under the mandate your agent holds now, so this call booked nothing.`,
          request.status.state,
        )
      }
      const prepared = await waitingBooking(m.store, domain, requestId)
      // Only the booking kept for the request can be funded, and only when it's exactly the one the
      // administrator read.
      const t = request.terms
      if (
        !prepared ||
        prepared.terms.template !== GPU_RESERVATION ||
        prepared.agreement.message.commitmentId.toLowerCase() !== t.commitmentId.toLowerCase() ||
        prepared.agreement.message.termsHash.toLowerCase() !== t.termsHash.toLowerCase() ||
        prepared.supplier.businessId !== t.supplier
      ) {
        throw new BookingNotCovered(
          `This folder holds no booking for request ${requestId}, so nothing was booked.`,
          request.status.state,
        )
      }
      const terms = prepared.terms as GpuReservationTerms
      try {
        // The person approved this one booking, so it's a purchase of its own, on every machine.
        const intent = { newPurchase: purchaseIdOf(t.commitmentId) }
        const chosen = { startsAt: terms.subject.windowStart, place: null }
        return await bookOn(t.supplier, terms, terms.backing.amount, intent, chosen, undefined, {
          prepared,
          humanApproval: request.humanApproval,
        })
      } finally {
        // The approval is good once, so the booking is let go once Avow was asked about it.
        if (askedAvow.has(t.commitmentId.toLowerCase())) {
          await dropWaitingBooking(m.store, domain, requestId).catch(() => {})
        }
      }
    },

    async quoteGpu(request: GpuBookingRequest, options = {}): Promise<CheckedGpuQuotes> {
      const h = await current()
      const named = options.supplier
      const found = await findGpuQuotes({
        request,
        suppliers: bookableSuppliers({ suppliers: m.suppliers, mandate: h.mandate }).filter(
          (s) => named === undefined || s.id === named,
        ),
        deployment,
        send,
        now: systemClock(),
      })
      const checked = await Promise.all(
        found.fits.map(async (q): Promise<CheckedGpuQuote> => {
          const { refused, amounts, needsPerson, resumesAt } = await limits(
            h,
            gpuAsk(h, q.supplier, q.terms),
          )
          return {
            ...q,
            preflight: refused
              ? { passes: false, ...refused, amounts, resumesAt }
              : { passes: true, amounts, needsAdministrator: needsPerson },
          }
        }),
      )
      // Only what the mandate allows reaches the card, so the person never picks a refusal.
      const quotes = rankBookingQuotes(
        request,
        checked.filter((q) => q.preflight.passes),
      )
      const { fits: _fits, ...rest } = found
      return {
        ...rest,
        quotes,
        fitting: found.fits.length,
        refusedBy: quotes.length === 0 ? mostCommonRefusal(checked) : null,
      }
    },
  }

  /** Where a commitment's backing sits in the business's lock, which anyone can check. */
  function referenceOf(c: { commitmentId: Hex; termsHash: Hex }): CommitmentReference {
    return {
      kind: 'commitment',
      chainId: deployment.chainId,
      lock,
      commitmentId: c.commitmentId,
      side: 'buyer',
      termsHash: c.termsHash,
    }
  }

  /**
   * Asks the administrator about one prepared booking, keeps it in the folder under the request's
   * id, and returns what to throw, so the caller learns nothing was funded.
   */
  async function awaitAdministrator(prepared: PreparedBooking): Promise<AwaitingAdministrator> {
    const asked = await askForChange(asking, bookingAsk(prepared))
    await keepWaitingBooking(
      m.store,
      domain,
      { requestId: asked.request.id, prepared },
      systemClock(),
    )
    return new AwaitingAdministrator(sameItem.explained(asked))
  }

  async function bookOn(
    supplierId: string,
    terms: GpuReservationTerms,
    reserve: bigint,
    intent: BuyingIntent,
    /** The start time and the place that were asked for, where they were. */
    chosen: Pick<PurchaseAsk, 'startsAt' | 'place'>,
    request?: GpuBookingRequest,
    approved?: { prepared: PreparedBooking; humanApproval: Signed<HumanApproval> },
  ): Promise<SandboxCommitment> {
    {
      // A retry hears where its booking stands before anything else is checked or signed.
      const ask = { ...gpuGoods(supplierId, terms), ...chosen }
      await intents.before(ask, intent)
      // One mandate for the whole booking, so a refusal reports the limits it ran under.
      const h = await current()
      const { mandate, hash: mandateHash } = h
      const before = await limitsNow(
        h,
        { ...gpuAsk(h, supplierId, terms), approvedByPerson: approved !== undefined },
        approved?.prepared.agreement.message.commitmentId,
      )
      const leftBefore = before.amounts.left
      const price = termsPrice(terms)
      // Terms that break what the person asked for are refused before anything is signed.
      const mismatch = request ? bookingRequestMismatch(request, terms) : null
      if (mismatch) {
        throw await refusal(
          h,
          { code: mismatch, layer: 'sdk', needed: reserve, price, leftBefore },
          {},
        )
      }
      // The lock caps each mandate hash on its own, so the agent checks the total itself before
      // it signs anything, whatever cap Avow's approval carries.
      if (before.refused)
        throw await refusal(h, { ...before.refused, needed: reserve, price, leftBefore }, {})
      const supplier = m.suppliers.find((s) => s.id === supplierId) as SandboxSupplier
      const connection = await connectSupplier(supplier, send)
      const avow = httpAvowApi({
        baseUrl: deployment.apiUrl,
        key: agentRequestKey(m.agentKey),
        domain,
        retryFor: 120n,
        fetch: send,
      })
      // Avow's own refusal, kept so the refusal says which layer made it.
      let avowRefused: ReasonCode | null = null
      const watched = {
        ...avow,
        approveReserve: async (request) => {
          const answer = await avow.approveReserve(request)
          // Only an answer means Avow decided, so a request that never arrived leaves the booking
          // waiting for another try.
          askedAvow.add(request.request.commitmentId.toLowerCase())
          if (!answer.ok) avowRefused = answer.reason
          return answer
        },
      } satisfies AvowApi
      const agent = createAgent({
        client,
        key: m.agentKey,
        mandate,
        keyMandate: m.mandate.message,
        token,
        profile: TESTNET_DEMO_PROFILE,
        avow: watched,
        sameItem: (request) => sameItem.read(request),
        committedInPeriod: async (_period, excluding) =>
          (await countedBeforeAvow(h, excluding)).committed,
        send: async (calls) => {
          const receipt = await sendSponsored({
            client,
            account: m.agentKey,
            calls,
            sponsor: (transaction) => avow.sponsor(transaction),
          })
          return { transactionHash: receipt.transactionHash, blockNumber: receipt.blockNumber }
        },
      })
      /** Registers the booking as one purchase, then has Avow approve its reserve and funds it. */
      const commit = async (p: PreparedBooking, person?: Signed<HumanApproval>) => {
        const { commitmentId, termsHash, expiry } = p.agreement.message
        const { acceptBy } = terms.remedies
        const subject = discloseSection(terms, p.salt, 'subject')
        // A booking has no order to keep, so its receipt is what shows another run it's under way.
        await whileSending(m.store, async () => {
          await intents.begin({ ask, commitmentId, expiresAt: expiry, order: null }, intent)
          await intents.agreed(commitmentId, { termsHash, subject, acceptBy })
        })
        const result = await agent.commitPrepared(p, person).catch(async (error: unknown) => {
          // One that failed holds nothing on the lock. Any other may, so the folder keeps it.
          const failed = error instanceof BookingError && error.outcome === 'failed'
          if (failed) await intents.over(commitmentId)
          throw error
        })
        if (result.ok) await intents.funded(commitmentId, result.commitment.reservedIn)
        else {
          const replay = result.reason === 'message.replayed'
          const never = replay && (await intents.neverLands(commitmentId, acceptBy))
          if (replay && !never) throw new PurchaseUnsettled(commitmentId)
          await intents.over(commitmentId)
          if (never) return { ok: false as const, reason: 'chain.reserve_missing' as const }
        }
        return result
      }
      let booked: BookResult
      try {
        if (approved) {
          booked = await commit(approved.prepared, approved.humanApproval)
        } else {
          const ready = await agent.prepare({
            supplier: connection,
            terms,
            category: COMPUTE_CATEGORY,
          })
          if (ready.ok && ready.needsPerson) throw await awaitAdministrator(ready.prepared)
          booked = ready.ok ? await commit(ready.prepared) : ready
          // Avow can be the first to say a person decides, for the same item bought a moment ago.
          const theirs = !booked.ok && booked.reason === 'approval.human_required'
          if (ready.ok && theirs && asksAPerson(mandate.message)) {
            // Its purchase just ended with nothing reserved, so they're asked about one of its own.
            const again = await agent.prepare({
              supplier: connection,
              terms,
              category: COMPUTE_CATEGORY,
            })
            if (again.ok) throw await awaitAdministrator(again.prepared)
            booked = again
          }
        }
      } catch (error) {
        if (error instanceof AwaitingAdministrator) throw error
        if (error instanceof SupplierDeclined) {
          throw await refusal(
            h,
            { code: 'supplier.declined', layer: 'supplier', needed: reserve, price, leftBefore },
            { cause: error },
          )
        }
        if (error instanceof BookingError && error.outcome === 'failed') {
          throw await refusal(
            h,
            {
              ...fundingRefusal(error, oneTimeLimitOf(mandate.message, deployment.token) !== null),
              needed: reserve,
              price,
              leftBefore,
            },
            { cause: error },
          )
        }
        if (error instanceof BookingError) {
          const reference = referenceOf(error.commitment)
          throw new UnsettledCommitment(error.message, {
            reference,
            link: verifyUrl(reference, m.screenUrl),
            amount: reserve,
            releaseDate: terms.backing.releaseDate,
            landed: 'unknown',
            cause: error,
          })
        }
        throw error
      }
      if (!booked.ok) {
        const layer: RefusalLayer = avowRefused === booked.reason ? 'avow' : 'sdk'
        throw await refusal(
          h,
          { code: booked.reason, layer, needed: reserve, price, leftBefore },
          { decisionId: booked.decisionId ?? null },
        )
      }
      const commitment = booked.commitment
      const reference = referenceOf(commitment)
      await addCommitment(m.store, {
        reference,
        amount: reserve,
        supplier: supplier.id,
        mandateHash,
        madeAt: systemClock(),
        price,
        ...keptSubject(commitment.terms, commitment.salt),
        ...(commitment.reservedIn ? { fundedIn: commitment.reservedIn } : {}),
      }).catch((error: unknown) => {
        throw new UnsettledCommitment(
          `The reserve is funded, and saving the commitment in the agent's folder failed: ${describe(error)}`,
          {
            reference,
            link: verifyUrl(reference, m.screenUrl),
            amount: reserve,
            releaseDate: terms.backing.releaseDate,
            landed: 'yes',
            cause: error,
          },
        )
      })
      const open = await openAcross(h).catch(() => null)
      const left =
        open === null
          ? leftBefore > reserve
            ? leftBefore - reserve
            : 0n
          : open >= capOf(h)
            ? 0n
            : capOf(h) - open
      report({ type: 'committed', run, source, reference, amount: reserve })
      let acceptance: Promise<boolean> | null = null
      return {
        reference,
        link: verifyUrl(reference, m.screenUrl),
        receipt: receiptUrl(
          {
            reference,
            subject: discloseSection(commitment.terms, commitment.salt, 'subject'),
            fundedIn: commitment.reservedIn,
          },
          m.screenUrl,
        ),
        stop: stopLink(m.agentKey.accessKeyAddress),
        seller:
          supplier.url === deployment.supplierUrl
            ? DEMO_SUPPLIER_NAME
            : `sandbox business ${supplier.id}, which no check has verified`,
        amount: toDollars(reserve),
        left: toDollars(left),
        authorized: mandateLimitsOf(h.mandate.message),
        commitment,
        verify: () =>
          verifyCommitment({
            client,
            deployment,
            domain,
            commitment,
            reference,
            mandate: mandate.message,
            mandateHash,
            // The key carries the first mandate of the chain.
            witness: h.earlier.at(-1) ?? h.hash,
            account,
            agentKey: m.agentKey.accessKeyAddress,
            keyAuthorizedIn: m.keyAuthorizedIn,
          }),
        accepted() {
          acceptance ??= waitForAcceptance(client, lock, commitment).then(async (accepted) => {
            // The hour a retry counts in runs from here, and the answer stands without the note.
            if (accepted) await intents.accepted(commitment.commitmentId).catch(() => {})
            if (accepted) report({ type: 'accepted', run, source, reference })
            return accepted
          })
          return acceptance
        },
      }
    }
  }
}

/** Whether the account's keychain refused somewhere in an error's causes, over the key's limit. */
function keychainRefused(error: unknown): boolean {
  let e: unknown = error
  for (let i = 0; i < 6 && e instanceof Error; i++) {
    if (/SpendingLimitExceeded/.test(e.message)) return true
    e = e.cause
  }
  return false
}

/**
 * Who refused a reserve Avow had approved. The account's keychain refuses a key past its daily
 * limit, or past what's left of a one-time limit when `oneTime` says the key has one, when the
 * transaction is prepared, and Avow's relay refuses with its own reason, or with
 * none when it can't be reached or hands back other bytes, which is the relay being unavailable. A
 * transaction that landed and reverted, or that reverted while the node prepared it, is the lock's
 * refusal. Anything else, such as one that expired in no block or that the node never took, is
 * unknown.
 */
export function fundingRefusal(
  error: unknown,
  oneTime = false,
): { code: ReasonCode; layer: RefusalLayer } {
  if (keychainRefused(error)) {
    return {
      code: oneTime ? 'keychain.over_one_time_limit' : 'keychain.over_daily_limit',
      layer: 'keychain',
    }
  }
  const reason = relayReason(error)
  if (reason) return { code: reason, layer: 'relay' }
  const stopped = sendErrorIn(error)
  if (stopped?.stage === 'relay') return { code: 'service.unavailable', layer: 'relay' }
  if (stopped?.stage === 'altered') return { code: 'sponsorship.altered', layer: 'relay' }
  if (landedReverted(error) || (stopped?.stage === 'prepare' && /revert/i.test(stopped.message))) {
    return { code: 'chain.reserve_missing', layer: 'lock' }
  }
  return { code: 'chain.reserve_missing', layer: 'unknown' }
}

/** Every check the buyer's side can make of a commitment it funded, in order. */
async function verifyCommitment(m: {
  client: SandboxClient
  deployment: SandboxDeployment
  domain: AvowDomain
  commitment: Commitment
  reference: CommitmentReference
  mandate: Mandate
  mandateHash: Hex
  /** The mandate hash the key carries, the first of the agent's chain of mandates. */
  witness: Hex
  account: Address
  agentKey: Address
  keyAuthorizedIn: Hex
}): Promise<SandboxCheck[]> {
  const { client, deployment, domain, commitment } = m
  const a = commitment.approval.message
  const check = (name: string, reason: ReasonCode | null): SandboxCheck => ({
    name,
    passed: reason === null,
    reason,
  })
  const approvalReason =
    checkEnvelope(commitment.approval, {
      type: 'Approval',
      chainId: domain.chainId,
      lock: domain.verifyingContract,
    }) ??
    (a.commitmentId.toLowerCase() === commitment.commitmentId.toLowerCase()
      ? null
      : 'approval.commitment_mismatch') ??
    approvalPartiesProblem(a, commitment.supplier) ??
    approvalTokenProblem(a, deployment.token) ??
    approvalTermsProblem(a, {
      lock: lockTerms(commitment.terms, 6),
      termsHash: commitment.termsHash,
    }) ??
    approvalMandateProblem(a, {
      mandateHash: m.mandateHash,
      caps: approvalCaps(m.mandate, 6),
      fundingKeys: [m.agentKey],
    })
  const checks = [
    check(
      "Avow's approval names this commitment, the supplier, the token, your terms and your mandate",
      approvalReason,
    ),
  ]
  // A lock from any factory the SDK trusts counts, so a business set up under an earlier one
  // still checks its own bookings.
  const reader = trustedFactory(deployment.chainId, deployment.factory)
    ? trustedChainReader(client, deployment.chainId)
    : null
  if (!reader) {
    return [...checks, check('The SDK trusts a factory on this chain', 'chain.lock_unknown')]
  }
  // A node a block behind the one the reserve landed in doesn't show it yet, so each read waits.
  const settled = async <T extends { ok: boolean }>(read: () => Promise<T>): Promise<T> => {
    let result = await read()
    for (let i = 1; i < 4 && !result.ok; i++) {
      await pause(1500)
      result = await read()
    }
    return result
  }
  const unavailable = { ok: false as const, reason: 'service.unavailable' as ReasonCode }
  const onLock = await settled(() =>
    verifyCommitmentReference(m.reference, reader).catch(() => unavailable),
  )
  checks.push(
    check(
      "A lock Avow's factory made holds the commitment under your terms hash",
      onLock.ok ? null : onLock.reason,
    ),
  )
  const enforced = await settled(() =>
    verifyCommitmentTerms(
      {
        reference: m.reference,
        terms: commitment.terms,
        salt: commitment.salt,
        acceptedTokens: [moderatoUsdToken(deployment.token)],
      },
      reader,
    ).catch(() => unavailable),
  )
  checks.push(
    check('The lock enforces exactly what your terms map to', enforced.ok ? null : enforced.reason),
  )
  const held = await readBacking(client, domain.verifyingContract, commitment.commitmentId, 'buyer')
    .then((b) => b ?? null)
    .catch(() => undefined)
  checks.push(
    check(
      'The lock holds the reserve under the approval you checked',
      held === undefined
        ? 'service.unavailable'
        : held && held.approvalHash.toLowerCase() === approvalDigest(a, domain).toLowerCase()
          ? null
          : 'chain.approval_mismatch',
    ),
  )
  const key = await readAgentKey(client, m.account, m.agentKey, m.keyAuthorizedIn).catch(
    () => undefined,
  )
  checks.push(
    check(
      "Your agent's key is on the account, bound to your mandate",
      key === undefined
        ? 'service.unavailable'
        : key?.active && key.witness?.toLowerCase() === m.witness.toLowerCase()
          ? null
          : 'chain.agent_key_inactive',
    ),
  )
  return checks
}

/**
 * Follows the lock until the supplier accepts the reserve, or until the acceptance deadline has
 * passed on the chain's clock with a minute to spare. A read that fails is read again.
 */
async function waitForAcceptance(
  client: SandboxClient,
  lock: Address,
  commitment: Commitment,
): Promise<boolean> {
  const acceptBy = commitment.approval.message.acceptBy
  for (;;) {
    const held = await readBacking(client, lock, commitment.commitmentId, 'buyer').catch(
      () => undefined,
    )
    if (held && held.state !== 'reserved') return held.state === 'accepted'
    const now = await client
      .getBlock({ blockTag: 'latest' })
      .then((block) => block.timestamp)
      .catch(() => null)
    if (now !== null && now > acceptBy + 60n) return false
    await pause(3000)
  }
}

/**
 * Asks the sandbox faucet for more test dollars for the agent's business, signed with the agent's
 * own key. Avow takes a top-up only from the root key or an agent the business approved and
 * hasn't revoked, so the agent needs its approval first. The dollars go to the business's account, never
 * its lock, so they change nothing the agent may commit. A business gets one top-up a day.
 */
export async function agentTopUp(
  options: Pick<SandboxAgentOptions, 'fetch' | 'store' | 'screenUrl' | 'deployment'> = {},
): Promise<TopUp> {
  const { send, deployment, agentKey, domain } = await agentContext(options)
  return sandboxTopUp({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(agentKey),
    domain,
    fetch: send,
  })
}

/**
 * Where one of the agent's own requests stands, by its id, signed with the agent's own key. It
 * reads and changes nothing, so it needs only the agent's folder.
 */
export async function agentRequest(
  id: string,
  options: Pick<SandboxAgentOptions, 'fetch' | 'store' | 'screenUrl' | 'deployment'> = {},
): Promise<AskedChange> {
  const { send, deployment, agentKey, domain } = await agentContext(options)
  return readOwnRequest({ apiUrl: deployment.apiUrl, agentKey, domain, send }, id)
}
