import {
  type ApprovalRequest,
  type AuctionAward,
  asksAPerson,
  bookingRequestMismatch,
  type CommitmentReference,
  canonicalJson,
  type DeclineReason,
  discloseSection,
  enforceableTerms,
  type FirmQuoteAskStanding,
  firmQuoteInboxJson,
  firmQuoteOptInStandingJson,
  type HumanApproval,
  handsToPerson,
  isJobOfferVersion,
  isSetupBookingMandate,
  isSetupBudgetMandate,
  type JobOfferVersion,
  type OfferListing,
  type OfferVersion,
  type OfferWithdrawal,
  type OrderDeclineRequest,
  offerIdOf,
  offerListingRequestOf,
  offerQuote,
  offerVersionId,
  offerVersionProblem,
  parseAuctionRead,
  parseOfferListing,
  parseOfferListings,
  parseOfferVersion,
  parseOfferWithdrawal,
  parseServiceInbox,
  parseServiceOrder,
  parseServiceOrderRequest,
  parseThreadInbox,
  parseThreadOrder,
  proposalTerms,
  proposedVersion,
  publishedOffer,
  quotedText,
  type RailState,
  type ReasonCode,
  SANDBOX_PATHS,
  type SaleContent,
  SERVICE_ACCEPT_WITHIN,
  SERVICE_ORDER_ACCEPT_MARGIN,
  SERVICE_ORDER_CLOCK_SKEW,
  type SellerCategory,
  type SellerMandateTerms,
  type ServiceOfferVersion,
  type ServiceOrder,
  type ServiceOrderRequest,
  type ServiceQuote,
  type Signed,
  saleContentOf,
  saleFacts,
  serviceOfferTerms,
  serviceOrderProblem,
  serviceQuoteProblem,
  supplierDeclineReason,
  type ThreadOrder,
  type ThreadOrderRequest,
  termsPrice,
  threadProblem,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, isAddressEqual, toHex } from 'viem'
import {
  AvowApiError,
  agentRequestKey,
  newReadCursor,
  type ReadCursor,
  refusedOutright,
  routeAbsent,
  signingRequestKey,
} from '../http.js'
import { quoteService } from '../service/quote.js'
import { keepAcceptAt, keptAcceptAt, keptAcceptAts } from './accept-at.js'
import { type SandboxAgent, sandboxAgent } from './agent.js'
import type { KeptAuction } from './auction-kept.js'
import type { SandboxAuctions } from './auctions.js'
import { awardedClearing } from './awarded-sale.js'
import { type AskSeeing, bookingAsks, type Reserved, type Unreserved } from './booking-asks.js'
import { keptSubject } from './bought.js'
import { wantChosenWords } from './choice-words.js'
import { choiceOf, keepChoice } from './choices.js'
import { pause } from './connect.js'
import { drops, WithdrawalUnconfirmed } from './dropped.js'
import { sandboxFirmQuoteAsker } from './firm-quote-buying.js'
import { firmQuotedVersion, keepFirmQuote } from './firm-quote-kept.js'
import {
  type FirmQuoteOptInDeps,
  type FirmQuoteOptInStep,
  sendFirmQuoteOptIn,
  syncFirmQuoteOptIn,
} from './firm-quote-opt-in.js'
import { sellFirmQuote as answerFirmQuote, type FirmQuoteSellStep } from './firm-quote-selling.js'
import { type HeldBooking, heldBooking } from './held-bookings.js'
import {
  type HeldMoney,
  HeldUnread,
  isOver,
  moneyAtEnd,
  moneyReader,
  settledMoney,
} from './held-money.js'
import { type HeldAsk, type HeldBuy, heldPrices, type Seeing } from './held-price.js'
import {
  AlreadyBought,
  type BuyingIntent,
  type EarlierPurchase,
  intentDesk,
  orderLiveAt,
  PurchaseUnsettled,
  saidOf,
  unitsOf,
} from './intents.js'
import { heldWantClaim } from './kept-want.js'
import { fundedReceipt, holdsReserve, landedReserve, ReserveUnreported } from './landed-reserve.js'
import { listsNothing } from './listings-unavailable.js'
import {
  awaitAccepted,
  type InboxRead,
  listenFor,
  type MailboxOptions,
  mailboxContext,
  reportFunded,
  systemClock,
} from './mailbox-context.js'
import { type MandateLimits, mandateLimitsOf } from './mandate-limits.js'
import { AgentOnlySells, onlySells } from './only-sells.js'
import type { OrderClaim, TakenAs } from './order-claim.js'
import {
  acceptableOffers,
  publishedAfter,
  type Replaced,
  readPublished,
  readReplaced,
  unreadableServices,
  withdrawnAfter,
} from './published-offers.js'
import { orderAgainBefore, PURCHASE_WINDOW, type Purchase, purchases } from './purchases.js'
import {
  type AskedChange,
  askForChange,
  awaitRequest,
  hasSettled,
  isUsable,
  type RequestContext,
  readOwnRequest,
  sellerMandateAsk,
} from './requests.js'
import { saleAsks } from './sale-asks.js'
import { dropSellAsk, keepSellAsk, loadSellAsk } from './seller-ask.js'
import type { BargainPolicy } from './seller-bargain.js'
import {
  holdOffer,
  holdToNamedMandate,
  mandateToHold,
  namedMandateOf,
  SellerMandateRefusal,
  type SellerStanding,
} from './seller-mandate.js'
import { sellerStandingOf } from './seller-mandate-read.js'
import { type HeldSale, holdInTurn, holdToMandate } from './seller-sales.js'
import {
  type SellerTermsAnswers,
  type SellerTermsProblem,
  sellerTermsFor,
  sellingOf,
} from './seller-terms.js'
import { type Quoted, readQuoted, takePlace } from './service-quoted.js'
import { reportOnOrder, type ServiceReport, type ServiceReportRequest } from './service-report.js'
import { readSetupCeilings } from './setup-request.js'
import {
  addCommitment,
  inTurn,
  loadAgentItem,
  loadCommitments,
  readJson,
  whileReserving,
  whileSending,
  write,
} from './store.js'
import { sandboxTestSellers } from './test-sellers.js'
import {
  type ProposedTerms,
  type ThreadBuyOutcome,
  type ThreadBuyStep,
  ThreadCopyRefusal,
  threadBuying,
  threadMoney,
} from './thread-buying.js'
import { type CounterChange, threadMoves } from './thread-moves.js'
import { type ThreadSellStep, threadSelling } from './thread-selling.js'
import {
  type Heard,
  pauseUnlessTold,
  restUntilNews,
  type WatchedInbox,
  watchedInbox,
} from './told.js'
import { chooseForWant, type Want, type WantChoice, type WantDeps, wantRequest } from './want.js'
import {
  BargainEnded,
  bargainForWant,
  heldForPerson,
  type WantBargainDeps,
  type WantBargainOutcome,
} from './want-bargain.js'
import { bargainSecret } from './want-opening.js'
import { loadWantPreference } from './want-pick.js'
import {
  commitmentOfThread,
  keepWantChange,
  type ReportWant,
  type WantTrace,
  wantReport,
  wantReporter,
} from './want-report.js'
import { sameWant } from './want-setup.js'
import {
  inviteeOf,
  isPosted,
  type KeptWantTender,
  loadWantTenderRecord,
  noticePostedFor,
  type PostingWantTender,
  planWantTender,
  runWantTender,
  STUCK_TENDER_WORDS,
  saveWantTender,
  type WantTenderEnd,
  wantTenderDraft,
} from './want-tender.js'

/**
 * Services through the sandbox mailbox, from an agent's side. A supplier's agent publishes offers
 * it keeps in its own folder, reads its inbox, quotes an order for an offer it published, and
 * accepts once the buyer has funded. A buyer's agent orders units of an offer it was given, checks
 * the quote that comes back against its own order, and funds it under its mandate. Avow keeps
 * every order, so an agent that stops part way picks up where it was, and each step it repeats is
 * answered the same, so it never makes a second commitment.
 */

/** What a sandbox with no route for service orders is told, whichever call found out. */
export const SERVICE_ORDERS_UNSERVED = "This Avow sandbox doesn't carry service orders yet."

/** Takes whatever Avow answered, for a read whose answer only its version matters of. */
const anyAnswer = () => ({ ok: true as const, value: null })

/**
 * A request to the mailbox, with the answer of a sandbox that has no route for service orders said
 * plainly. Any other failure passes through as it came, a missing order included.
 */
const carried = <T>(sent: Promise<T>): Promise<T> =>
  sent.catch((error: unknown) => {
    throw routeAbsent(error) ? new Error(SERVICE_ORDERS_UNSERVED) : error
  })

const random = (bytes: number): Hex => toHex(crypto.getRandomValues(new Uint8Array(bytes)))

/** The longest a service order can wait to be funded, which leaves the supplier time to accept. */
export const SERVICE_ORDER_SECONDS = SERVICE_ACCEPT_WITHIN - SERVICE_ORDER_ACCEPT_MARGIN
/** How long a supplier's quote stays valid, in seconds. */
const QUOTE_VALIDITY = 120n

/**
 * The longest a seller's agreement to an order stands where it holds the price with a firm quote,
 * so a person has the time that quote gives to approve or fund exactly what both sides signed. It's
 * a minute under the ten a buyer's agent takes, for two clocks that differ.
 */
const HELD_QUOTE_VALIDITY = 540n

/**
 * When the seller's agreement to an order quoted at `now` ends: in two minutes, or as late as its
 * firm quote for exactly this order still holds the price, which it signed already. Past those two
 * minutes it never outlasts the order or `HELD_QUOTE_VALIDITY`.
 */
export function agreementEnd(now: bigint, orderEnds: bigint, priceHeldUntil: bigint | null) {
  const short = now + QUOTE_VALIDITY
  if (priceHeldUntil === null) return short
  const ends = [priceHeldUntil, orderEnds, now + HELD_QUOTE_VALIDITY]
  const held = ends.reduce((a, b) => (a < b ? a : b))
  return held > short ? held : short
}

/** How many times a reserve a person's passkey funded is looked for on the lock once Avow read it. */
const LANDED_READS = 5
/** The seconds a seller's counter-offer has to have left before the agent asks for its price to be held. */
const HOLD_LEAVES = 45n
/** How long a bargain waits for the seller to hold its price, since its counter-offer is running out. */
const BARGAIN_HOLD_WAIT_MS = 15_000

/** What this folder keeps of an order or a thread its person drops, and how it lets it go. */
interface KeptToDrop {
  commitmentId: Hex
  acceptBy: bigint
  letGo: () => Promise<void>
}

/** The order or thread that stands for an id, and what this folder keeps of it, if anything. */
interface Standing {
  orderId: string
  kept: KeptToDrop | null
}

/** How long a drop waits for a try at the reserve that began before it, in milliseconds. */
const TRY_ENDS_MS = 20_000

/** How long past a drop a reserve could land where the folder no longer keeps its terms, in seconds. */
const DROP_WAITS = 900n

/** The most threads a seller reads for one order, to free the place of the one its buyer withdrew. */
const THREADS_READ_MAX = 5

/** Where buying a service got to, in order. */
export type ServiceBuyStep =
  | { step: 'ordered'; order: ServiceOrder }
  | { step: 'quoted'; order: ServiceOrder }
  /** The lock took the reserve, with the order as it then stands, whether or not Avow has heard. */
  | { step: 'reserved'; fundedIn: Hex | null; order: ServiceOrder }
  | { step: 'accepted'; acceptedIn: Hex | null }
  /**
   * The order `replaces` lapsed with no answer from the supplier, so the agent withdrew it and sent
   * the same units of the same offer version again, as a new order built now, for the purchase its
   * first order `purchase` names.
   */
  /** The mandate hands the quoted booking to a person, who is asked, and `buy` waits on them. */
  | { step: 'asked'; asked: AskedChange }
  | { step: 'ordered_again'; order: ServiceOrder; replaces: string; purchase: string }

/** How buying ended before what its commitment holds was read. */
type BuyEnding =
  | Extract<ServiceBuyOutcome, { ok: true }>
  | (WithoutMoney<Extract<ServiceBuyOutcome, { ok: false }>> & { money?: HeldMoney })

type WithoutMoney<T> = T extends unknown ? Omit<T, 'money'> : never

/** How buying a service ended. */
export type ServiceBuyOutcome =
  | { ok: true; order: ServiceOrder }
  | {
      ok: false
      reason: ReasonCode | 'order.expired' | 'acceptance.missed'
      order: ServiceOrder
      /** What its commitment holds, read from the lock as it ended. */
      money: HeldMoney
      /** The request the administrator declined or left to lapse, when the mandate handed them it. */
      asked?: AskedChange
      /** When the agent can ask the administrator again, where Avow refused an ask as too soon. */
      askAgainAt?: bigint
    }
  | UnansweredLapse

/**
 * How a want ended: booked through `buy`, bargained for through `negotiate`, or what `findForWant`
 * found when nothing was sent.
 */
export type WantOutcome =
  | {
      kind: 'booked'
      choice: Extract<WantChoice, { kind: 'book' }>
      outcome: ServiceBuyOutcome
      /** The request a person approved while the seller held its price, when they decided it. */
      approved?: AskedChange
    }
  | {
      kind: 'bargained'
      choice: Extract<WantChoice, { kind: 'bargain' }>
      outcome: WantBargainOutcome
    }
  /** The administrator declined the booking or let it lapse. */
  | {
      kind: 'unapproved'
      choice: Extract<WantChoice, { kind: 'book' }>
      asked: AskedChange
      /** What its commitment holds, read from the lock as it ended. */
      money: HeldMoney
    }
  | Exclude<WantChoice, { kind: 'book' | 'bargain' }>

/**
 * A tender among the sellers that fit, which the person asked for, run to its end. Only a want
 * asked with `tender` ends this way, so a want that asks for none keeps `WantOutcome` alone.
 */
export interface WantTendered {
  kind: 'tendered'
  tender: KeptWantTender
  end: WantTenderEnd
}

/**
 * Avow couldn't be reached to say which limits hold or to approve a reserve, and the lock shows none
 * so far. That decides nothing about the order, which stays in the folder to carry on. With
 * `approved`, Avow had approved the reserve before, so nobody knows yet whether it lands.
 */
export class ReserveUndecided extends Error {
  readonly reason = 'service.unavailable' as const

  constructor(approved = false) {
    super(
      approved
        ? "Avow approved this reserve before and couldn't be reached now, so it isn't known yet whether the money is held. The order is kept. Ask again in a few minutes to hear."
        : "Avow couldn't be reached while the reserve was being set up. The lock shows nothing reserved so far, and the order is kept.",
    )
    this.name = 'ReserveUndecided'
  }
}

/** How a want ran, as `want` on `sandboxServices` takes it. */
export interface WantOptions extends Omit<BuyingIntent, 'words' | 'asked'> {
  /** The setup that already holds what was asked, which the want's report names in its place. */
  setup?: string
  /** Sends at most one order for the want a folder keeps, given the way it goes out. */
  claim?: (as: TakenAs) => OrderClaim
  /**
   * Runs a sealed tender among the test sellers whose tender offers answer the want, as
   * `tenderForWant` posts it, and orders under the award, instead of booking the first fit. With
   * fewer than two sellers of one tender item passing the mandate check, the want books or
   * bargains as it would without it. The want never runs a tender unless
   * asked.
   */
  tender?: boolean
  /** The tender, once it's posted or carried on, before bidding closes. */
  onTender?: (started: WantTenderStarted) => void
  onChoice?: (choice: Extract<WantChoice, { kind: 'book' | 'bargain' }>) => void
  /** Each thread move of a bargain as it stands on the agent's turn. */
  onMove?: (order: ThreadOrder) => void
  onThreadStep?: (step: ThreadBuyStep) => void
  onStep?: (step: ServiceBuyStep) => void
  pollEvery?: number
  signal?: AbortSignal
}

/**
 * The tender a want posted, or the one this folder already posted for the same want, which
 * `carried` says and which nothing posts again.
 */
export interface WantTenderStarted {
  tender: KeptWantTender
  carried: boolean
}

/**
 * How buying ended when the order lapsed with no answer from the supplier, and `buy` didn't send
 * it again itself, as for an order it resumed. The purchase, named by its first order, can be
 * sent again with `againFor` until `orderAgainBefore`.
 */
export interface UnansweredLapse {
  ok: false
  reason: 'order.expired'
  lapse: 'unanswered'
  /** What its commitment holds, read from the lock as it ended. */
  money: HeldMoney
  order: ServiceOrder
  againFor: string
  orderAgainBefore: bigint
}

/** Whether buying ended with a lapse whose purchase can still be sent again. */
export const canOrderAgain = (outcome: ServiceBuyOutcome): outcome is UnansweredLapse =>
  !outcome.ok &&
  outcome.reason === 'order.expired' &&
  (outcome as { lapse?: unknown }).lapse === 'unanswered'

/**
 * Where selling a service got to, in order. Each step says where the agent stood as a seller when
 * it took it, so whoever runs it can say whether a seller's mandate was in force.
 */
export type ServiceSellStep =
  | { step: 'quoted'; standing: SellerStanding }
  | { step: 'accepted'; acceptedIn: Hex | null; standing: SellerStanding }
  /**
   * The agent declined the order with a reason its buyer may hear: for a version it replaced or
   * never published, past the offer's capacity for the day, or refused by its own seller's mandate
   * or by Avow, which reaches the buyer only as `supplier.not_authorized`. `refusal` is the agent's
   * own reason when it differs from the one the buyer hears, for the agent and nobody else.
   */
  | {
      step: 'declined'
      decline: OrderDeclineRequest
      refusal: ReasonCode | null
      standing: SellerStanding | null
    }
  /**
   * The seller's mandate hands this sale to a person and no approval covers it yet, so the agent
   * asked its business's administrator to approve this one sale, or found the ask already open for
   * this buyer and item, and left the order open. The buyer hears nothing new while it waits.
   * `asked` is the request, or null where another agent of the business holds the ask, and `link`
   * opens the request for the agent's person, or is null where Avow named none. `first` is true
   * the first time the order is found waiting, so the person is told once.
   */
  | {
      step: 'awaiting_approval'
      asked: AskedChange | null
      link: string | null
      first: boolean
      standing: SellerStanding
    }

/** Where an order under an award got to, with what its report names. */
export interface AwardOrderSeen {
  orderId: string
  /** How seeing the order through ended this time, or null when this folder already saw it end. */
  outcome: ThreadBuyOutcome | null
  /** The thread as Avow holds it now. */
  order: ThreadOrder
  /** The limits of the mandate the agent ordered under, as the mandate states them. */
  authorized: MandateLimits
  /** The agent's enrolled key, which the link to stop new commitments names. */
  agentKey: Address
}

/** A thread order read from Avow, with what its replay found, or null when it replays. */
export interface ReadThread {
  order: ThreadOrder
  /** Why the thread isn't one its moves could have made, or null when it is. */
  problem: ReasonCode | null
}

/** What Avow said to an agent's ask for a seller's mandate. */
export type SellAskOutcome =
  | { ok: true; asked: AskedChange }
  | { ok: false; reason: 'approval_request.kind_unavailable'; notice: string }

/**
 * What an agent is told when Avow refuses to take its ask for a seller's mandate. The notice an
 * ask answers with adds where the agent stands as a seller, as it read that before it asked.
 */
export const SELLER_MANDATE_ASKS_UNTAKEN =
  "This Avow deployment doesn't take seller's mandate requests, so nothing was asked."

/**
 * What asking a person to approve one sale came to. `askedNow` says whether this ask sent the
 * request, rather than finding one already waiting for the same sale.
 */
export type SaleAskOutcome =
  | { ok: true; asked: AskedChange; askedNow: boolean }
  | { ok: false; reason: ReasonCode; notice: string }

/** What an agent is told when the deployment holds no seller's mandates, so no sale waits on a person. */
export const SALE_ASKS_UNTAKEN =
  "This Avow deployment holds no seller's mandates, so no sale waits on a person and nothing was asked."

/** What an agent is told when another agent of its business holds the ask for this buyer and item. */
export const SALE_ASK_ELSEWHERE =
  'Another agent of your business already asked to approve a sale of this item to this buyer, so nothing more was asked. The order stays open while that ask waits.'

/** What an agent is told when no approval will come for a sale, with its own reason. */
export const saleAskEnded = (refusal: ReasonCode) =>
  `No approval will come for this sale (${refusal}), so nothing more was asked for this order.`

/** What Avow said to a listing. */
export type ListOutcome =
  | { ok: true; listing: OfferListing; standing: SellerStanding }
  | { ok: false; reason: 'offer.listing_unavailable'; notice: string }

/**
 * What `askToSell` throws when the ask the folder kept still waits on the administrator and other
 * terms were asked for, so one ask is open at a time. It carries the ask that waits.
 */
export class SellAskWaiting extends Error {
  readonly asked: AskedChange
  /** The terms the waiting ask carries, which are what the administrator would sign. */
  readonly terms: SellerMandateTerms
  constructor(asked: AskedChange, terms: SellerMandateTerms) {
    super(
      `An ask for a seller's mandate already waits on your business's administrator, request ${asked.request.id}, so nothing more was asked. To ask for other limits, the administrator declines the one that waits, or it lapses.`,
    )
    this.name = 'SellAskWaiting'
    this.asked = asked
    this.terms = terms
  }
}

/** What an agent is told when the sandbox it talks to lists no offers. */
export const OFFER_LISTINGS_UNTAKEN =
  "This Avow sandbox doesn't list offers yet, so nothing was listed. Hand the offer to the buyer's agent yourself, as before."

/** An offer as its supplier writes it, before its business is named for it. */
export type ServiceOfferDraft = Omit<ServiceOfferVersion, 'supplier'>

/** A job offer as its supplier writes it, before its business is named for it. */
export type JobOfferDraft = Omit<JobOfferVersion, 'supplier'>

/** Either kind of offer as its supplier writes it. A job's names `job/1` as its template. */
export type OfferDraft = ServiceOfferDraft | JobOfferDraft

/** The fields of a call that say which purchase it is, for the call it hands on to. */
const intentOf = (p: BuyingIntent): BuyingIntent => ({
  ...(p.another === undefined ? {} : { another: p.another }),
  ...(p.purchase === undefined ? {} : { purchase: p.purchase }),
  ...(p.newPurchase === undefined ? {} : { newPurchase: p.newPurchase }),
  ...(p.words === undefined ? {} : { words: p.words }),
  ...(p.asked === undefined ? {} : { asked: p.asked }),
})

/** What publishing a draft answers: the version, its id and where the agent stands as a seller. */
export interface Published<V extends OfferVersion> {
  version: V
  id: Hex
  standing: SellerStanding | null
}

export interface SandboxServices {
  readonly businessId: string
  /** Whether the folder holds a signing key, so the agent can quote and accept as a supplier. */
  readonly sells: boolean
  /**
   * The address of the signing key the agent sells with, which a seller's mandate names, or null
   * for an agent that only buys. The key itself stays in the folder.
   */
  readonly signingKey: Address | null
  /**
   * Publishes an offer under this business, a service's or a job's, and answers with the version,
   * its id and where the agent stands as a seller. A version of the same item it had published is
   * replaced, since an item has one current version, and a service and a job that share a name are
   * two items. The folder keeps a replaced version for as long as a quote made before the
   * replacement can still be accepted, `REPLACED_KEPT_FOR`, so an order quoted on it is still
   * accepted once funded, and no new order is quoted on it. Publishing keeps the offer in this
   * folder and tells nobody, so hand the version to whoever should order. An agent that sells
   * under a seller's mandate lists only an offer the mandate allows, and throws a
   * `SellerMandateRefusal` for any other. Where Avow holds seller's mandates and none for the
   * agent's key, the offer is still kept here, and the standing says the agent can't sell it until
   * an administrator signs one.
   */
  publish(draft: JobOfferDraft): Promise<Published<JobOfferVersion>>
  // A service's comes last, so a type read from `publish` alone keeps reading a service's answer.
  publish(draft: ServiceOfferDraft): Promise<Published<ServiceOfferVersion>>
  /**
   * Asks the business's administrator for a seller's mandate with exactly these terms, signed with
   * the agent's own enrolled key. It only asks: the administrator decides with their passkey on
   * the page the link opens, and nothing here can approve it. The reason is a first mandate, or
   * other limits than the ones in force. A deployment that holds no seller's mandates takes no
   * such request, and then it answers with a plain notice and nothing was asked.
   *
   * The folder keeps the terms and the request Avow took them as, so a restart finds the ask.
   * One ask is open at a time: while the ask the folder kept still waits on the administrator,
   * asking for other terms throws a `SellAskWaiting`, and asking for the same answers with the
   * request already waiting. An ask Avow refuses, as after ten in a day or within a day of a
   * decline, throws Avow's refusal, and those terms are forgotten while the ask the folder held
   * before stays, so an ask that ended is still known and nothing asks again by itself. `orders` are
   * the orders that wait on the business as it asks, kept with the ask so each is known later.
   */
  askToSell(terms: SellerMandateTerms, orders?: readonly string[]): Promise<SellAskOutcome>
  /**
   * The ask for a seller's mandate this folder kept, with the request as Avow holds it now, or
   * null when the folder kept none, or one whose terms name another signing key than the agent
   * sells with now. `asked` is null for terms kept whose ask never got an answer,
   * which `askToSell` sends once more, and Avow answers with the same request if it took the first.
   */
  keptSellAsk(): Promise<{
    terms: SellerMandateTerms
    asked: AskedChange | null
    /** The orders that waited on the business when the ask was made. */
    orders: readonly string[]
  } | null>
  /**
   * The orders that waited when the ask the folder kept was made, given once: the folder forgets
   * them as it answers, so whoever reports what became of each says it one time.
   */
  takeWaitedOrders(): Promise<readonly string[]>
  /**
   * The terms guided setup asks a seller's mandate for, built from a person's answers and the one
   * offer this folder publishes, as `sellerTermsFor` builds them, or why they build none. A job
   * may be sold from no offer, and a folder that publishes more than one offer writes its terms
   * whole. It asks nothing and keeps nothing.
   */
  termsToSell(
    answers: SellerTermsAnswers,
    category: SellerCategory,
  ): Promise<{ ok: true; terms: SellerMandateTerms } | ({ ok: false } & SellerTermsProblem)>
  /**
   * Reads the agent's request for a seller's mandate every few seconds until it settles or the
   * mandate is in force, or until the signal stops it, and answers with where it stands then.
   */
  awaitSellRequest(
    id: string,
    o?: { every?: number; signal?: AbortSignal; onRead?: (asked: AskedChange) => void },
  ): Promise<AskedChange>
  /**
   * Asks the business's administrator to approve one sale its seller's mandate hands to a person,
   * for a new order in the inbox, signed with the agent's own enrolled key. The ask names exactly
   * what the spec's `sale` request names: the signing key, the buyer, the whole offer version this
   * folder publishes and the units. The sale is held to every limit of the newest mandate first, so
   * nobody is asked about a sale that could never be made, and an order the mandate doesn't hand to
   * a person throws. It only asks, and only the administrator's passkey approves. One ask is open
   * for each buyer and item, so an order that finds one open waits on it, and an order that waited
   * on an ask that was declined or lapsed isn't asked about again. `sell` and `listen` ask the
   * same way by themselves, and quote the order once the request is approved.
   */
  askToApproveSale(order: ServiceOrder): Promise<SaleAskOutcome>
  /**
   * Reads where the agent stands as a seller, from Avow: the seller's mandate in force for its
   * signing key, checked as one chain the business account signed, or one of two standings with
   * none. Where the deployment holds no seller's mandates the agent sells as it did before, with
   * its signing key as its only limit. Where Avow holds them and none for the key, the agent sells
   * nothing until an administrator signs one. The standing's notice says which, in plain words.
   */
  sellerStanding(): Promise<SellerStanding>
  /** The offers of either kind this business has published and not withdrawn, oldest first. */
  published(): Promise<OfferVersion[]>
  /**
   * Withdraws a version by its id, a published one or one the folder still keeps as replaced, and
   * says whether there was one. Withdrawing an item's current version withdraws the versions it
   * replaced too, so the agent accepts no funded order on any of them. It changes only this
   * folder, so a version listed with Avow stays listed until `withdrawFromAvow` takes it away.
   */
  withdraw(id: Hex): Promise<boolean>
  /**
   * Lists a version this business published from this folder with Avow, signed with the agent's
   * signing key, for Avow's directory of offers. It becomes its item's current
   * listing there, in place of any version of the item listed before. The agent holds the version
   * to its newest seller's mandate first and throws a `SellerMandateRefusal` for one the mandate
   * doesn't allow, or for any version where Avow holds seller's mandates and none for the key,
   * before anything is sent. Avow checks it against the newest mandate again and refuses it with
   * the reason. A version replaced or withdrawn with Avow is refused as `offer.superseded` or
   * `offer.withdrawn`. A sandbox that holds no seller's mandates lists nothing, and the answer says
   * so plainly.
   */
  listWithAvow(id: Hex): Promise<ListOutcome>
  /**
   * Withdraws an item's current listing from Avow's directory, by its version's id, and answers
   * with when Avow withdrew it. The version stays published in this folder.
   */
  withdrawFromAvow(id: Hex): Promise<OfferWithdrawal>
  /**
   * Every current listing Avow holds for this business, oldest first, or none where the sandbox
   * lists no offers.
   */
  listedWithAvow(): Promise<OfferListing[]>
  /**
   * Sends an order for units of an offer, with nothing reserved. The order is kept in the store
   * before it's sent, so `buy` can pick it up after a restart. When the business already bought the
   * same thing within the hour, or an earlier order for it is on its way, nothing is sent and it
   * throws an `AlreadyBought` that says where that purchase stands.
   */
  order(
    o: {
      offer: ServiceOfferVersion
      quantity: number
      expiresIn?: bigint
      /**
       * When the order's terms are built, in unix seconds, now when left out. A card the person
       * confirmed passes the moment it built its terms at, so the order carries exactly those, and
       * the order is never sent again.
       */
      builtAt?: bigint
      /**
       * The first order of a purchase to send again, whose last order lapsed with no answer from
       * the supplier. Without it, an order of the same units of the same offer version carries on
       * the purchase the folder keeps for them, while its hour lasts. Either way the hour runs from
       * the purchase's first order, and an order built at a given moment carries on none.
       */
      againFor?: string
      /**
       * The commitment id and salt a person already approved the terms hash of, as a setup that
       * approved one booking fixed them, with `builtAt` given too. The supplier quotes under that
       * salt, so the terms hash is the one approved. Left out, the order picks a new commitment id and
       * the supplier its salt.
       */
      fixed?: FixedBooking
      /**
       * Why the agent chose this seller, in words the SDK wrote from its choice. The folder keeps
       * them before the order is sent, and the commitment holds them once it's funded.
       */
      chosen?: string
      /** Sends at most one order for the want it's for, as `buy` takes it. */
      claim?: OrderClaim
    } & BuyingIntent,
  ): Promise<ServiceOrder>
  /** The orders this agent sent and hasn't seen through, oldest first, for `buy` to resume. */
  unfinished(): Promise<ServiceOrderRequest[]>
  /** Reads one order, as either side. */
  read(orderId: string): Promise<ServiceOrder>
  /**
   * The purchase an order this agent sent belongs to, while its hour lasts: its first order,
   * whether it was built at a given moment, as from a card, and until when it can be sent again,
   * or null for none. Null when the folder keeps no purchase for the order.
   */
  purchaseOf(
    orderId: string,
  ): Promise<{ first: string; fixed: boolean; orderAgainBefore: bigint | null } | null>
  /**
   * Throws `AlreadyBought` when the business already bought this want within the hour, or an order
   * for it is on its way, by the person's words and the quantity. `want` runs it first by itself, and
   * code that calls `findForWant` and then buys runs it before it searches. It sends nothing.
   */
  checkWant(want: Want, intent?: Omit<BuyingIntent, 'words' | 'asked'>): Promise<void>
  /**
   * The intent id of a purchase this folder's agent made or is making, by the id of its commitment
   * or its order, or null for none.
   */
  purchaseId(made: string): Promise<string | null>
  /**
   * Where a purchase of the business stands, by its intent id, with a null `standing` for one that
   * ended with nothing bought. Null when neither this folder nor Avow knows the id.
   */
  purchaseAt(purchaseId: string): Promise<{ standing: EarlierPurchase | null } | null>
  /**
   * Orders units of an offer and sees it through: waits for the quote, checks it against the
   * order, funds the commitment, tells the mailbox, and waits for the supplier to accept. An order
   * nobody quotes lapses unfunded. With `resume`, it picks up an unfinished order from where it
   * stands instead of sending one, and never funds a commitment the lock already holds.
   *
   * An order it sent that lapses with no answer from the supplier is withdrawn and sent again,
   * the same units of the same offer version built now, until an hour after the purchase's first
   * order, with at least a minute left, and each is reported as an `ordered_again` step. An order
   * built at a given moment is never sent again. An order it resumed isn't sent again here, and
   * ends with `againFor` and `orderAgainBefore` while its purchase can still be sent again.
   *
   * When every limit passes and the mandate hands the booking to a person, it asks the business's
   * administrator about exactly the quoted booking, reports the request as an `asked` step and
   * waits while the seller's quote stands. It funds that one booking once they approve it, and
   * ends with nothing reserved when they decline it or it lapses. Stopped while it waits, it
   * leaves the order to resume.
   *
   * The same thing bought twice within an hour is one purchase: it throws `AlreadyBought` as `order`
   * does. A reserve Avow approved that may still land throws `PurchaseUnsettled`, and the order is
   * kept to resume.
   */
  buy(
    o: (
      | ({
          offer: ServiceOfferVersion
          quantity: number
          builtAt?: bigint
          againFor?: string
          fixed?: FixedBooking
          /** Why the agent chose this seller, as `order` takes it. */
          chosen?: string
          /**
           * Sends at most one order for the want a folder keeps, checked and changed under the
           * folder's sending line with the order itself.
           */
          claim?: OrderClaim
        } & BuyingIntent)
      | { resume: string }
    ) & {
      /**
       * The administrator's approval of exactly the booking a fixed order makes, which the mandate
       * hands to a person. It lifts no limit, and Avow's reserve check takes it once.
       */
      humanApproval?: Signed<HumanApproval>
      expiresIn?: bigint
      onStep?: (step: ServiceBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    },
  ): Promise<ServiceBuyOutcome>
  /**
   * Books units of an offer the mandate hands to a person, at a price the seller holds while they
   * decide. It asks the seller for a firm quote at the listed price, for up to
   * `FIRM_QUOTE_HOLD_LASTS`, then the administrator about exactly that booking, reports the request
   * as an `asked` step and waits. Once they approve, it orders the booking and sees it through as
   * `buy` does. It answers `no_hold`, having asked nobody, when the seller holds no price, and the
   * caller then buys the usual way. A held price reserves nothing and holds no stock.
   */
  buyAtHeldPrice(o: HeldAsk & BuyingIntent & Seeing): Promise<HeldBuy>
  /**
   * Orders units of an offer at a held price where the mandate hands exactly that order to a person,
   * as `buyAtHeldPrice` does. It answers `no_hold`, having asked neither the seller nor anyone else,
   * when the agent may book it by itself, the mandate refuses it or the check can't be made, and the
   * caller then orders the usual way. The same thing already bought or on its way throws `AlreadyBought` first.
   */
  orderAtHeldPrice(
    o: { offer: ServiceOfferVersion; quantity: number } & BuyingIntent & Seeing,
  ): Promise<HeldBuy>
  /** Carries on a booking at a held price by its request's id, such as after a restart. */
  carryHeldPrice(requestId: string, o?: Seeing): Promise<HeldBuy>
  /** The booking a request asks about at a held price, or null when the folder keeps none. */
  heldPriceBooking(requestId: string): Promise<HeldBooking | null>
  /**
   * Withdraws an order this agent's business sent, before it's funded, which any active agent of
   * the business can do, and answers with the order as it now stands. Nothing is reserved, and a
   * quote that came back can no longer be funded. It stops `buy` waiting on the order. When Avow
   * doesn't confirm it, it throws a `WithdrawalUnconfirmed` that says what's held, and this agent
   * funds nothing new for the order from then on, in any run on the folder.
   */
  withdrawOrder(orderId: string): Promise<ServiceOrder & { money: HeldMoney }>
  /**
   * What the commitment an order books holds of the business's money, by its own lock: nothing, a
   * reserve, one that may still land, or that it couldn't be read. Whatever says that money is held
   * or that none is asks this, and never Avow's word of the order or the request alone.
   */
  heldFor(
    booking: Pick<ServiceOrderRequest, 'commitmentId' | 'offer' | 'quantity' | 'builtAt'>,
  ): Promise<HeldMoney>
  /** The same for the booking a request asked a person to approve, whatever the request says of it. */
  heldForRequest(request: Extract<ApprovalRequest, { kind: 'booking' }>): Promise<HeldMoney>
  /**
   * Reads a thread order, as either side, and replays its moves with the spec's `threadProblem`
   * before anything trusts them.
   */
  readThread(orderId: string): Promise<ReadThread>
  /**
   * Answers the open proposal in a thread order with a counter-offer on the agent's turn, as
   * either side. It changes only the terms given, and only those the offer opens to bargaining,
   * within its lead time band and never above its listed price. The move is checked against the
   * thread and against this side's own mandate before it's signed, and refused with the reason
   * as a `ThreadMoveRefusal` when either refuses it. Avow's mailbox opens a term only where the
   * offer opens it and the seller's newest mandate lets its agent move it, and refuses a
   * counter-offer on any other term with `terms.not_negotiable`.
   */
  counterOffer(orderId: string, change: CounterChange): Promise<ThreadOrder>
  /**
   * Accepts the open proposal in a thread order on the agent's turn, as either side, after the
   * same checks as a counter-offer. An agreed thread is no commitment until the supplier's
   * acceptance is on the buyer's lock.
   */
  acceptProposal(orderId: string): Promise<ThreadOrder>
  /**
   * Ends a thread order with a decline. The supplier gives a reason its buyer may hear, and the
   * buyer's decline withdraws its order. No step is taken once the lock holds the reserve.
   */
  declineThread(
    orderId: string,
    decline: { reason: DeclineReason; retryAt?: bigint; available?: number } | null,
  ): Promise<ThreadOrder>
  /**
   * Opens a thread order on an offer with this agent's first proposal, the quantity and a unit
   * price and lead time that default to the offer's own, and sees it through. The proposal moves
   * only terms the offer opens, keeps a moved lead time in its band and asks no more than the
   * listed price, and it's checked against the thread's rules and the agent's mandate before it's
   * signed, or refused with a `ThreadMoveRefusal` and nothing sent. It then waits while the
   * supplier moves, and answers with `turn: 'buyer'` when the supplier counters, so the agent
   * counters, accepts or withdraws and calls this again with `resume`. Once the thread is agreed
   * it funds the commitment as `buy` funds a quote: it builds the agreed terms itself, checks the
   * supplier's agreement against them, commits under the agent's mandate, tells the mailbox and
   * waits for the supplier to accept on the lock. An agreed thread is no commitment until then.
   * With `resume`, it carries on a thread this agent opened, and never funds a second commitment.
   */
  negotiate(
    o: (
      | ({ offer: ServiceOfferVersion; quantity: number; terms?: ProposedTerms } & BuyingIntent)
      | { resume: string }
    ) & {
      onStep?: (step: ThreadBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    },
  ): Promise<ThreadBuyOutcome>
  /**
   * Orders under an award `sandboxAuctions` read and replayed, and sees the order through as
   * `negotiate` does. It opens the one thread order the award lets through, at the award's terms
   * and naming it by `awardHash`, after holding it to the award, the thread's rules and the agent's
   * mandate, or carries on the one this folder already opened under the award, so from one folder
   * an award is ordered and funded once. A refusal before anything is signed is an
   * `AwardOrderRefusal`. Once the supplier agrees it funds the order under the agent's mandate,
   * which Avow approves only while the award stands, and waits for the supplier to accept on the
   * lock. The commitment exists only once that acceptance is there. `outcome` is null when this
   * folder already saw the order end, and `order` is then the thread as Avow holds it.
   */
  orderUnderAward(o: {
    award: AuctionAward
    awardHash: Hex
    offer: ServiceOfferVersion
    /** Why this seller has the order, as `order` takes it. */
    chosen?: string
    onStep?: (step: ThreadBuyStep) => void
    pollEvery?: number
    signal?: AbortSignal
  }): Promise<AwardOrderSeen>
  /**
   * Opens a thread order with this agent's first proposal, after the same checks as `negotiate`,
   * and answers with the thread as Avow holds it, without waiting on the supplier.
   */
  openThread(
    o: {
      offer: ServiceOfferVersion
      quantity: number
      terms?: ProposedTerms
    } & BuyingIntent,
  ): Promise<ThreadOrder>
  /** The thread orders this agent opened and hasn't seen end, oldest first, as the folder keeps them. */
  threads(): Promise<ThreadOrderRequest[]>
  /**
   * Withdraws a thread order this business opened, before it's funded, with the buyer's decline,
   * which any active agent of the business can make. It answers with the thread as Avow then holds
   * it, or null when the id names no thread order this business opened, so the caller can withdraw
   * it as a service order.
   */
  withdrawThread(orderId: string): Promise<(ThreadOrder & { money: HeldMoney }) | null>
  /** The orders waiting on this business as supplier: new ones to quote, funded ones to accept. */
  inbox(): Promise<ServiceOrder[]>
  /**
   * The thread orders waiting on this business as supplier: open ones on its turn, and funded
   * ones to accept on the buyer's lock.
   */
  threadInbox(): Promise<ThreadOrder[]>
  /**
   * Takes the next step on one thread order from the thread inbox. On the agent's turn it answers
   * the buyer's open proposal by itself: it accepts at or above the accept-at price, counters
   * halfway between the buyer's price and its own last ask, never under the accept-at price and at
   * that price on the last counter the thread allows, and when it may counter no more it declines
   * anything under the accept-at price. The accept-at price is `policy.acceptAt`, the one `setAcceptAt` keeps, or one only the
   * seller can work out between the floor and the listing, so no move shows the floor. The floor is
   * the lowest price its seller's mandate in force holds the item to, and only the terms that
   * mandate names as negotiable move.
   * Each move is checked against the thread and the mandate before it's signed. A refusal by the
   * mandate, the day's capacity or an offer the folder no longer publishes declines the thread with
   * a reason its buyer may hear, and any other refusal is thrown with nothing sent. A funded thread is accepted on the
   * buyer's lock as `sell` accepts a funded order, after the mandate passes it again. Where Avow
   * holds seller's mandates and none for the agent's key, it throws a `SellerMandateRefusal`
   * before it signs or sends anything.
   */
  sellThread(
    order: ThreadOrder,
    onStep?: (step: ThreadSellStep) => void,
    policy?: BargainPolicy,
  ): Promise<void>
  /**
   * Keeps the lowest unit price, in micros, the agent accepts when a buyer bargains over the item
   * named, or forgets it when `price` is null. `sellThread`, `listenThreads` and `sellFirmQuote` use
   * it wherever their policy gives no `acceptAt`, while it's above the lowest price in the seller's
   * mandate and never over the listed one. Otherwise the agent picks its own. It stays in the store, and no buyer, listing or
   * request to the administrator carries it.
   */
  setAcceptAt(item: string, price: bigint | null): Promise<void>
  /** Every price `setAcceptAt` keeps, each with its item, for the seller's own person alone. */
  keptAcceptAts(): Promise<{ item: string; acceptAt: bigint }[]>
  /**
   * Reads the thread inbox every few seconds and takes each thread's next step with `sellThread`,
   * until the signal stops it. Nothing wakes this when it isn't running.
   */
  listenThreads(o?: {
    policy?: BargainPolicy
    onStep?: (order: ThreadOrder, step: ThreadSellStep) => void
    onError?: (order: ThreadOrder, error: unknown) => void
    onRead?: (read: InboxRead) => void
    /**
     * Where an answer to a firm quote ask is reported, which the listener reads only when
     * `policy.firmQuotes` opts in.
     */
    onFirmQuote?: (ask: FirmQuoteAskStanding, step: FirmQuoteSellStep) => void
    onFirmQuoteError?: (ask: FirmQuoteAskStanding, error: unknown) => void
    /**
     * Where the opt-in sent before listening is reported: the one that follows `policy.firmQuotes`,
     * null when nothing needed sending, or the error that stopped it.
     */
    onFirmQuoteOptIn?: (sent: { step: FirmQuoteOptInStep | null } | { error: unknown }) => void
    every?: number
    signal?: AbortSignal
  }): Promise<void>
  /**
   * The firm quote asks waiting on this business from buying agents whose person has no business
   * yet. A sandbox that carries none holds nothing here.
   */
  firmQuoteInbox(): Promise<FirmQuoteAskStanding[]>
  /**
   * Rests for `ms` between two passes over the inboxes, and ends the rest early when the order
   * inbox, the thread inbox or the firm quote inbox changes, each of them once this agent has read
   * it. Each new version of an inbox ends one rest, so an inbox nobody reads again never ends the
   * next. Avow holds a read of each until it changes. Where a deployment holds no reads, it rests the
   * whole `ms`, so a loop that calls it reads as often as one that paused. It rejects with the
   * signal's reason once it aborts.
   */
  untilNews(ms: number, signal?: AbortSignal): Promise<void>
  /**
   * Answers one firm quote ask, only when `policy.firmQuotes` opts in, with one quote signed at the
   * price the bargaining rule picks, or a decline its buyer may hear, after the offer and every
   * check of the seller's mandate pass. The quote holds no capacity and records no sale. Where Avow
   * holds seller's mandates and none for the agent's key, it throws a `SellerMandateRefusal`
   * before it signs or sends anything.
   */
  sellFirmQuote(ask: FirmQuoteAskStanding, policy?: BargainPolicy): Promise<FirmQuoteSellStep>
  /**
   * Signs, with the agent's signing key, the business's word on whether it answers firm quote asks,
   * and sends it to Avow, which routes asks to the business only while the newest one it keeps says
   * it answers. False withdraws an opt-in. A deployment that carries no firm quote asks answers
   * `unavailable`. `listenThreads` sends one by itself to follow `policy.firmQuotes`.
   */
  answerFirmQuotes(answers: boolean): Promise<FirmQuoteOptInStep>
  /**
   * Declines an order to this business before the buyer funds it, with a reason code and only the
   * fields that reason allows, and answers with the order as it now stands. A reason the seller's
   * mandate check gives reaches the buyer only once the spec's `BUYER_HEARS` lists it, so give
   * `supplier.not_authorized` when the mandate refuses. A replaced offer's decline names the
   * version this folder publishes now, whole.
   */
  decline(orderId: string, decline: OrderDeclineRequest): Promise<ServiceOrder>
  /**
   * The orders this agent quoted as supplier and still keeps, newest last: each one quoted in the
   * last day, and each accepted one not yet due. It reads the folder only, and sends nothing.
   */
  quotes(): Promise<readonly Quoted[]>
  /**
   * Takes the next step on one order from the inbox: quotes a new one, or accepts a funded one.
   * A new order it won't quote it declines, so the buyer hears why. An order for a version this
   * folder replaced is declined as `offer.superseded` with the current version, one for an item it
   * doesn't publish as `offer.withdrawn`, and one past the offer's capacity for the day as
   * `capacity.exhausted` with when a place frees. A quote holds its place while the order can
   * still be accepted, and an accepted order holds it for the day. Under a seller's mandate it
   * checks the sale against the newest mandate before it quotes and again before it accepts. A
   * sale the mandate or Avow refuses at the quote is declined as `supplier.not_authorized`, and
   * the step carries the agent's own reason. It accepts only an order whose quote it signed, on a
   * version it publishes or replaced since the quote and never one it withdrew, and
   * throws a `SellerMandateRefusal` for an acceptance the mandate no longer allows. Where Avow
   * holds seller's mandates and none for the agent's key, it throws that refusal before it signs
   * or sends anything, a decline among it, so the order is quoted once an administrator signs a
   * mandate, or lapses.
   */
  sell(order: ServiceOrder, onStep?: (step: ServiceSellStep) => void): Promise<void>
  /**
   * Reports a late-cancellation or no-show charge on a service order this agent's business
   * accepted, signed here with the agent's signing key, which never leaves the folder. A report
   * asks the lock to charge the buyer's reserve, never more than it holds, and starts a charge that
   * Avow confirms or refers to a ruling. It refuses before signing with a `ReportRefusal` carrying
   * the spec's reason: an order that isn't accepted or isn't this business's sale, a commitment the
   * lock holds for another signing key, a kind the agreed terms carry no charge of, an amount over
   * what they allow, or a report too early or past the charge deadline. It answers once the lock
   * holds the report. The folder keeps every report it sends, so the same report is never sent
   * twice, and calling again answers with the one that landed.
   */
  report(request: ServiceReportRequest): Promise<ServiceReport>
  /**
   * Finds what a want would book and sends nothing. It reads the standing offers Avow lists and
   * the test sellers publish, keeps those that fit the want, ranks them by `rankOffers`, and runs
   * the mandate check `check` runs on each from the best down. It approves nothing and asks for
   * nothing, so when the mandate refuses every fit the answer only says what would have to change.
   */
  findForWant(want: Want): Promise<WantChoice>
  /**
   * Bargains for a want on the fit `findForWant` chose to bargain for, by the rule in
   * `want-bargain.ts`, through `negotiate`: it opens within the budget, answers each counter-offer,
   * funds the agreed terms under the mandate and waits for the seller to accept on the lock. Every
   * move passes the thread's rules and the mandate before it's signed.
   */
  bargain(
    choice: Extract<WantChoice, { kind: 'bargain' }>,
    want: Want,
    o?: Omit<BuyingIntent, 'words' | 'asked'> & {
      /** Opens at most one thread for the want a folder keeps. */
      claim?: OrderClaim
      /**
       * Whether to have the seller hold its price while a person decides, where the mandate hands
       * them the seller's counter-offer the agent would accept. The outcome then carries `asked`
       * and the booking as `choice`, and `carryHeldPrice` books it.
       */
      holds?: boolean
      onMove?: (order: ThreadOrder) => void
      onThreadStep?: (step: ThreadBuyStep) => void
      pollEvery?: number
      signal?: AbortSignal
    },
  ): Promise<WantBargainOutcome>
  /**
   * Carries a want out: finds what it would book as `findForWant` does and, when an offer passes,
   * orders it and sees it through with `buy`, built at the moment it was checked, so the terms the
   * seller quotes are the ones checked against the want. The order is never sent again, since its
   * deadlines are the person's. When the best fit lists over the budget and opens its price, it
   * bargains within the budget with `bargainForWant` instead, through `negotiate`, and funds the
   * agreed terms once they pass the mandate again. Anything that didn't pass comes back as
   * `findForWant` gave it, with nothing ordered. Either way it reports the want to Avow, for the
   * people of the business to read, which fails nothing and keeps a finished want waiting at most
   * 5 seconds.
   */
  want(want: Want, o?: WantOptions & { tender?: false }): Promise<WantOutcome>
  /** The same, with a tender when `tender` is true, which can end as `WantTendered`. */
  want(want: Want, o: WantOptions): Promise<WantOutcome | WantTendered>
  /**
   * Posts a sealed tender for a want and sends nothing else: it invites the test sellers whose
   * tender offers for the want's standing item pass the mandate check, as `planWantTender` finds
   * them, at most `WANT_TENDER_INVITES_MAX`, with the person's
   * `maxTotal` as the ceiling, open for `WANT_TENDER_OPEN`, and keeps it in `.avow`. It answers
   * null, having sent nothing, when fewer than two sellers of one tender item pass. The folder keeps one
   * want's tender at a time, so the same want carries it on and another want is refused until it
   * ends. Posting checks no mandate beyond choosing whom to invite, since a tender commits the
   * business to nothing until its order is funded.
   */
  tenderForWant(
    want: Want,
    intent?: Omit<BuyingIntent, 'words' | 'asked'>,
  ): Promise<WantTenderStarted | null>
  /** Sends Avow a want's report, for the people of the business to read. It holds up nothing. */
  reportWant: ReportWant
  /**
   * Reports what `findForWant` chose for a want, as `want` does by itself, for a caller that books
   * the choice through `order` or `bargain`. `setup` names the setup that holds what was asked.
   */
  reportChoice(want: Want, choice: WantChoice, setup?: string): WantTrace | null
  /**
   * Reads the inbox every few seconds and takes each order's next step, until the signal stops it.
   * An order the handler turns away is left to lapse, and `sell` declines the ones it won't quote.
   * Nothing wakes this when it isn't running.
   */
  listen(o?: {
    accept?: (order: ServiceOrder) => boolean | Promise<boolean>
    onStep?: (order: ServiceOrder, step: ServiceSellStep) => void
    onError?: (order: ServiceOrder, error: unknown) => void
    /** Each read of the inbox, and why one failed. */
    onRead?: (read: InboxRead) => void
    every?: number
    signal?: AbortSignal
  }): Promise<void>
}

/** The commitment id and salt of a booking a person approved before it was ordered. */
export interface FixedBooking {
  commitmentId: Hex
  salt: Hex
}

/** What the store keeps for services: a supplier's offers and quotes, and a buyer's unfinished orders. */
interface Kept {
  published: OfferVersion[]
  replaced: Replaced[]
  buying: ServiceOrderRequest[]
  quoted: Quoted[]
}

/** Services for the agent in this folder, as buyer and, when it holds a signing key, supplier. */
export async function sandboxServices(o: MailboxOptions = {}): Promise<SandboxServices> {
  const mailbox = await mailboxContext(o)
  const context = {
    ...mailbox,
    // A lock that can't be read says so in words, wherever in a purchase the read was.
    held: (commitmentId: Hex) =>
      mailbox.held(commitmentId).catch((error: unknown) => {
        throw new HeldUnread(error)
      }),
  }
  const { store, deployment, domain, asAgent } = context
  const { business } = context.item
  const settlement = {
    arbiter: deployment.arbiter,
    day90SupplierShareBps: deployment.day90SupplierShareBps,
  }
  const orderReader = (json: unknown) => {
    const order = parseServiceOrder(json)
    return order
      ? { ok: true as const, value: order }
      : { ok: false as const, reason: 'message.invalid' as const }
  }

  async function kept(): Promise<Kept> {
    const text = await store.read('services')
    const json = text ? readJson(text, 'services') : {}
    const published = readPublished(json)
    const replaced = readReplaced(json, systemClock())
    const buying = (Array.isArray(json.buying) ? json.buying : []).map((r: unknown) => {
      const request = parseServiceOrderRequest(r)
      if (!request) throw unreadableServices()
      return request
    })
    const quoted = readQuoted(json, systemClock())
    return { published, replaced, buying, quoted }
  }

  /**
   * Changes what's kept, one change at a time. The change sees the file as it is when its turn
   * comes, and a change that throws writes nothing.
   */
  const keepNow = (change: (k: Kept) => Partial<Kept> | Promise<Partial<Kept>>) =>
    inTurn(store, async () => {
      const now = await kept()
      await write(store, 'services', toWire({ ...now, ...(await change(now)) }) as object)
    })
  /**
   * Changes what's kept while holding the store's sending line, so a seller's change in another
   * process on the folder can't write over an order a buyer just kept. A change made while sending
   * already holds it and uses `keepNow`.
   */
  const keep = (change: (k: Kept) => Partial<Kept> | Promise<Partial<Kept>>) =>
    whileSending(store, () => keepNow(change))

  const signingKey = (() => {
    try {
      return context.needSupplier().signing.address
    } catch {
      return null
    }
  })()
  const sells = signingKey !== null

  // Where the agent stands as a seller.

  const sellerStanding = sellerStandingOf({
    deployment,
    send: context.send,
    business,
    signing: () => context.needSupplier().signing,
  })

  /** A service sale as the seller's mandate reads it, on the exact terms its quote signs. */
  const heldSale = (
    sale: ServiceOrder,
    terms: ServiceQuote['terms'],
    version: ServiceOfferVersion,
  ): HeldSale => ({
    orderId: sale.orderId,
    terms,
    offer: version,
    buyer: sale.buyer.businessId,
    signingKey: context.needSupplier().signing.address,
  })

  // Asking for a seller's mandate.

  const asking: RequestContext = {
    apiUrl: deployment.apiUrl,
    agentKey: context.agentKey,
    domain,
    send: context.send,
  }

  // Asking a person to approve one sale.

  const sales = saleAsks(store, asking, systemClock)

  async function askToSell(
    terms: SellerMandateTerms,
    orders: readonly string[] = [],
  ): Promise<SellAskOutcome> {
    // A mandate binds one signing key, and this agent sells with its own.
    const { signing } = context.needSupplier()
    if (!isAddressEqual(terms.signingKey, signing.address)) {
      throw new RangeError(
        'The terms name another signing key than the one this agent sells with, so nothing was asked.',
      )
    }
    // The reason says whether the key holds a mandate now, which the ask would replace.
    const standing = await sellerStanding()
    const ask = sellerMandateAsk(terms, standing.state === 'in_force')
    // One ask is open at a time. The same terms go again, and Avow answers with the request that
    // waits, so an ask whose answer never came back is found and never doubled.
    const kept = await keptSellAsk()
    if (kept?.asked && !hasSettled(kept.asked.request) && !sameTerms(kept.terms, terms)) {
      throw new SellAskWaiting(kept.asked, kept.terms)
    }
    // What the folder held before this ask, which stands again if Avow takes none of it.
    const before = await ownSellAsk()
    // Kept before it's sent, so a restart knows the terms even when no answer came back.
    // An ask sent again keeps the orders it was first made for.
    const waited = kept && sameTerms(kept.terms, terms) ? kept.orders : orders
    await keepSellAsk(store, { terms, requestId: null, orders: waited })
    try {
      const asked = await askForChange(asking, ask)
      await keepSellAsk(store, { terms, requestId: asked.request.id, orders: waited })
      return { ok: true, asked }
    } catch (error) {
      // Avow refused these terms outright, so it never held them, and only they are forgotten.
      // The ask the folder held before stays: one that ended, so nothing asks again by itself
      // after a decline, or one Avow still holds, which a later read finds.
      if (error instanceof AvowApiError && error.definite) {
        await (before ? keepSellAsk(store, before) : dropSellAsk(store))
      }
      if (error instanceof AvowApiError && error.reason === 'approval_request.kind_unavailable') {
        const notice = `${SELLER_MANDATE_ASKS_UNTAKEN} ${standing.notice}`
        return { ok: false, reason: error.reason, notice }
      }
      throw error
    }
  }

  /** Whether two sets of terms are the same ask, by the form Avow reads them in. */
  const sameTerms = (a: SellerMandateTerms, b: SellerMandateTerms) =>
    canonicalJson(a) === canonicalJson(b)

  /**
   * The ask the folder kept for the key this agent sells with now. A mandate binds one signing
   * key, so an ask kept for another, as before the agent connected to sell again and made a new
   * one, says nothing about this agent and counts as none.
   */
  async function ownSellAsk() {
    const kept = await loadSellAsk(store)
    const mine =
      kept && isAddressEqual(kept.terms.signingKey, context.needSupplier().signing.address)
    return mine ? kept : null
  }

  async function keptSellAsk() {
    const kept = await ownSellAsk()
    if (!kept) return null
    const asked = kept.requestId === null ? null : await readOwnRequest(asking, kept.requestId)
    return { terms: kept.terms, asked, orders: kept.orders }
  }

  async function takeWaitedOrders() {
    const kept = await ownSellAsk()
    if (!kept || kept.orders.length === 0) return []
    await keepSellAsk(store, { ...kept, orders: [] })
    return kept.orders
  }

  async function termsToSell(answers: SellerTermsAnswers, category: SellerCategory) {
    const selling = sellingOf(await published(), category)
    if ('ok' in selling) return selling
    return sellerTermsFor({
      selling,
      signingKey: context.needSupplier().signing.address,
      business,
      answers,
      now: systemClock(),
    })
  }

  async function awaitSellRequest(
    id: string,
    o: Parameters<SandboxServices['awaitSellRequest']>[1] = {},
  ): Promise<AskedChange> {
    return awaitRequest({
      read: () => readOwnRequest(asking, id),
      pause: () => pause(o.every ?? 5000, o.signal).catch(() => {}),
      ...(o.onRead ? { onRead: o.onRead } : {}),
      ...(o.signal ? { signal: o.signal } : {}),
    })
  }

  // The supplier's offers.

  async function publish(draft: OfferDraft): Promise<Published<OfferVersion>> {
    const version: OfferVersion = { ...draft, supplier: business.businessId }
    const problem = offerVersionProblem(version)
    if (problem) throw new RangeError(problem)
    // An agent that can sell lists only what its seller's mandate allows, when one is in force.
    // Publishing keeps the offer here and sells nothing, so an agent Avow holds no mandate for
    // may publish while it waits on one, and its standing says it can't sell yet. Every listing
    // and every sale is refused until one is in force, and held to it from then on.
    const standing = sells ? await sellerStanding() : null
    if (standing && standing.state !== 'missing')
      holdOffer(standing, version, context.needSupplier().signing.address, systemClock())
    // An offer that wouldn't read back, such as one with a time too long to write, is never kept.
    if (!parseOfferVersion(JSON.parse(JSON.stringify(toWire(version)))).ok) {
      throw new RangeError('The offer holds a number too large to keep.')
    }
    const id = offerIdOf(version)
    await keep((k) => publishedAfter(k, version, systemClock()))
    return { version, id, standing }
  }

  const published = async () => (await kept()).published

  /** The services this business published, which are all a service order can be quoted from. */
  const publishedServices = async () =>
    (await published()).filter((v): v is ServiceOfferVersion => !isJobOfferVersion(v))

  /**
   * The services a funded order can be accepted on, which take in a version replaced since its
   * quote and leave out one withdrawn. A new order is quoted from `publishedServices` alone.
   */
  const acceptableServices = async () =>
    acceptableOffers(await kept()).filter((v): v is ServiceOfferVersion => !isJobOfferVersion(v))

  async function withdraw(id: Hex): Promise<boolean> {
    let gone = false
    await keep((k) => {
      const left = withdrawnAfter(k, id)
      gone =
        left.published.length !== k.published.length || left.replaced.length !== k.replaced.length
      return left
    })
    return gone
  }

  // The supplier's listings with Avow.

  async function listWithAvow(id: Hex): Promise<ListOutcome> {
    const { asSupplier, signing } = context.needSupplier()
    const version = (await published()).find((v) => offerIdOf(v) === id.toLowerCase())
    if (!version) throw new Error(`This business hasn't published an offer with id ${id} here.`)
    // The agent's own layer holds the listing to its mandate before Avow's does, and sends none
    // where Avow holds seller's mandates and none for its key.
    const standing = await sellerStanding()
    holdOffer(standing, version, signing.address, systemClock())
    try {
      const listing = await asSupplier({
        domain,
        path: SANDBOX_PATHS.offerListings,
        body: offerListingRequestOf(version),
        read: parseOfferListing,
      })
      if (listing.id !== offerIdOf(version)) {
        throw new Error("Avow's answer lists another version than the one sent.")
      }
      return { ok: true, listing, standing }
    } catch (error) {
      if (listsNothing(error)) {
        return { ok: false, reason: 'offer.listing_unavailable', notice: OFFER_LISTINGS_UNTAKEN }
      }
      throw error
    }
  }

  async function withdrawFromAvow(id: Hex): Promise<OfferWithdrawal> {
    const { asSupplier } = context.needSupplier()
    const withdrawn = await asSupplier({
      domain,
      path: SANDBOX_PATHS.offerWithdrawals,
      body: { id },
      read: parseOfferWithdrawal,
    })
    if (withdrawn.id !== id.toLowerCase()) {
      throw new Error("Avow's answer withdraws another version than the one named.")
    }
    return withdrawn
  }

  async function listedWithAvow(): Promise<OfferListing[]> {
    const { asSupplier } = context.needSupplier()
    try {
      const { listed } = await asSupplier({
        domain,
        path: SANDBOX_PATHS.offerListingsMine,
        body: {},
        read: parseOfferListings,
      })
      // Every listing names the business it was listed for, which has to be this one.
      if (listed.some((l) => l.version.supplier !== business.businessId)) {
        throw new Error("Avow's answer lists another business's offer.")
      }
      return listed
    } catch (error) {
      if (listsNothing(error)) return []
      throw error
    }
  }

  // The buyer's side.

  const finishNow = (orderId: string) =>
    keepNow((k) => ({ buying: k.buying.filter((r) => r.orderId !== orderId) }))
  const finish = (orderId: string) => whileSending(store, () => finishNow(orderId))

  const place = (request: ServiceOrderRequest) =>
    carried(
      asAgent({ domain, path: SANDBOX_PATHS.serviceOrders, body: request, read: orderReader }),
    )

  const bought = purchases(store)
  const dropped = drops(store, systemClock)

  /** What holds every buying path to one purchase, whichever of them the same ask comes by. */
  const intents = intentDesk({
    store,
    domain,
    asAgent,
    held: context.held,
    finalizedTime: context.finalizedTime,
    orderLive: orderLiveAt({ asAgent, domain, now: systemClock }),
    now: systemClock,
    ...(o.screenUrl === undefined ? {} : { screenUrl: o.screenUrl }),
  })

  /**
   * Ends an order that lapsed with no quote before its purchase is sent again, and leaves the
   * folder's copy for the caller to finish once the new order is kept. Avow refuses to
   * withdraw an order that lapsed unquoted, since nothing can quote or fund it any more, and says
   * so with `message.expired`. A withdrawal it takes ends the order too, even one a quote reached
   * meanwhile, so no order sent before is ever funded.
   */
  async function endLapsed(orderId: string): Promise<void> {
    const path = SANDBOX_PATHS.serviceWithdraw(orderId)
    try {
      await carried(asAgent({ domain, path, body: {}, read: orderReader }))
    } catch (error) {
      if (!(error instanceof AvowApiError) || error.reason !== 'message.expired') throw error
    }
  }

  /**
   * The purchase a new order carries on, or null for a new one. It's the one `againFor` names, or
   * else one the folder keeps for these units of this offer version, while its hour lasts and its
   * last order isn't open. That last order has to have lapsed with no quote, read now unless
   * `lapsed` is how it was just read, and it's ended before anything is sent. `lapsed` is the
   * order the caller replaces, which it keeps open until the new one is kept, so another run on
   * the folder never finds the purchase with no open order. A purchase whose last order is still
   * open isn't started again beside it, and a named purchase that can't be carried on throws with
   * why. An order built at a given moment carries on none. Call it while sending.
   */
  async function carriedOn(
    p: Parameters<SandboxServices['order']>[0],
    now: bigint,
    lapsed?: ServiceOrder,
  ): Promise<Purchase | null> {
    const named = p.againFor
    if (p.builtAt !== undefined) {
      if (named === undefined) return null
      throw new RangeError(
        'An order built at a given moment carries the deadlines a person confirmed, so it never carries on a purchase. Get a new card instead.',
      )
    }
    const offer = offerVersionId(p.offer)
    const open = new Set((await unfinished()).map((r) => r.orderId))
    if (lapsed) open.delete(lapsed.orderId)
    const lastOf = (k: Purchase) => k.orders[k.orders.length - 1] as string
    const kept = await bought.all(now)
    const purchase =
      named === undefined
        ? kept.find((k) => !k.fixed && k.offer === offer && k.quantity === p.quantity)
        : kept.find((k) => k.first === named)
    if (named === undefined && purchase && open.has(lastOf(purchase))) {
      throw new RangeError(
        `Order ${lastOf(purchase)} of this purchase is still open, so nothing more was sent. Carry it on with resume.`,
      )
    }
    const refuse = (why: string) => {
      if (named === undefined) return null
      throw new RangeError(`Purchase ${named} can't be sent again: ${why}`)
    }
    if (!purchase) return refuse('this folder keeps no such purchase, or its hour is over.')
    if (purchase.fixed) {
      return refuse('its first order came from a card a person confirmed. Get a new card instead.')
    }
    if (purchase.offer !== offer || purchase.quantity !== p.quantity) {
      return refuse('it was for other units or another offer version.')
    }
    if (orderAgainBefore(purchase, now) === null)
      return refuse('less than a minute of its hour is left.')
    const lastId = lastOf(purchase)
    if (open.has(lastId)) return refuse(`its order ${lastId} is still being seen through.`)
    const last = lapsed ?? (await read(lastId))
    // Open at Avow though this folder lost track of it, so it isn't sent again beside it.
    if (last.status === 'requested') {
      throw new RangeError(
        `Order ${lastId} of this purchase is still open, so nothing more was sent. Carry it on with resume.`,
      )
    }
    if (last.status !== 'expired' || last.quote !== null) {
      // The supplier answered it, or it was funded or withdrawn, so the purchase ended there.
      await bought.drop(purchase.first, now)
      return refuse(`its order ${lastId} is ${last.status}.`)
    }
    await endLapsed(lastId)
    return purchase
  }

  /**
   * Keeps a new order with its purchase, then sends it, and answers with the request, the
   * mailbox's order and the purchase.
   */
  const send = (p: Parameters<SandboxServices['order']>[0], lapsed?: ServiceOrder) =>
    whileSending(store, () => sendNow(p, lapsed))

  async function sendNow(
    p: Parameters<SandboxServices['order']>[0],
    lapsed?: ServiceOrder,
  ): Promise<{ request: ServiceOrderRequest; order: ServiceOrder; purchase: Purchase | null }> {
    const now = systemClock()
    await p.claim?.check()
    // Read in the line a drop is kept in, so an order dropped just now has no next one.
    if (lapsed && (await dropped.has(lapsed.commitmentId))) {
      throw new Error(`Order ${lapsed.orderId} was dropped, so it isn't sent again.`)
    }
    // The lock holds one reserve for a commitment, so one fixed before is ordered once. An order
    // kept for it by a run that stopped is sent again unchanged.
    const { commitmentId: fixed } = p.fixed ?? {}
    const already = fixed
      ? (await unfinished()).find((r) => r.commitmentId.toLowerCase() === fixed.toLowerCase())
      : undefined
    if (already) {
      await intents.resume(already.commitmentId)
      await p.claim?.taken(already.orderId)
      const order = await place(already)
      return { request: already, order, purchase: await bought.of(already.orderId, now) }
    }
    const purchase = await carriedOn(p, now, lapsed)
    const builtAt = p.builtAt ?? now
    if (p.fixed && p.builtAt === undefined) {
      throw new RangeError(
        'A booking a person approved is ordered at the moment its terms were built.',
      )
    }
    let wait = p.expiresIn ?? SERVICE_ORDER_SECONDS
    if (wait > SERVICE_ORDER_SECONDS) wait = SERVICE_ORDER_SECONDS
    // An order sent again lapses with its purchase's hour at the latest.
    const left = purchase ? purchase.firstBuiltAt + PURCHASE_WINDOW - now : wait
    const own = purchase?.intent ?? undefined
    const request: ServiceOrderRequest = {
      orderId: random(16).slice(2),
      commitmentId: p.fixed?.commitmentId ?? random(32),
      offer: p.offer,
      quantity: p.quantity,
      builtAt,
      expiry: builtAt + (left < wait ? left : wait),
      ...(p.fixed ? { salt: p.fixed.salt } : {}),
    }
    // An order the mailbox would refuse is refused here, before it's kept or sent.
    const problem = serviceOrderProblem(request, systemClock())
    if (problem) throw new RangeError(`The order can't be sent: ${problem}`)
    // Held to every purchase of the same thing, and registered with Avow, before anything is sent.
    const opened = await intents.begin(
      {
        ask: unitsOf(p.offer, p.quantity),
        commitmentId: request.commitmentId,
        expiresAt: request.expiry,
        order: { kind: 'service', orderId: request.orderId },
      },
      p,
      own ?? null,
    )
    const next: Purchase = purchase
      ? { ...purchase, orders: [...purchase.orders, request.orderId] }
      : {
          first: request.orderId,
          firstBuiltAt: builtAt,
          offer: offerVersionId(p.offer),
          quantity: p.quantity,
          fixed: p.builtAt !== undefined,
          orders: [request.orderId],
          intent: opened.purchaseId,
        }
    await keepNow((k) => ({ buying: [...k.buying, request] }))
    await keepChoice(store, request.commitmentId, p.chosen)
    await bought.put(next, now)
    await p.claim?.taken(request.orderId)
    const order = await place(request).catch(async (error: unknown) => {
      // An order Avow refused outright was never held, so there's nothing to pick up later.
      if (refusedOutright(error)) {
        await finishNow(request.orderId)
        await intents.over(request.commitmentId)
        if (purchase) await bought.put(purchase, now)
        else await bought.drop(next.first, now)
        await p.claim?.refused(request.orderId)
      }
      throw error
    })
    return { request, order, purchase: next }
  }

  const order = async (p: Parameters<SandboxServices['order']>[0]) => (await send(p)).order

  const unfinished = async () => (await kept()).buying

  /**
   * The key that alone reads this agent's orders and threads, or null for one that may be on either
   * side of them. An agent that only sells is on one side, and Avow refuses these reads its own key.
   */
  const readsAsSeller = () => (onlySells(context.item) ? context.needSupplier().asSupplier : null)

  /**
   * Reads an order with the agent's key, or for a seller with its signing key. With a cursor,
   * Avow holds the read until the order differs from the one the cursor last saw.
   */
  const read = (orderId: string, cursor?: ReadCursor, signal?: AbortSignal) => {
    const path = SANDBOX_PATHS.serviceOrder(orderId)
    const waits = { ...(cursor ? { cursor } : {}), ...(signal ? { signal } : {}) }
    const seller = readsAsSeller()
    if (seller) return carried(seller({ domain, path, body: {}, read: orderReader, ...waits }))
    return carried(
      asAgent({ domain, path, body: {}, read: orderReader, ...waits }).catch((error: unknown) => {
        const unknown = error instanceof AvowApiError && error.status === 404
        if (!unknown || !sells) throw error
        return context
          .needSupplier()
          .asSupplier({ domain, path, body: {}, read: orderReader, ...waits })
      }),
    )
  }

  async function purchaseOf(orderId: string) {
    const now = systemClock()
    const p = await bought.of(orderId, now)
    return p ? { first: p.first, fixed: p.fixed, orderAgainBefore: orderAgainBefore(p, now) } : null
  }

  /**
   * Takes back an order or a thread its person dropped. The drop is kept before Avow is asked, and
   * a try at its reserve that began before is waited for, so nothing new is funded for it whatever
   * comes of `withdraw`. One Avow doesn't confirm is let go here where nothing is held for it, so
   * the same thing can be bought afresh. `find` says what stands for the id, and runs in the turn
   * that keeps the drop.
   */
  async function dropping<T>(
    find: () => Promise<Standing>,
    withdraw: (orderId: string) => Promise<T>,
  ): Promise<T> {
    const { orderId, kept, commitmentId } = await dropped.keep(async () => {
      const stands = await find()
      // One that was booked is no longer kept as an order, and its purchase still names it.
      const commitmentId =
        stands.kept?.commitmentId ??
        (await intents.commitmentOf(stands.orderId)) ??
        (await dropped.commitmentOf(stands.orderId).catch(() => null))
      return { ...stands, commitmentId }
    })
    // Another agent's order is its own to fund, and this folder can't stop that.
    if (!commitmentId) return withdraw(orderId)
    try {
      return await withdraw(orderId)
    } catch (error) {
      const money = await droppedMoney(commitmentId, kept?.acceptBy ?? systemClock() + DROP_WAITS)
      if (kept && money.at === 'nothing') {
        await kept.letGo()
        await intents.over(commitmentId)
        await asks.over(commitmentId)
      }
      const receipt = await intents.receiptOf(commitmentId)
      throw new WithdrawalUnconfirmed(orderId, { money, receipt }, error)
    }
  }

  /** What a dropped commitment holds, once any try at its reserve that began before has ended. */
  async function droppedMoney(commitmentId: Hex, acceptBy: bigint): Promise<HeldMoney> {
    const ended = await Promise.race([
      whileReserving(store, commitmentId, async () => true).catch(() => false),
      new Promise<boolean>((done) => setTimeout(done, TRY_ENDS_MS, false)),
    ])
    const money = await whatIsHeld({ commitmentId, acceptBy })
    return money.at === 'nothing' && !ended ? { at: 'may_land' } : money
  }

  /** The order an id stands for. One sent again takes the place of the one before it. */
  async function standsFor(asked: string) {
    const purchase = await bought.of(asked, systemClock())
    const orderId = purchase?.orders.at(-1) ?? asked
    return { orderId, purchase, mine: (await unfinished()).find((r) => r.orderId === orderId) }
  }

  async function withdrawOrder(asked: string): Promise<ServiceOrder & { money: HeldMoney }> {
    return dropping(async () => {
      const { orderId, purchase, mine } = await standsFor(asked)
      if (!mine) return { orderId, kept: null }
      const { commitmentId, offer, quantity, builtAt } = mine
      const { acceptBy } = serviceOfferTerms(offer, quantity, builtAt, settlement).remedies
      const letGo = () =>
        whileSending(store, async () => {
          await finishNow(orderId)
          if (purchase) await bought.drop(purchase.first, systemClock())
        })
      return { orderId, kept: { commitmentId, acceptBy, letGo } }
    }, takeBack)
  }

  async function takeBack(orderId: string): Promise<ServiceOrder & { money: HeldMoney }> {
    const withdrawn = await carried(
      asAgent({
        domain,
        path: SANDBOX_PATHS.serviceWithdraw(orderId),
        body: {},
        read: orderReader,
      }),
    )
    // Avow takes back no order while a reserve approved for it can still land.
    const { commitmentId, offer, quantity, builtAt } = withdrawn
    const { acceptBy } = serviceOfferTerms(offer, quantity, builtAt, settlement).remedies
    const money = await whatIsHeld({ commitmentId, acceptBy, approvedNone: true })
    if (isOver(money)) {
      await finish(orderId)
      await asks.over(commitmentId)
      await intents.over(commitmentId)
    }
    return { ...withdrawn, money }
  }

  async function readThread(orderId: string, cursor?: ReadCursor): Promise<ReadThread> {
    const waits = cursor ? { cursor } : {}
    const read = (json: unknown) => {
      const order = parseThreadOrder(json)
      return order
        ? { ok: true as const, value: order }
        : { ok: false as const, reason: 'message.invalid' as const }
    }
    const path = SANDBOX_PATHS.threadOrder(orderId)
    // The buyer's agent reads with its own key, and a seller with its signing key. Avow takes the
    // side from the lock a read is signed under. Under any lock but the buyer's it reads only a
    // seller's signing key, so it answers an agent key there as a signer it doesn't know, and it
    // answers a thread it doesn't hold as an order it doesn't know. Every other refusal stands.
    const eitherSide = () =>
      asAgent({ domain, path, body: {}, read, ...waits }).catch((error: unknown) => {
        const notBuyer =
          error instanceof AvowApiError &&
          (error.status === 404 || error.reason === 'request.signer_unknown')
        if (!notBuyer || !sells) throw error
        return context.needSupplier().asSupplier({ domain, path, body: {}, read, ...waits })
      })
    const order = await (readsAsSeller()?.({ domain, path, body: {}, read, ...waits }) ??
      eitherSide())
    const threadDomain = { chainId: order.buyer.chainId, verifyingContract: order.buyer.lock }
    return { order, problem: threadProblem(order.thread, threadDomain) }
  }

  async function buy(p: Parameters<SandboxServices['buy']>[0]): Promise<ServiceBuyOutcome> {
    const every = p.pollEvery ?? 3000
    // The request this agent kept is what every later check is made against. The mailbox's copy
    // of the order says where it stands and carries the quote, and is trusted for nothing else.
    let mine: ServiceOrderRequest
    let current: ServiceOrder
    let purchase: Purchase | null
    if ('resume' in p) {
      const resumed = (await unfinished()).find((r) => r.orderId === p.resume)
      if (!resumed) throw new Error(`This agent has no unfinished order ${p.resume}.`)
      mine = resumed
      await intents.resume(mine.commitmentId).catch(async (error: unknown) => {
        // Another attempt took this order's place before a reserve was approved for it, so none is.
        const replaced = error instanceof AvowApiError && error.reason === 'purchase.superseded'
        if (replaced && !(await context.held(mine.commitmentId))) await finish(mine.orderId)
        throw error
      })
      // Sending a kept order again is answered with where it stands.
      current = await place(mine).catch(async (error: unknown) => {
        // An order Avow refuses, past its expiry, with nothing on the lock, can never be funded.
        const refused = !(error instanceof AvowApiError) || error.definite
        const over = refused && mine.expiry < systemClock()
        const { acceptBy } = serviceOfferTerms(
          mine.offer,
          mine.quantity,
          mine.builtAt,
          settlement,
        ).remedies
        if (over && !(await mayBeReserved(mine.commitmentId, acceptBy))) {
          await finish(mine.orderId)
        }
        throw error
      })
      purchase = await bought.of(mine.orderId, systemClock())
    } else {
      const sent = await send(p)
      mine = sent.request
      current = sent.order
      purchase = sent.purchase
    }
    p.onStep?.({ step: 'ordered', order: current })
    // A purchase whose order lapsed is kept until its hour ends, and one answered is forgotten.
    const end = async (ending: BuyEnding): Promise<ServiceBuyOutcome> => {
      const outcome = ending.ok ? ending : await withMoney(ending, mine)
      const lapsed = !outcome.ok && outcome.reason === 'order.expired'
      const ended = purchase
      await whileSending(store, async () => {
        await finishNow(mine.orderId)
        if (ended && !lapsed) await bought.drop(ended.first, systemClock())
        if (!outcome.ok && !lapsed) await intents.over(mine.commitmentId)
        await asks.over(mine.commitmentId)
      })
      return outcome
    }
    // Sending again builds new terms, so only an order this call built itself, at no given moment.
    const mayOrderAgain = !('resume' in p) && p.builtAt === undefined
    // Avow holds each read of the order until it changes, so the seller's quote and its acceptance
    // are heard when they land. An order sent again is another order, with a cursor of its own.
    let cursor = newReadCursor()
    for (;;) {
      while (current.status === 'requested') {
        await pauseUnlessTold(cursor, every, p.signal)
        current = await read(mine.orderId, cursor, p.signal)
      }
      if (current.status !== 'expired' || current.quote !== null || !purchase) break
      const now = systemClock()
      // An order Avow ended well before its expiry by this clock lapsed for some other reason.
      if (now + SERVICE_ORDER_CLOCK_SKEW < mine.expiry) break
      const before = orderAgainBefore(purchase, now)
      if (before === null) break
      if (!mayOrderAgain) {
        return end({
          ok: false,
          reason: 'order.expired',
          lapse: 'unanswered',
          order: current,
          againFor: purchase.first,
          orderAgainBefore: before,
        })
      }
      // One its person dropped meanwhile isn't sent again.
      if (await dropped.has(mine.commitmentId)) {
        return end({ ok: false, reason: 'order.withdrawn', order: current })
      }
      // The order it replaces stays open in the folder until the new one is kept.
      const replaces = mine.orderId
      const again = await send(
        {
          offer: mine.offer,
          quantity: mine.quantity,
          againFor: purchase.first,
          ...(p.expiresIn === undefined ? {} : { expiresIn: p.expiresIn }),
        },
        current,
      )
      await finish(replaces)
      mine = again.request
      cursor = newReadCursor()
      current = again.order
      purchase = again.purchase ?? purchase
      p.onStep?.({ step: 'ordered_again', order: current, replaces, purchase: purchase.first })
    }
    if (
      current.status === 'expired' ||
      current.status === 'declined' ||
      current.status === 'withdrawn'
    ) {
      // A run that stopped after it asked for the reserve may have money on the lock or on its way
      // there, so both are read before anything says the order ended with nothing reserved.
      const { quote } = current
      if (quote) {
        const money = await heldFor(mine)
        if (money.at === 'unread') throw new HeldUnread()
        if (money.at !== 'nothing') current = { ...current, status: 'quoted', quote }
      }
    }
    if (current.status === 'expired')
      return end({ ok: false, reason: 'order.expired', order: current })
    // A decline or a withdrawal ends the order with nothing reserved, and says why.
    if (current.status === 'declined') {
      return end({ ok: false, reason: current.decline.reason, order: current })
    }
    if (current.status === 'withdrawn') {
      return end({ ok: false, reason: 'order.withdrawn', order: current })
    }
    if (current.status === 'quoted') {
      const funded = await fund(mine, current, p)
      if ('reason' in funded) return end(funded)
      current = funded.order
    }
    return end(await awaitAcceptance(current, every, p, cursor))
  }

  /** Checks the quote and funds it, unless the lock already holds it, and tells the mailbox. */
  async function fund(
    mine: ServiceOrderRequest,
    current: Extract<ServiceOrder, { status: 'quoted' }>,
    p: Parameters<SandboxServices['buy']>[0],
  ): Promise<{ order: ServiceOrder } | Extract<BuyEnding, { ok: false }>> {
    p.onStep?.({ step: 'quoted', order: current })
    const { quote } = current

    // The buyer's own check, before anything is reserved. The quote has to answer the order this
    // agent kept, for this business, whatever the mailbox's copy of the order now says.
    const buyer = { businessId: business.businessId, mandateHash: current.buyer.mandateHash }
    const changed = serviceQuoteProblem({ ...mine, buyer }, quote, settlement)
    if (changed) return { ok: false, reason: changed, order: current }

    const reserved = await reserve({
      commitmentId: mine.commitmentId,
      supplier: mine.offer.supplier,
      quote,
      ...(p.humanApproval ? { humanApproval: p.humanApproval } : {}),
      onAsked: (asked) => p.onStep?.({ step: 'asked', asked }),
      ...(p.pollEvery === undefined ? {} : { pollEvery: p.pollEvery }),
      ...(p.signal ? { signal: p.signal } : {}),
    })
    if (!reserved.ok) return { ...reserved, order: current }
    const { fundedIn } = reserved
    const { signal } = p
    const landed: ServiceOrder = {
      ...current,
      status: 'reserved',
      reserve: landedReserve(quote, fundedIn),
    }
    // Said before Avow hears of it, so nothing Avow answers can lose the reserve or its receipt.
    if (reserved.holds) p.onStep?.({ step: 'reserved', fundedIn, order: landed })
    const reported = await reportFunded(context, {
      commitmentId: mine.commitmentId,
      builtAt: mine.builtAt,
      fundedIn,
      path: SANDBOX_PATHS.serviceReserved(mine.orderId),
      read: orderReader,
      ...(signal ? { signal } : {}),
    }).catch((error: unknown) => {
      if (!reserved.holds || signal?.aborted) throw error
      const { commitmentId, offer } = mine
      const { termsHash } = quote.agreement
      const { terms, salt } = quote
      const { amount } = landed.reserve
      const receipt = fundedReceipt({ ...current, commitmentId, termsHash, terms, salt, fundedIn })
      throw new ReserveUnreported({ supplier: offer.supplier, amount, receipt }, error)
    })
    if (!reported) return { ok: false, reason: 'acceptance.missed', order: current }
    if (!reserved.holds) p.onStep?.({ step: 'reserved', fundedIn, order: reported })
    return { order: reported }
  }

  /**
   * Funds a quote the buyer checked, under the agent's mandate, and adds the commitment to the ones
   * this agent made. A reserve already on the lock, from a run that stopped after funding, is taken
   * as it is and never funded twice. A service order's quote and an agreed thread both fund here.
   * A booking the mandate hands to a person is put to the administrator, and funded once they
   * approve it. Where the agent's key only signs, their passkey funds it, and this asks Avow for no
   * reserve and sends nothing to the chain.
   */
  async function reserve(
    o: {
      commitmentId: Hex
      supplier: string
      quote: ServiceQuote
      humanApproval?: Signed<HumanApproval>
    } & AskSeeing,
  ): Promise<Reserved> {
    const { commitmentId, supplier, quote } = o
    let fundedIn: Hex | null = null
    const recorded = async (
      transaction: Hex | null,
      state: RailState | undefined,
    ): Promise<Reserved> => {
      if (transaction) await intents.funded(commitmentId, transaction)
      await record(commitmentId, supplier, quote, transaction)
      return { ok: true, fundedIn: transaction, holds: holdsReserve(state) }
    }
    const { acceptBy } = quote.terms.remedies
    // Whether an earlier run may have a reserve on its way already, read before this one tries. With
    // nothing to say whether Avow approved one, it may have.
    const earlierRun = (await intents.tried(commitmentId)) === true
    const approved = earlierRun ? await approvedBefore(commitmentId) : false
    // Kept before the reserve is asked for, so a run that stops after it can still show the receipt.
    await intents.agreed(commitmentId, {
      termsHash: quote.agreement.termsHash,
      subject: discloseSection(quote.terms, quote.salt, 'subject'),
      acceptBy,
    })
    // The lock, the seller's profile and the agent's newest mandate are read together, each afresh
    // for this one reserve. Nothing is signed or asked for until all three are in.
    const acting = context.acting()
    const profile = context.supplierProfile(supplier)
    acting.catch(() => {})
    profile.catch(() => {})
    let onLock = (await context.held(commitmentId))?.state
    if (onLock === undefined) {
      /**
       * A refusal with what its commitment holds, or the reserve itself where the lock has it after
       * all. `approvedNone` says that Avow refused this very run, or was asked for nothing.
       */
      const refused = async (
        r: Omit<Unreserved, 'money'>,
        approvedNone = true,
      ): Promise<Reserved> => {
        const money = await settled({ commitmentId, acceptBy, approvedNone })
        return money.at === 'on_lock' && money.state !== 'released'
          ? recorded(null, money.state)
          : { ...r, money }
      }
      const unapproved = (asked: AskedChange, approvedNone = true) => {
        const { status } = asked.request
        const reason = status.state === 'failed' ? status.reason : 'approval.human_required'
        return refused({ ok: false, reason, asked }, approvedNone)
      }
      // A key that only signs can't fund a reserve, so a person's passkey funds it or nobody does.
      const signsOnly = await context.signsOnly(acting).catch(() => {
        throw new ReserveUndecided(approved === true)
      })
      // An ask an earlier run made is carried on, so nobody is asked twice about one booking.
      const earlier = o.humanApproval ? null : await asks.decided(commitmentId, o)
      if (!signsOnly && earlier && !earlier.humanApproval && !earlier.fundedIn) {
        return unapproved(earlier.asked)
      }
      const humanApproval = o.humanApproval ?? earlier?.humanApproval
      let used = earlier?.used === true
      const signed = {
        supplier: await profile,
        terms: quote.terms,
        salt: quote.salt,
        agreement: quote.agreement,
        supplierSignature: quote.supplierSignature,
      }
      // Read right before each try, in the line a drop waits on, so none starts once one is kept.
      const commit = (...tried: Parameters<typeof context.commit>) =>
        whileReserving(store, commitmentId, async () =>
          (await dropped.has(commitmentId)) ? null : context.commit(...tried),
        )
      // This run asked for nothing yet, so only a run before it can have a reserve on its way.
      const wasDropped = () => refused({ ok: false, reason: 'order.withdrawn' }, !earlierRun)
      if (signsOnly || earlier?.fundedIn) {
        let decided = earlier
        if (!decided) {
          // Nobody is asked about one its person dropped.
          if (await dropped.has(commitmentId)) return wasDropped()
          const notAsked = await asks.ask(signed, acting)
          if (notAsked) return refused(notAsked)
          decided = await asks.decided(commitmentId, o)
        }
        if (!decided) return refused({ ok: false, reason: 'approval.human_required' }, false)
        // Somebody else's transaction funds this reserve, so the request's word is never enough.
        if (!decided.fundedIn) return unapproved(decided.asked, false)
        // Avow says it read the reserve on the lock. The money is only said to be held once this
        // agent reads it there too, and a node that lags can take a few seconds to show it.
        let landed = await context.held(commitmentId)
        for (let tries = 1; !landed; tries++) {
          if (tries >= LANDED_READS) throw new PurchaseUnsettled(commitmentId)
          await pause(o.pollEvery ?? 3000, o.signal)
          landed = await context.held(commitmentId)
        }
        return recorded(decided.fundedIn, landed.state)
      }
      let result = await commit({ ...signed, ...(humanApproval ? { humanApproval } : {}) }, acting)
      if (!result) return wasDropped()
      // Every limit passed, and the mandate hands this one booking to a person. Avow can be the first
      // to say so, for the same item another agent bought or was refused a moment ago.
      const handed =
        !result.ok &&
        result.reason === 'approval.human_required' &&
        (result.layer === 'sdk' || asksAPerson((await acting).current.proof.message))
      if (handed && !humanApproval) {
        const notAsked = await asks.ask(signed, acting)
        if (notAsked) return refused(notAsked)
        const answer = await asks.decided(commitmentId, o)
        if (!answer?.humanApproval) {
          return answer
            ? unapproved(answer.asked)
            : refused({ ok: false, reason: 'approval.human_required' })
        }
        used = answer.used === true
        // Checked again from the start, under the mandate as it stands once they approved.
        result = await commit({ ...signed, humanApproval: answer.humanApproval })
        if (!result) return wasDropped()
      }
      if (result.ok) {
        fundedIn = result.commitment.reservedIn ?? null
        onLock = 'reserved'
      } else {
        onLock = (await context.held(commitmentId))?.state
      }
      if (!result.ok && onLock === undefined) {
        // Avow or the chain couldn't be read, which refuses nothing, so the order stays to carry on.
        if (result.reason === 'service.unavailable')
          throw new ReserveUndecided(approved === true || used)
        // Avow already approved this reserve for another run, whose transaction may still land,
        // whatever refused this run's own try. An approval another run used while this one waited
        // says so too. It's refused only once the chain shows it never can.
        const replay =
          result.reason === 'message.replayed' ||
          approved !== false ||
          used ||
          (await asks.used(commitmentId)) === true
        if (!replay) return refused({ ok: false, reason: result.reason })
        if (!(await intents.neverLands(commitmentId, acceptBy))) {
          throw new PurchaseUnsettled(commitmentId)
        }
        return refused({ ok: false, reason: 'chain.reserve_missing' })
      }
      // Refused with the reserve on the lock means another run of this agent funded it meanwhile.
    } else {
      // On the lock already, by an earlier run or by the person's passkey, whose transaction the
      // receipt shows. A read that fails leaves it out.
      fundedIn = await asks.paidIn(commitmentId).catch(() => null)
    }
    return recorded(fundedIn, onLock)
  }

  const asks = bookingAsks({ context, store, domain, now: systemClock })

  /**
   * Whether Avow approved a commitment's reserve before now, by the person's own approval where one
   * was asked for, and by Avow's record of the purchase otherwise. Null where neither says.
   */
  const approvedBefore = async (commitmentId: Hex): Promise<boolean | null> =>
    (await asks.used(commitmentId)) ?? (await intents.approvedAtAvow(commitmentId))

  /** What a commitment of this business holds, by its own lock. */
  const whatIsHeld = moneyReader({
    held: context.held,
    tried: intents.tried,
    approved: approvedBefore,
    // A person's passkey can fund a booking only until it lapses, however long its seller has.
    neverLands: async (commitmentId, acceptBy) =>
      intents.neverLands(commitmentId, (await asks.passkeyUntil(commitmentId)) ?? acceptBy),
  })

  /** What the commitment an order books holds, by the terms the order builds. */
  const heldFor: SandboxServices['heldFor'] = ({ commitmentId, offer, quantity, builtAt }) => {
    const { acceptBy } = serviceOfferTerms(offer, quantity, builtAt, settlement).remedies
    return whatIsHeld({ commitmentId, acceptBy })
  }

  const heldForRequest: SandboxServices['heldForRequest'] = async ({ terms, status }) => {
    // Avow approves the reserve of a key that funds its own only as it marks the request used. A
    // passkey's reserve can be approved while the request still says otherwise.
    const used = status.state === 'active' || status.state === 'executing'
    const approvedNone = !used && !(await context.signsOnly().catch(() => true))
    const { commitmentId } = terms
    const { acceptBy } = enforceableTerms(terms.terms)
    return whatIsHeld({ commitmentId, acceptBy, approvedNone })
  }

  /** The same for one that ended, which has to be settled: one that isn't stays to carry on. */
  async function settled(o: Parameters<typeof whatIsHeld>[0]): Promise<HeldMoney> {
    const money = await whatIsHeld(o)
    // On the lock after all, it's the caller's to take as the reserve it is.
    return money.at === 'on_lock' ? money : settledMoney(money, o.commitmentId)
  }

  /** How an order ended with what its commitment holds, from the reserve's own try where it made one. */
  async function withMoney(
    ending: Extract<BuyEnding, { ok: false }>,
    mine: ServiceOrderRequest,
  ): Promise<Extract<ServiceBuyOutcome, { ok: false }>> {
    if (ending.money) return { ...ending, money: ending.money }
    const { commitmentId, offer, quantity, builtAt } = mine
    const { acceptBy } = serviceOfferTerms(offer, quantity, builtAt, settlement).remedies
    // With no quote there are no terms to approve a reserve on, so one nothing speaks of isn't.
    const { order } = ending
    const approvedNone = !('quote' in order && order.quote)
    const money = await whatIsHeld({ commitmentId, acceptBy, approvedNone })
    return { ...ending, money: moneyAtEnd(money, ending, commitmentId) }
  }

  /** Whether a commitment is on the lock or may still land there. */
  const mayBeReserved = async (commitmentId: Hex, acceptBy: bigint): Promise<boolean> =>
    (await whatIsHeld({ commitmentId, acceptBy })).at !== 'nothing'

  /** Bookings a person decides while the seller holds its price. */
  const held = (waitMs?: number) =>
    heldPrices({
      store,
      settlement,
      asking,
      asker: sandboxFirmQuoteAsker({
        deployment,
        keyHex: context.item.agentKey,
        lock: business.lock,
        fetch: context.send,
        ...(waitMs === undefined ? {} : { waitMs }),
      }),
      acting: context.acting,
      supplierProfile: context.supplierProfile,
      intents,
      signsOnly: () => context.signsOnly(),
      orderFor: async (commitmentId) =>
        (await unfinished()).find(
          (r) => r.commitmentId.toLowerCase() === commitmentId.toLowerCase(),
        )?.orderId ?? null,
      claimOf: (requestId) => heldWantClaim(store, requestId),
      sameItem: context.sameItem,
      heldFor,
      buy,
      now: systemClock,
    })
  const buyAtHeldPrice: SandboxServices['buyAtHeldPrice'] = (p) => held().book(p, intentOf(p), p)
  const orderAtHeldPrice: SandboxServices['orderAtHeldPrice'] = async (p) => {
    const { offer, quantity } = p
    const builtAt = systemClock()
    // A check that can't be made holds no order back. The order's own check says what's wrong.
    const checked = await checkBuyer({ offer, quantity, builtAt, forPerson: true }).catch(
      () => null,
    )
    if (!checked?.passes || !checked.needsAdministrator) return { kind: 'no_hold' }
    // Read before the seller is asked, since a business has only so many asks a day to one seller.
    await intents.before(unitsOf(offer, quantity), intentOf(p))
    return buyAtHeldPrice({ ...p, builtAt })
  }

  /** Adds the commitment to the ones this agent made, once, so it's listed with the others. */
  const record = (commitmentId: Hex, supplier: string, quote: ServiceQuote, fundedIn: Hex | null) =>
    inTurn(store, async () => {
      const reference: CommitmentReference = {
        kind: 'commitment',
        chainId: deployment.chainId,
        lock: business.lock,
        commitmentId,
        side: 'buyer',
        termsHash: quote.agreement.termsHash,
      }
      const made = await loadCommitments(store)
      if (made.some((c) => c.reference.commitmentId === reference.commitmentId)) return
      const chosen = await choiceOf(store, commitmentId)
      await addCommitment(store, {
        reference,
        amount: quote.terms.backing.amount,
        supplier,
        mandateHash: quote.agreement.mandateHash,
        madeAt: systemClock(),
        price: termsPrice(quote.terms),
        ...keptSubject(quote.terms, quote.salt),
        ...(fundedIn === null ? {} : { fundedIn }),
        ...(chosen === null ? {} : { chosen }),
      })
    })

  async function awaitAcceptance(
    from: ServiceOrder,
    every: number,
    p: Parameters<SandboxServices['buy']>[0],
    cursor: ReadCursor,
  ): Promise<BuyEnding> {
    const waited = await awaitAccepted(
      from,
      (orderId, at) => read(orderId, at, p.signal),
      every,
      p.signal,
      cursor,
    )
    if (!waited.ok) return waited
    await intents.accepted(from.commitmentId)
    p.onStep?.({ step: 'accepted', acceptedIn: waited.acceptedIn })
    return { ok: true, order: waited.order }
  }

  // The supplier's side.

  /**
   * The three lists a selling agent reads, each with where its reads stand. A pass reads a list at
   * once and notes its version, and the rest between passes ends early when one of them changes.
   */
  const heldInbox = (path: string) =>
    watchedInbox((cursor, waitMs, signal) =>
      context
        .needSupplier()
        .asSupplier({ domain, path, body: {}, read: anyAnswer, cursor, waitMs, signal }),
    )
  const watched = {
    orders: heldInbox(SANDBOX_PATHS.serviceInbox),
    threads: heldInbox(SANDBOX_PATHS.threadInbox),
    asks: heldInbox(SANDBOX_PATHS.firmQuoteInbox),
  }
  /** What a pass's own read of a list carries: its cursor, and no wait. */
  const seenAt = (inbox: WatchedInbox) => ({ cursor: inbox.cursor, waitMs: 0 })
  /** How one loop rests: on the lists given alone, woken once for each new version of one. */
  const restingOn = (...inboxes: WatchedInbox[]) => {
    const heard: Heard = new Map()
    return (ms: number, signal?: AbortSignal) => restUntilNews(inboxes, ms, { signal, heard })
  }
  const untilNews = restingOn(...Object.values(watched))

  async function inbox(): Promise<ServiceOrder[]> {
    const { asSupplier } = context.needSupplier()
    return carried(
      asSupplier({
        domain,
        path: SANDBOX_PATHS.serviceInbox,
        body: {},
        read: (json) => {
          const read = parseServiceInbox(json)
          return read ? { ok: true, value: read.orders } : { ok: false, reason: 'message.invalid' }
        },
        ...seenAt(watched.orders),
      }),
    )
  }

  const change = (orderId: string, to: (q: Quoted) => Quoted) =>
    keep((k) => ({ quoted: k.quoted.map((q) => (q.orderId === orderId ? to(q) : q)) }))

  /** A declined order is never accepted, so it holds no place against the day's capacity. */
  const freePlace = async (orderId: string) => {
    await keep((k) => ({ quoted: k.quoted.filter((q) => q.orderId !== orderId) }))
  }

  /**
   * Frees the place of a thread `sale`'s buyer withdrew at the very price it now orders at, which
   * this agent hears of nowhere else. A thread that can't be read keeps its place until it lapses.
   */
  async function freeWithdrawnThread(
    sale: ServiceOrder,
    at: { item: string; units: number; price: bigint },
  ) {
    const now = systemClock()
    const same = (await kept()).quoted.filter(
      (q) =>
        q.orderId !== sale.orderId &&
        q.item === at.item &&
        !q.accepted &&
        q.until > now &&
        q.sale?.units === at.units &&
        q.sale.price === at.price,
    )
    for (const { orderId } of same.slice(-THREADS_READ_MAX)) {
      const read = await readThread(orderId).catch(() => null)
      if (!read || read.problem || read.order.buyer.businessId !== sale.buyer.businessId) continue
      const state = threadStateAt(read.order.thread, now)
      if (state.status === 'closed' && state.why === 'declined' && state.by === 'buyer') {
        await freePlace(orderId)
      }
    }
  }

  async function decline(orderId: string, d: OrderDeclineRequest): Promise<ServiceOrder> {
    const { asSupplier } = context.needSupplier()
    const declined = await carried(
      asSupplier({
        domain,
        path: SANDBOX_PATHS.serviceDecline(orderId),
        body: d,
        read: orderReader,
      }),
    )
    await freePlace(orderId)
    return declined
  }

  /** Declines an order this agent won't quote, and reports the step. */
  async function turnAway(
    sale: ServiceOrder,
    d: Pick<OrderDeclineRequest, 'reason'> & Partial<OrderDeclineRequest>,
    refusal: ReasonCode | null,
    standing: SellerStanding | null,
    onStep?: (step: ServiceSellStep) => void,
  ) {
    const sent: OrderDeclineRequest = {
      reason: d.reason,
      retryAt: d.retryAt ?? null,
      available: d.available ?? null,
      current: d.current ?? null,
    }
    await decline(sale.orderId, sent)
    onStep?.({ step: 'declined', decline: sent, refusal, standing })
  }

  /** The reason a seller's own refusal reaches its buyer as, with the refusal kept when it differs. */
  const refusedAs = (
    refusal: ReasonCode,
  ): { reason: DeclineReason; refusal: ReasonCode | null } => {
    const reason = supplierDeclineReason(refusal)
    return { reason, refusal: reason === refusal ? null : refusal }
  }

  async function sell(sale: ServiceOrder, onStep?: (step: ServiceSellStep) => void): Promise<void> {
    const { asSupplier, signing, supplier } = context.needSupplier()
    if (sale.status === 'requested') {
      // The offer in an order is the buyer's copy, so only a version published here is quoted.
      const offers = await publishedServices()
      // An order of the exact booking a firm quote this agent signed fixes books that quote's price.
      const priceHeld = await firmQuotedVersion(store, sale, {
        published: offers,
        signingKey: signing.address,
        now: systemClock(),
        standing: true,
      })
      const version = publishedOffer(sale, offers) ?? priceHeld?.version ?? null
      if (!version) {
        // A version this folder replaced names the current one, and any other offer is withdrawn.
        const current = offers.find((o) => o.item.name === sale.offer.item.name) ?? null
        const d = current
          ? { reason: 'offer.superseded' as const, current }
          : { reason: 'offer.withdrawn' as const }
        return turnAway(sale, d, null, null, onStep)
      }
      const early = serviceOrderProblem(sale, systemClock())
      if (early) throw new Error(`The order can't be quoted: ${early}`)
      // The mandate in force is read first, so nothing below waits on Avow inside a change.
      const standing = await sellerStanding()
      // Where Avow holds seller's mandates and none for this key, the sale stops here, before a
      // place is taken or anything is signed or sent. The refusal is thrown and the order isn't
      // declined, so it's quoted once an administrator signs a mandate, or lapses.
      mandateToHold(standing)
      // The read can take a while, so the order, the mandate and the quote's expiry are all held
      // to the clock as it reads once the mandate is in hand.
      const now = systemClock()
      const problem = serviceOrderProblem(sale, now)
      if (problem) throw new Error(`The order can't be quoted: ${problem}`)
      // The terms this order builds, which the quote signs and the seller's mandate reads.
      const terms = serviceOfferTerms(version, sale.quantity, sale.builtAt, settlement)
      const facts = saleFacts(terms)
      if (!facts) throw new Error("The order's terms aren't a service's.")
      const counts = { units: facts.units, price: facts.price, deliverBy: facts.deliverBy }
      // A price this agent bargained to and then held is ordered afresh, so the thread its buyer
      // withdrew for it gives its place back first, and the sale takes one.
      if (!publishedOffer(sale, offers)) {
        await freeWithdrawnThread(sale, { item: version.item.name, ...counts })
      }
      // The terms don't carry the offer's capacity, so the supplier's own agent counts against it,
      // and holds the sale to its seller's mandate. The counts, the check and the place they take
      // are one change, so two orders at once can't share the last place or both pass a limit. An
      // order already quoted is checked again and keeps its place either way.
      const name = version.item.name
      // A sale the mandate hands to a person is quoted only on an approval of exactly this sale,
      // read from Avow before the change, and taken by this order inside it, once.
      const content = saleContentOf(terms, version, {
        signingKey: signing.address,
        buyer: sale.buyer.businessId,
      })
      const approval = await approvalFor(standing, content, sale.orderId, terms, now)
      // When the day's places are all taken, the soonest one frees, which the decline suggests.
      let full: bigint | null = null
      try {
        await keep(async (k) => {
          const approvedSale = approval && (await sales.untaken(approval)) ? approval.sale : null
          await holdToMandate(
            store,
            standing,
            { ...heldSale(sale, terms, version), approvedSale },
            now,
          )
          const place: Quoted = {
            orderId: sale.orderId,
            item: name,
            at: now,
            until: sale.builtAt + SERVICE_ACCEPT_WITHIN,
            accepted: false,
            hashes: [],
            sale: counts,
          }
          const held = takePlace(k.quoted, place, version.rules.dailyCapacity, now)
          if ('full' in held) {
            full = held.full
            return {}
          }
          // Marked used before the quote is sent, so no second order is quoted on it.
          if (approvedSale && approval) await sales.use(approval, sale.orderId)
          return { quoted: held.quoted }
        })
      } catch (error) {
        if (!(error instanceof SellerMandateRefusal)) throw error
        // The mandate hands the sale to a person, so the order waits on one while they decide.
        if (error.reason === 'approval.human_required' && content) {
          return awaitPerson(sale, content, standing, onStep)
        }
        const as = refusedAs(error.reason)
        return turnAway(sale, { reason: as.reason }, as.refusal, standing, onStep)
      }
      if (full !== null) {
        return turnAway(
          sale,
          { reason: 'capacity.exhausted', retryAt: full },
          null,
          standing,
          onStep,
        )
      }
      const quote = await quoteService({
        order: { ...sale, offer: version },
        buyer: sale.buyer,
        supplier: supplier.profile,
        signingKey: signingRequestKey(signing),
        settlement,
        expiry: agreementEnd(now, sale.expiry, priceHeld?.expiry ?? null),
        // The quote names the mandate it was held to above, so the agreement says which one.
        sellerMandate: namedMandateOf(standing),
      })
      // The quote signs exactly the terms the mandate read, or it goes nowhere.
      if (JSON.stringify(toWire(quote.terms)) !== JSON.stringify(toWire(terms))) {
        throw new Error("The quote's terms aren't the ones the order builds, so it isn't sent.")
      }
      // Kept before it's sent, so the agent knows every agreement it signed when one comes back.
      const signed = quote.agreement.termsHash.toLowerCase() as Hex
      await change(sale.orderId, (q) => ({ ...q, hashes: [...q.hashes, signed] }))
      try {
        await asSupplier({
          domain,
          path: SANDBOX_PATHS.serviceQuote(sale.orderId),
          body: quote,
          read: orderReader,
        })
      } catch (error) {
        // Avow refused the sale under the seller's mandate, which the agent hears and the buyer
        // doesn't. Any other failure is for the caller.
        if (!(error instanceof AvowApiError) || error.status !== 403 || !error.reason) throw error
        const as = refusedAs(error.reason)
        return turnAway(sale, { reason: as.reason }, as.refusal, standing, onStep)
      }
      onStep?.({ step: 'quoted', standing })
      return
    }
    if (sale.status === 'reserved') {
      const { acceptedIn, standing } = await acceptFunded({
        orderId: sale.orderId,
        buyer: sale.buyer,
        quote: sale.quote,
        // The version quoted may have been replaced since, which doesn't stop its acceptance, and a
        // firm quote's version stays acceptable once this agent quoted the order on it.
        offer: await acceptableVersion(sale),
        report: (acceptedIn) =>
          asSupplier({
            domain,
            path: SANDBOX_PATHS.serviceAccepted(sale.orderId),
            body: { acceptedIn },
            read: orderReader,
          }),
      })
      onStep?.({ step: 'accepted', acceptedIn, standing })
    }
  }

  /** The version a funded order books, as `acceptFunded` reads it, or null for none. */
  async function acceptableVersion(sale: ServiceOrder): Promise<ServiceOfferVersion | null> {
    const acceptable = await acceptableServices()
    return (
      publishedOffer(sale, acceptable) ??
      (
        await firmQuotedVersion(store, sale, {
          published: acceptable,
          signingKey: context.needSupplier().signing.address,
          now: systemClock(),
          standing: false,
        })
      )?.version ??
      null
    )
  }

  /**
   * Accepts a funded sale on the buyer's lock, a service order's or a thread order's, and tells
   * Avow. The quote comes from the mailbox, so it has to be one this agent signed. The mandate may
   * have changed, ended or been revoked since the quote, so the sale is held to the newest one again
   * before the acceptance binds the seller, and only when it's the one the agreement names. `offer`
   * is the version the sale books when this folder publishes it or still keeps it as replaced, or
   * null when it withdrew it or never published it, and `move` the thread move it was agreed by.
   */
  async function acceptFunded(o: {
    orderId: string
    buyer: ServiceOrder['buyer']
    quote: ServiceQuote
    offer: ServiceOfferVersion | null
    move?: HeldSale['move']
    report: (acceptedIn: Hex | null) => Promise<unknown>
  }): Promise<{ acceptedIn: Hex | null; standing: SellerStanding }> {
    const signed = (await kept()).quoted.find((q) => q.orderId === o.orderId)
    if (!signed?.hashes.includes(o.quote.agreement.termsHash.toLowerCase() as Hex)) {
      throw new Error("The order's quote isn't one this agent signed, so it isn't accepted.")
    }
    const standing = await sellerStanding()
    holdToNamedMandate(standing, o.quote.agreement.sellerMandate)
    if (standing.state === 'in_force') {
      if (!o.offer) {
        throw new Error(
          "The order is for an offer this business withdrew or hasn't published, so it isn't accepted.",
        )
      }
      // A sale a person approved passes again on the approval its quote used, and on no other.
      const approvedSale = await sales.usedBy(o.orderId)
      const held: HeldSale = {
        orderId: o.orderId,
        terms: o.quote.terms,
        offer: o.offer,
        buyer: o.buyer.businessId,
        signingKey: context.needSupplier().signing.address,
        ...(o.move ? { move: o.move } : {}),
        approvedSale,
      }
      await holdInTurn(store, standing, held, systemClock())
    }
    // Null when an earlier run's acceptance was already on the lock, which Avow reads either way.
    const acceptedIn = await context.accept(o.buyer, o.quote)
    await change(o.orderId, (q) => ({ ...q, accepted: true }))
    await o.report(acceptedIn)
    return { acceptedIn, standing }
  }

  /**
   * The approved sale an order can be quoted on, or null. Avow is read only where the mandate in
   * force hands a sale at this price to a person and the sale is one a person can approve.
   */
  async function approvalFor(
    standing: SellerStanding,
    content: SaleContent | null,
    orderId: string,
    terms: ServiceQuote['terms'],
    now: bigint,
  ) {
    if (!content || standing.state !== 'in_force') return null
    const rule = standing.chain.current.signed.message.approvalRule
    if (!handsToPerson(rule, termsPrice(terms)) || terms.remedies.acceptBy <= now) return null
    return sales.usable(content, orderId, {
      mandate: standing.chain.current.hash,
      acceptBy: terms.remedies.acceptBy,
    })
  }

  /**
   * Keeps an order open while a person decides the one sale it would make, asking once for its
   * buyer and item, and says so once. When the ask ends with no approval, the order is declined,
   * and its buyer hears only what `supplierDeclineReason` gives for the agent's own reason.
   */
  async function awaitPerson(
    sale: ServiceOrder,
    content: SaleContent,
    standing: SellerStanding,
    onStep?: (step: ServiceSellStep) => void,
  ) {
    const wait = await sales.wait(content, sale.orderId)
    if (wait.at === 'waiting') {
      const { asked, link, first } = wait
      onStep?.({ step: 'awaiting_approval', asked, link, first, standing })
      return
    }
    const as = refusedAs(wait.refusal)
    return turnAway(sale, { reason: as.reason }, as.refusal, standing, onStep)
  }

  async function askToApproveSale(order: ServiceOrder): Promise<SaleAskOutcome> {
    const { signing } = context.needSupplier()
    if (order.status !== 'requested') {
      throw new Error('Only a new order can wait on a person to approve its sale.')
    }
    const version = publishedOffer(order, await publishedServices())
    if (!version) {
      throw new Error(
        "The order is for an offer version this folder doesn't publish, so it makes no sale.",
      )
    }
    const standing = await sellerStanding()
    if (standing.state === 'off') {
      return {
        ok: false,
        reason: 'approval_request.kind_unavailable',
        notice: `${SALE_ASKS_UNTAKEN} ${standing.notice}`,
      }
    }
    // Throws where Avow holds seller's mandates and none for the key.
    mandateToHold(standing)
    const now = systemClock()
    const terms = serviceOfferTerms(version, order.quantity, order.builtAt, settlement)
    const content = saleContentOf(terms, version, {
      signingKey: signing.address,
      buyer: order.buyer.businessId,
    })
    if (!content) throw new Error("The order's terms make no sale a person can approve.")
    // Held to every limit first, with no approval, so nobody is asked about a sale past one.
    try {
      await holdInTurn(store, standing, heldSale(order, terms, version), now)
    } catch (error) {
      if (!(error instanceof SellerMandateRefusal) || error.reason !== 'approval.human_required') {
        throw error
      }
      const wait = await sales.wait(content, order.orderId)
      if (wait.at === 'ended') {
        return { ok: false, reason: wait.refusal, notice: saleAskEnded(wait.refusal) }
      }
      if (!wait.asked) {
        const notice = wait.link
          ? `${SALE_ASK_ELSEWHERE} Your person decides it at ${wait.link}`
          : SALE_ASK_ELSEWHERE
        return { ok: false, reason: 'approval_request.already_waiting', notice }
      }
      return { ok: true, asked: wait.asked, askedNow: wait.askedNow }
    }
    throw new RangeError(
      "The seller's mandate doesn't hand this sale to a person, so there's nothing to approve. Quote it with sell.",
    )
  }

  const quotes = async () => (await kept()).quoted

  const listen = (p: Parameters<SandboxServices['listen']>[0] = {}) =>
    listenFor<ServiceOrder, ServiceSellStep>({
      ...p,
      inbox,
      sell,
      rest: restingOn(watched.orders),
    })

  // A thread's moves, built and checked here and signed by the side that makes them.
  let buyerChecks: Promise<SandboxAgent> | null = null
  const threadMoveReader = (json: unknown) => {
    const order = parseThreadOrder(json)
    return order
      ? { ok: true as const, value: order }
      : { ok: false as const, reason: 'message.invalid' as const }
  }
  const buyerAgent = async () => {
    if (onlySells(context.item)) throw new AgentOnlySells()
    buyerChecks ??= sandboxAgent({ store, deployment, session: null, fetch: context.send })
    return buyerChecks
  }
  const checkBuyer = async (o: Parameters<SandboxAgent['checkOrder']>[0]) =>
    (await buyerAgent()).checkOrder(o)

  // A want, which reads the same offers a search and the test sellers give, checks them with the
  // buyer's mandate check and books through `buy`, the one order path.
  const wantDeps: WantDeps = {
    clock: systemClock,
    search: async (input) => (await buyerAgent()).searchOffers(input),
    testSellers: () =>
      sandboxTestSellers({
        ...(o.screenUrl === undefined ? {} : { screenUrl: o.screenUrl }),
        fetch: context.send,
      }),
    check: checkBuyer,
    mandate: async () => (await buyerAgent()).mandate.message,
    ceilings: () => readSetupCeilings(deployment, context.send),
    agentKey: async () => (await buyerAgent()).mandate.message.agentKey,
    preference: () => loadWantPreference(store),
    bargainSecret: () => bargainSecret(store),
    // The folder's mandate is the one the key was put on with, first in its chain.
    beganAsBudget: async () => isSetupBudgetMandate((await buyerAgent()).mandate.message),
    // Read from the folder, since the agent's own mandate is the newest, which may have replaced it.
    beganAsOneBooking: async () => {
      const item = await loadAgentItem(store)
      return item !== null && isSetupBookingMandate(item.mandate.message)
    },
    // The keychain holds the key to the end its first mandate set, which the folder keeps.
    keyEnds: async () => {
      const item = await loadAgentItem(store)
      return (item?.mandate ?? (await buyerAgent()).mandate).message.expiry
    },
  }
  const findForWant = (w: Want) => chooseForWant(wantDeps, w)
  const reportWant = wantReporter({
    baseUrl: deployment.apiUrl,
    key: agentRequestKey(context.agentKey),
    domain,
    fetch: context.send,
  })
  const reportChoice: SandboxServices['reportChoice'] = (w, choice, setup) => {
    const trace = reportWant(wantReport(random(16).slice(2), w, choice, setup))
    if (trace && choice.kind === 'needs_approval' && choice.lift.request) {
      void keepWantChange(store, trace.wantId, choice.lift.request)
    }
    return trace
  }

  // The auction calls load this module themselves, so they're reached once a tender is asked for.
  let auctionsHere: Promise<SandboxAuctions> | undefined
  const auctions = () =>
    (auctionsHere ??= import('./auctions.js').then((m) => m.sandboxAuctions(o)))

  // One want's tender at a time from a folder: the record is read, the notice posted and the
  // record kept under the folder's buying lock, and the record is kept before anything is signed.
  const tenderForWant = (
    w: Want,
    intent: Omit<BuyingIntent, 'words' | 'asked'> = {},
  ): Promise<WantTenderStarted | null> =>
    whileSending(store, async () => {
      if (w.seller !== undefined) {
        throw new RangeError(
          'A tender asks several sellers to bid, and this want names one. Leave the tender out to buy from that seller, or the seller out to run a tender. Nothing was posted.',
        )
      }
      const earlier = await loadWantTenderRecord(store)
      if (earlier && !sameWant(earlier.want, w)) {
        const which = isPosted(earlier)
          ? `is still open as ${earlier.noticeHash}`
          : 'was being posted'
        throw new Error(
          `A tender for an earlier want, ${quotedText(earlier.want.what)}, ${which}. Carry it on to its end first, by asking for the same want again. ${STUCK_TENDER_WORDS} Nothing was posted.`,
        )
      }
      if (earlier && isPosted(earlier)) return { tender: earlier, carried: true }
      const calls = await auctions()
      if (earlier) {
        // A run stopped between posting and keeping what it posted: the notice the folder kept
        // for this want is sent again unchanged, which Avow answers with the one it holds.
        const kept = noticePostedFor(earlier, await calls.auctions())
        if (kept) {
          const again = await calls.postAgain(kept.noticeHash)
          return { tender: await keepPosted(earlier, again), carried: true }
        }
      }
      // A want already bought runs no tender. One this folder posted before is carried on above.
      await intents.before({ words: w.what, quantity: w.quantity }, { ...intent, ...saidOf(w) })
      const plan = await planWantTender(wantDeps, w)
      if (!plan) {
        if (earlier) await saveWantTender(store, null)
        return null
      }
      const posting: PostingWantTender = {
        want: w,
        item: plan.item,
        invited: plan.invited.map(inviteeOf),
        startedAt: systemClock(),
      }
      await saveWantTender(store, posting)
      let posted: KeptAuction
      try {
        posted = await calls.postTender(wantTenderDraft(plan, w))
      } catch (error) {
        // A notice Avow refused outright was forgotten, so nothing waits to be found again.
        if (!(error instanceof AvowApiError) || error.definite) await saveWantTender(store, null)
        throw error
      }
      return { tender: await keepPosted(posting, posted), carried: false }
    })
  async function keepPosted(posting: PostingWantTender, posted: KeptAuction) {
    const tender: KeptWantTender = {
      ...posting,
      noticeHash: posted.noticeHash,
      closesAt: posted.notice.notice.message.closesAt,
    }
    await saveWantTender(store, tender)
    return tender
  }
  /**
   * Has the seller hold the price its open counter-offer names and asks the administrator about
   * exactly that booking, before the agent accepts. The price is the seller's own, so the ask names
   * neither the budget nor any limit. The thread is withdrawn once the price is held, so the sale
   * is one attempt of the same purchase and takes one place in the seller's day.
   */
  const holdCounter =
    (
      choice: Extract<WantChoice, { kind: 'bargain' }>,
      w: Want,
      claim?: OrderClaim,
      signal?: AbortSignal,
    ): NonNullable<WantBargainDeps['holdForPerson']> =>
    async ({ orderId, thread }) => {
      const builtAt = systemClock()
      const state = threadStateAt(thread, builtAt)
      if (state.status !== 'open' || state.head.expiry <= builtAt + HOLD_LEAVES) return null
      const { quantity, unitPrice, leadTime } = state.head
      const offer = proposedVersion(thread.base, state.head)
      const checked = await checkBuyer({ offer, quantity, builtAt, forPerson: true })
      if (!checked.passes || !checked.needsAdministrator) return null
      const purchase = await intents.idOf(orderId)
      let ended = false
      const asked = await held(BARGAIN_HOLD_WAIT_MS)
        .ask(
          {
            offer: thread.base,
            quantity,
            terms: { unitPrice, leadTime },
            builtAt,
            chosen: wantChosenWords(choice, w),
            ...(w.offsetMinutes === undefined ? {} : { offsetMinutes: w.offsetMinutes }),
            fits: (terms) => bookingRequestMismatch(wantRequest(w), terms) === null,
            onHeld: async () => {
              await endThread(orderId)
              ended = true
              // The want isn't out as this thread any more, so the approved booking's order takes it.
              await claim?.refused(orderId)
            },
            // The want is out as the thread until that ends, so it's checked only from then on.
            ...(claim
              ? {
                  claim: {
                    ...claim,
                    check: async () => {
                      if (ended) await claim.check()
                    },
                  },
                }
              : {}),
          },
          purchase === null ? saidOf(w) : { purchase },
          signal ? { signal } : {},
        )
        .catch((error: unknown) => {
          throw ended && !(error instanceof AlreadyBought) ? new BargainEnded(error) : error
        })
      const kept = asked && (await heldBooking(store, asked.request.id))
      if (!kept) return null
      const { bargain: _, ...candidate } = choice.candidate
      const terms = serviceOfferTerms(kept.offer, quantity, builtAt, settlement)
      return {
        asked,
        money: await heldFor(kept),
        choice: {
          ...choice,
          kind: 'book',
          candidate: {
            ...candidate,
            version: kept.offer,
            quote: offerQuote(kept.offer, quantity),
            deliverBy: builtAt + kept.offer.rules.leadTime,
          },
          terms,
          builtAt,
          needsAdministrator: true,
        },
      }
    }

  const bargain: SandboxServices['bargain'] = (choice, w, p = {}) =>
    bargainForWant(
      {
        negotiate: buyingThreads.negotiate,
        counterOffer: moves.counterOffer,
        acceptProposal: moves.acceptProposal,
        withdrawThread: endThread,
        moneyOf: (thread) => threadMoney(whatIsHeld, thread, systemClock()),
        ...(p.holds ? { holdForPerson: holdCounter(choice, w, p.claim, p.signal) } : {}),
        now: systemClock,
        secret: () => bargainSecret(store),
      },
      {
        offer: choice.candidate.version,
        want: w,
        chosen: wantChosenWords(choice, w),
        ...(p.claim ? { claim: p.claim } : {}),
        intent: { ...intentOf(p), ...saidOf(w) },
        ...(p.onThreadStep ? { onStep: p.onThreadStep } : {}),
        ...(p.onMove ? { onMove: p.onMove } : {}),
        ...(p.pollEvery === undefined ? {} : { pollEvery: p.pollEvery }),
        ...(p.signal ? { signal: p.signal } : {}),
      },
    )
  function want(w: Want, p?: WantOptions & { tender?: false }): Promise<WantOutcome>
  function want(w: Want, p: WantOptions): Promise<WantOutcome | WantTendered>
  async function want(w: Want, p: WantOptions = {}): Promise<WantOutcome | WantTendered> {
    const asked = { ...p, ...saidOf(w) }
    if (!p.tender) await intents.before({ words: w.what, quantity: w.quantity }, asked)
    else {
      const started = await tenderForWant(w, intentOf(p))
      if (started) {
        p.onTender?.(started)
        const calls = await auctions()
        const { onThreadStep, pollEvery, signal } = p
        const end = await runWantTender(
          { outcome: calls.outcome, orderAward: calls.orderAward, now: systemClock, sleep: pause },
          store,
          started.tender,
          {
            ...(onThreadStep ? { onStep: onThreadStep } : {}),
            ...(pollEvery === undefined ? {} : { pollEvery }),
            ...(signal ? { signal } : {}),
          },
        )
        return { kind: 'tendered', tender: started.tender, end }
      }
    }
    const choice = await findForWant(w)
    const trace = reportChoice(w, choice, p.setup)
    try {
      return await carryOut(w, choice, trace, asked)
    } finally {
      await trace?.sent()
    }
  }

  /** Books or bargains for what a want chose, and names the commitment in its report. */
  async function carryOut(
    w: Want,
    choice: WantChoice,
    trace: WantTrace | null,
    p: WantOptions & BuyingIntent,
  ): Promise<WantOutcome> {
    if (choice.kind === 'bargain') {
      p.onChoice?.(choice)
      const { onMove, onThreadStep, pollEvery, signal } = p
      const outcome = await bargain(choice, w, {
        ...(p.claim ? { claim: p.claim('thread') } : {}),
        ...intentOf(p),
        holds: true,
        ...(onMove ? { onMove } : {}),
        onThreadStep: (step) => {
          if (step.step === 'opened') trace?.followed(commitmentOfThread(step.order))
          onThreadStep?.(step)
        },
        ...(pollEvery === undefined ? {} : { pollEvery }),
        ...(signal ? { signal } : {}),
      })
      if (heldForPerson(outcome)) {
        const { choice: booked, asked } = outcome
        const { onStep } = p
        const decided = await held().carryOn(asked.request.id, {
          onStep: (step) => {
            if (step.step === 'ordered') {
              trace?.followed({ commitmentId: step.order.commitmentId })
            }
            onStep?.(step)
          },
          ...(pollEvery === undefined ? {} : { pollEvery }),
          ...(signal ? { signal } : {}),
        })
        if (decided.kind === 'ordered') {
          const { outcome: bought, asked: approved } = decided
          return { kind: 'booked', choice: booked, outcome: bought, approved }
        }
        return { kind: 'unapproved', choice: booked, asked: decided.asked, money: decided.money }
      }
      return { kind: 'bargained', choice, outcome }
    }
    if (choice.kind !== 'book') return choice
    p.onChoice?.(choice)
    const { onStep, pollEvery, signal } = p
    const booking = {
      offer: choice.candidate.version,
      quantity: w.quantity,
      builtAt: choice.builtAt,
      chosen: wantChosenWords(choice, w),
      ...(p.claim ? { claim: p.claim('order') } : {}),
      ...intentOf(p),
      onStep: (step: ServiceBuyStep) => {
        if (step.step === 'ordered') trace?.followed({ commitmentId: step.order.commitmentId })
        onStep?.(step)
      },
      ...(pollEvery === undefined ? {} : { pollEvery }),
      ...(signal ? { signal } : {}),
    }
    if (choice.needsAdministrator) {
      const { offsetMinutes } = w
      const decided = await buyAtHeldPrice({
        ...booking,
        ...(offsetMinutes === undefined ? {} : { offsetMinutes }),
      })
      if (decided.kind === 'unapproved') return { ...decided, choice }
      if (decided.kind === 'ordered') {
        const { outcome, asked: approved } = decided
        return { kind: 'booked', choice, outcome, approved }
      }
    }
    return { kind: 'booked', choice, outcome: await buy(booking) }
  }
  const moves = threadMoves({
    businessId: business.businessId,
    readThread,
    sendAsBuyer: (orderId, move) =>
      asAgent({
        domain,
        path: SANDBOX_PATHS.threadMove(orderId),
        body: move,
        read: threadMoveReader,
      }),
    sendAsSupplier: (orderId, move) =>
      context.needSupplier().asSupplier({
        domain,
        path: SANDBOX_PATHS.threadMove(orderId),
        body: move,
        read: threadMoveReader,
      }),
    agentKey: context.agentKey,
    supplier: () => {
      const { signing, supplier } = context.needSupplier()
      return { signing, profile: supplier.profile }
    },
    settlement,
    published: publishedServices,
    awarded: async (order) => (await awardedVersion(order)) !== null,
    checkBuyer,
    sellerStanding,
    // A supplier's counter-offer or acceptance signs an agreement, so like a quote it's held to
    // the seller's mandate and takes a place in the item's capacity for the day, in one change.
    holdSale: async (standing, sale) => {
      const now = systemClock()
      const offer = proposedVersion(sale.thread.base, sale.proposal)
      const terms = proposalTerms(sale.thread.base, sale.proposal, sale.thread.settlement)
      const facts = saleFacts(terms)
      if (!facts) throw new Error("The thread's terms aren't a service's.")
      let full: bigint | null = null
      let before: Quoted | null = null
      await keep(async (k) => {
        await holdToMandate(
          store,
          standing,
          {
            orderId: sale.orderId,
            terms,
            offer,
            buyer: sale.buyer,
            signingKey: sale.signingKey,
            move: { thread: sale.thread, proposal: sale.proposal },
          },
          now,
        )
        const place: Quoted = {
          orderId: sale.orderId,
          item: offer.item.name,
          at: now,
          until: sale.proposal.builtAt + SERVICE_ACCEPT_WITHIN,
          accepted: false,
          hashes: [],
          sale: { units: facts.units, price: facts.price, deliverBy: facts.deliverBy },
        }
        const held = takePlace(k.quoted, place, offer.rules.dailyCapacity, now)
        if ('full' in held) {
          full = held.full
          return {}
        }
        before = k.quoted.find((q) => q.orderId === sale.orderId) ?? null
        return { quoted: held.quoted }
      })
      // Both are set inside the change, which the compiler can't follow.
      const taken = full as bigint | null
      const prior = before as Quoted | null
      if (taken !== null) return { full: taken }
      // A move that never reached Avow puts back the place the order held before it, or none.
      const undo = () =>
        keep((k) => ({
          quoted: prior
            ? k.quoted.map((q) => (q.orderId === sale.orderId ? prior : q))
            : k.quoted.filter((q) => q.orderId !== sale.orderId),
        }))
      return { undo }
    },
    signedTerms: (orderId, hash) =>
      change(orderId, (q) => ({ ...q, hashes: [...q.hashes, hash.toLowerCase() as Hex] })),
    freePlace,
    now: systemClock,
  })

  /**
   * The clearing version an award of this folder's own auction lets a thread order through on, or
   * null, read as the auction's poster with the folder's signing key.
   */
  const awardedVersion = (order: ThreadOrder) =>
    awardedClearing(
      {
        store,
        chainId: deployment.chainId,
        agentKey: context.agentKey.accessKeyAddress,
        acceptable: acceptableServices,
        readNotice: (noticeHash) =>
          context.needSupplier().asSupplier({
            domain,
            path: SANDBOX_PATHS.auctionNotice(noticeHash),
            body: {},
            read: (json) => parseAuctionRead(json, { chainId: deployment.chainId, noticeHash }),
          }),
      },
      order,
    )

  // The buyer's side of a thread order: opening it, and funding it once it's agreed.
  const buyingThreads = threadBuying({
    businessId: business.businessId,
    store,
    domain,
    settlement,
    agentKey: context.agentKey,
    open: (request) =>
      asAgent({ domain, path: SANDBOX_PATHS.threadOrders, body: request, read: threadMoveReader }),
    readThread,
    checkBuyer,
    held: async (commitmentId) => (await context.held(commitmentId)) !== null,
    whatIsHeld,
    intents,
    reserve,
    reportReserved: (orderId, of) =>
      reportFunded(context, {
        ...of,
        path: SANDBOX_PATHS.threadReserved(orderId),
        read: threadMoveReader,
      }),
    now: systemClock,
  })

  // The seller's side of a thread order: answering the buyer, and accepting once it's funded.
  /** The thread inbox, which a sandbox that carries no thread orders holds nothing in. */
  async function threadInbox(): Promise<ThreadOrder[]> {
    const { asSupplier } = context.needSupplier()
    return asSupplier({
      domain,
      path: SANDBOX_PATHS.threadInbox,
      body: {},
      read: (json) => {
        const read = parseThreadInbox(json)
        return read ? { ok: true, value: read.orders } : { ok: false, reason: 'message.invalid' }
      },
      ...seenAt(watched.threads),
    }).catch((error: unknown) => {
      if (routeAbsent(error)) return []
      throw error
    })
  }

  const sellingThreads = threadSelling({
    counterOffer: moves.counterOffer,
    acceptProposal: moves.acceptProposal,
    declineThread: (orderId, decline) => moves.declineThread(orderId, decline),
    sellerStanding,
    // A funded thread is accepted as a funded service order is, on the version its agreement
    // books, which counts only when the thread's base is an offer this folder publishes, or
    // replaced after the thread was agreed.
    acceptFunded: async (order, agreed) => {
      const base = order.thread.base
      const publishes =
        publishedOffer({ offer: base }, await acceptableServices()) ?? (await awardedVersion(order))
      return acceptFunded({
        orderId: order.orderId,
        buyer: order.buyer,
        quote: agreed.quote,
        offer: publishes ? proposedVersion(base, agreed.proposal) : null,
        move: { thread: order.thread, proposal: agreed.proposal },
        report: (acceptedIn) =>
          context.needSupplier().asSupplier({
            domain,
            path: SANDBOX_PATHS.threadAccepted(order.orderId),
            body: { acceptedIn },
            read: threadMoveReader,
          }),
      })
    },
    now: systemClock,
  })

  /** The firm quote asks waiting on the business, which a sandbox that carries none holds nothing in. */
  async function firmQuoteInbox(): Promise<FirmQuoteAskStanding[]> {
    const { asSupplier } = context.needSupplier()
    return asSupplier({
      domain,
      path: SANDBOX_PATHS.firmQuoteInbox,
      body: {},
      read: (json) => {
        const read = firmQuoteInboxJson.safeParse(json)
        return read.success
          ? { ok: true, value: read.data.asks }
          : { ok: false, reason: 'message.invalid' }
      },
      ...seenAt(watched.asks),
    }).catch((error: unknown) => {
      if (routeAbsent(error)) return []
      throw error
    })
  }

  /** The policy with the accept-at price the folder keeps for the item, where none was given. */
  const policyFor = async (item: string, policy: BargainPolicy = {}): Promise<BargainPolicy> => {
    if (policy.acceptAt !== undefined) return policy
    const kept = await keptAcceptAt(store, item)
    return kept === undefined ? policy : { ...policy, keptAcceptAt: kept }
  }

  const sellThread: SandboxServices['sellThread'] = async (order, onStep, policy) =>
    // Only a proposal is answered by the price, so a funded thread is accepted without reading it.
    sellingThreads.sellThread(
      order,
      onStep,
      order.status === 'open' ? await policyFor(order.thread.base.item.name, policy) : policy,
    )

  const sellFirmQuote = async (ask: FirmQuoteAskStanding, given: BargainPolicy = {}) => {
    // An agent that answers no firm quote reads nothing for one.
    const policy =
      given.firmQuotes === true ? await policyFor(ask.ask.offer.item.name, given) : given
    const { asSupplier, signing } = context.needSupplier()
    return answerFirmQuote(
      {
        businessId: business.businessId,
        published: publishedServices,
        sellerStanding,
        signing,
        settlement,
        factory: { chainId: deployment.chainId, verifyingContract: deployment.factory },
        // Held to the mandate under a name no order has, so the check counts every sale the
        // folder quoted and records none.
        checkSale: (standing, sale) =>
          holdInTurn(
            store,
            standing,
            {
              orderId: `firm-quote-${sale.askId}`,
              terms: sale.terms,
              offer: sale.offer,
              buyer: sale.buyer,
              signingKey: signing.address,
            },
            systemClock(),
          ),
        answer: async (id, body) => {
          await asSupplier({
            domain,
            path: SANDBOX_PATHS.firmQuoteAnswer(id),
            body,
            read: (json) => ({ ok: true, value: json }),
          })
        },
        keep: (quote, offer) => keepFirmQuote(store, quote, offer, systemClock()),
        now: systemClock,
      },
      ask,
      policy,
    )
  }

  /** What an opt-in is signed and sent with, for the business's own lock and signing key. */
  function optInDeps(): FirmQuoteOptInDeps {
    const { asSupplier, signing } = context.needSupplier()
    return {
      businessId: business.businessId,
      store,
      signing,
      domain,
      post: (optIn) =>
        asSupplier({
          domain,
          path: SANDBOX_PATHS.firmQuoteOptIn,
          body: { optIn },
          read: (json) => {
            const read = firmQuoteOptInStandingJson.safeParse(json)
            return read.success
              ? { ok: true, value: read.data }
              : { ok: false, reason: 'message.invalid' }
          },
        }).catch((error: unknown) => {
          if (routeAbsent(error)) return null
          throw error
        }),
      now: systemClock,
    }
  }

  const answerFirmQuotes = (answers: boolean) => sendFirmQuoteOptIn(optInDeps(), answers)

  /** Reads the firm quote inbox every few seconds and answers each ask, until the signal stops it. */
  async function listenFirmQuotes(
    p: Parameters<SandboxServices['listenThreads']>[0] & { policy: BargainPolicy },
  ): Promise<void> {
    const rest = restingOn(watched.asks)
    for (;;) {
      if (p.signal?.aborted) return
      const asks = await firmQuoteInbox().catch(() => [])
      for (const ask of asks) {
        if (p.signal?.aborted) return
        await sellFirmQuote(ask, p.policy).then(
          (step) => p.onFirmQuote?.(ask, step),
          (error: unknown) => p.onFirmQuoteError?.(ask, error),
        )
      }
      await rest(p.every ?? 5000, p.signal).catch(() => {})
    }
  }

  const listenThreads = async (p: Parameters<SandboxServices['listenThreads']>[0] = {}) => {
    const {
      policy,
      onFirmQuote: _told,
      onFirmQuoteError: _failed,
      onFirmQuoteOptIn: _optedIn,
      ...rest
    } = p
    // Avow's opt-in follows the agent's own switch: on when the policy answers firm quotes, and
    // withdrawn when it doesn't and this folder sent one. A failure is reported and listening goes on,
    // since an ask reaches the agent only while Avow keeps an opt-in that says it answers.
    await syncFirmQuoteOptIn(store, optInDeps, policy ?? {}).then(
      (step) => p.onFirmQuoteOptIn?.({ step }),
      (error: unknown) => p.onFirmQuoteOptIn?.({ error }),
    )
    const threads = listenFor<ThreadOrder, ThreadSellStep>({
      ...rest,
      inbox: threadInbox,
      rest: restingOn(watched.threads),
      sell: (order, onStep) => sellThread(order, onStep, policy),
    })
    // A seller that never opted in reads no firm quote ask, and so answers none.
    if (policy?.firmQuotes !== true) return threads
    await Promise.all([threads, listenFirmQuotes({ ...p, policy })])
  }

  async function orderUnderAward(
    o: Parameters<SandboxServices['orderUnderAward']>[0],
  ): Promise<AwardOrderSeen> {
    const { award, awardHash, offer, chosen, ...seeing } = o
    // The words of the want this folder ran a tender for, so asking for it again finds this order.
    const tender = await loadWantTenderRecord(store)
    const said =
      tender && isPosted(tender) && tender.noticeHash === award.noticeHash.toLowerCase()
        ? saidOf(tender.want)
        : {}
    const { orderId, opened } = await buyingThreads.openAwarded({
      award,
      awardHash,
      offer,
      said,
      ...(chosen === undefined ? {} : { chosen }),
    })
    if (opened) o.onStep?.({ step: 'opened', order: opened })
    const mandate = (await buyerAgent()).mandate.message
    const facts = { authorized: mandateLimitsOf(mandate), agentKey: mandate.agentKey }
    const seeingNow = (await buyingThreads.threads()).some((r) => r.orderId === orderId)
    if (!seeingNow) {
      const { order, problem } = await readThread(orderId)
      if (problem) {
        throw new ThreadCopyRefusal(
          problem,
          "Avow's copy of the order under the award doesn't replay",
        )
      }
      return { orderId, outcome: null, order, ...facts }
    }
    const outcome = await buyingThreads.seeThread(orderId, seeing)
    return { orderId, outcome, order: outcome.order, ...facts }
  }

  /** A decline ends the thread, so a buyer's withdrawal also forgets the thread it kept. */
  const declineThread: SandboxServices['declineThread'] = async (orderId, decline) => {
    const declined = await moves.declineThread(orderId, decline)
    if (declined.buyer.businessId === business.businessId) await buyingThreads.forget(orderId)
    return declined
  }

  /** Ends a thread as its buyer, as the agent's own step, and leaves its purchase as it is. */
  async function endThread(orderId: string): Promise<ThreadOrder | null> {
    const kept = (await buyingThreads.threads()).some((r) => r.orderId === orderId)
    if (!kept) {
      let read: ReadThread
      try {
        read = await readThread(orderId)
      } catch (error) {
        if (error instanceof AvowApiError && error.status === 404) return null
        throw error
      }
      if (read.order.buyer.businessId !== business.businessId) return null
    }
    return declineThread(orderId, null)
  }

  const withdrawThread: SandboxServices['withdrawThread'] = async (orderId) => {
    const threadOf = async () =>
      (await buyingThreads.threads()).find((r) => r.orderId === orderId) ?? null
    // A service order's drop is `withdrawOrder`'s to keep, before anything is read from Avow.
    if (!(await threadOf()) && (await standsFor(orderId)).mine) return null
    return dropping(
      async () => {
        const mine = await threadOf()
        if (!mine) return { orderId, kept: null }
        const { commitmentId } = mine.proposal.move
        const letGo = () => buyingThreads.forget(orderId)
        return { orderId, kept: { commitmentId, acceptBy: systemClock() + DROP_WAITS, letGo } }
      },
      async (id) => {
        const withdrawn = await endThread(id)
        if (!withdrawn) return null
        const money = await threadMoney(whatIsHeld, withdrawn.thread, systemClock())
        const { commitmentId } = withdrawn.thread.moves[0]?.move ?? {}
        if (isOver(money) && commitmentId) {
          await asks.over(commitmentId)
          await intents.over(commitmentId)
        }
        return { ...withdrawn, money }
      },
    )
  }

  return {
    businessId: business.businessId,
    sells,
    signingKey,
    // Each draft publishes as its own kind, which the overloads say and the implementation keeps.
    publish: publish as SandboxServices['publish'],
    sellerStanding,
    askToSell,
    keptSellAsk,
    takeWaitedOrders,
    termsToSell,
    awaitSellRequest,
    askToApproveSale,
    published,
    withdraw,
    listWithAvow,
    withdrawFromAvow,
    listedWithAvow,
    order,
    unfinished,
    read,
    purchaseOf,
    checkWant: (w, intent = {}) =>
      intents.before({ words: w.what, quantity: w.quantity }, { ...intent, ...saidOf(w) }),
    purchaseId: intents.idOf,
    purchaseAt: intents.standing,
    buy,
    buyAtHeldPrice,
    orderAtHeldPrice,
    carryHeldPrice: (requestId, see) => held().carryOn(requestId, see),
    heldPriceBooking: (requestId) => heldBooking(store, requestId),
    withdrawOrder,
    heldFor,
    heldForRequest,
    findForWant,
    tenderForWant,
    reportWant,
    reportChoice,
    bargain,
    want,
    readThread,
    counterOffer: moves.counterOffer,
    acceptProposal: moves.acceptProposal,
    declineThread,
    negotiate: buyingThreads.negotiate,
    orderUnderAward,
    openThread: buyingThreads.openThread,
    threads: buyingThreads.threads,
    withdrawThread,
    inbox,
    decline,
    quotes,
    sell,
    report: (request) =>
      reportOnOrder(
        {
          store,
          businessId: business.businessId,
          read,
          reporting: context.reporting,
        },
        request,
      ),
    listen,
    threadInbox,
    sellThread,
    setAcceptAt: (item, price) => keepAcceptAt(store, item, price),
    keptAcceptAts: () => keptAcceptAts(store),
    listenThreads,
    firmQuoteInbox,
    untilNews,
    sellFirmQuote,
    answerFirmQuotes,
  }
}
