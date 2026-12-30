import { type Address, getAddress, type Hex } from 'viem'
import { z } from 'zod'
import {
  AGENT_SESSION_EVENT_SCHEMAS,
  AGENT_SESSION_EVENT_TYPES,
  type AgentSessionEvent,
} from './agent-session.js'
import { formatPeriod, formatUsd, formatUtc } from './amount-words.js'
import { isApiAudience } from './api-request.js'
import { isApprovalRequestId } from './approval-request.js'
import { BUSINESS_ID } from './fields.js'
import { JOB_EVENT_SCHEMAS, JOB_EVENT_TYPES, type JobEvent } from './job-session.js'
import { address, businessIdJson, bytes32, u64, u256 } from './json-fields.js'
import { PRICE_LIMIT_ENFORCED_BY } from './mandate.js'
import { isTestnetChain } from './networks.js'
import { describeReason, type ReasonCode } from './reasons.js'
import type { CommitmentReference } from './references.js'
import { commitmentReferenceJson } from './references.js'
import {
  AGENT_SOURCES,
  type AgentSource,
  agentSourceJson,
  REFUSAL_LAYERS,
  type RefusalLayer,
  reasonCodeJson,
  runJson,
} from './session-fields.js'
import { isWantId } from './want-id.js'
import type { Parsed } from './wire.js'

export { formatPeriod, formatUsd, formatUtc }

/**
 * Avow's sandbox on testnet. A developer's machine registers a sandbox business, which Avow pays
 * in test dollars, and reports what the business's agent does to a session. A screen at the
 * session's link shows each event as it arrives, relayed through Avow's API.
 */

/** A session id: 16 random bytes as 32 lower-case hex characters, which no one can guess. */
const SESSION_ID = /^[0-9a-f]{32}$/

/** Whether text is a session id, the only form a session's path and link carry. */
export const isSessionId = (text: string): boolean => SESSION_ID.test(text)

/** A new session id from the platform's random source. */
export function newSessionId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}

/** Where a sandbox business and a sandbox supplier register, and where a session's events go. */
/**
 * The id Avow gives a sandbox business, made from its account: `sandbox-` and the account's
 * address in lowercase hex. So an agent that knows the id knows the account, and from the factory
 * the lock, with nothing to look up.
 */
export const sandboxBusinessId = (account: Address) => `sandbox-${account.slice(2).toLowerCase()}`

/** The account a sandbox business id was made from, or null when it isn't one. */
export function accountOfSandboxId(businessId: string): Address | null {
  const match = /^sandbox-([0-9a-f]{40})$/.exec(businessId.trim())
  return match ? getAddress(`0x${match[1]}`) : null
}

const mailboxOrderId = (orderId: string) => {
  if (!/^[0-9a-f]{32}$/.test(orderId)) throw new RangeError(`${orderId} isn't an order id`)
  return orderId
}

const approvalRequestId = (id: string) => {
  if (!isApprovalRequestId(id)) throw new RangeError(`${id} isn't a request id`)
  return id
}

const signingKeyInPath = (signingKey: string) => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(signingKey)) {
    throw new RangeError(`${signingKey} isn't a signing key`)
  }
  return signingKey.toLowerCase()
}

export const SANDBOX_PATHS = {
  businesses: '/v1/sandbox/businesses',
  suppliers: '/v1/sandbox/suppliers',
  /** The profile Avow registered for a sandbox business, which anyone may read. */
  supplier: (businessId: string) => {
    if (!BUSINESS_ID.test(businessId)) {
      throw new RangeError(`${businessId} isn't a business id`)
    }
    return `/v1/sandbox/suppliers/${businessId}`
  },
  /**
   * Where an agent searches the directory of offers, signed by its key under its business's lock,
   * with an `OfferSearch`. Avow answers with an `OfferSearchResult` and records nothing, and the
   * answer grants nothing, since booking an offer checks the agent's mandate, its funds and the
   * seller again.
   *
   * Avow refuses a request out of form as `request.invalid`, a key that isn't an enrolled agent of
   * the lock's business as `request.signer_unknown`, a revoked agent as `agent.revoked` and a
   * revoked mandate as `mandate.revoked`. A body that doesn't parse as an `OfferSearch` is
   * `message.invalid`. A deployment that holds no seller's mandates can't check a listing again,
   * so it answers `offer.listing_unavailable` with status 409. While a change of the agent's
   * mandate is pending, until every approval given under the mandates before it has expired,
   * booking refuses every offer, so the search answers `mandate.change_pending` with status 409.
   *
   * A listing shows only while its supplier is a sandbox business in the agent's own environment,
   * other than the agent's own, whose registered signing key listed it. It has to fit the search by
   * `offerFits` at Avow's clock, which holds it to the kind of offer the search names, if any, and
   * finds a job only in a search for one unit. Its seller's newest mandate has to let the seller
   * offer it then by `sellerOfferProblem`, and `checkMandate` has to approve the terms it builds
   * for the search's quantity, under its own category, under the agent's current mandate and what
   * its lock holds. A refusal of the mandate check that an administrator can lift puts it among the
   * offers needing approval instead, and any other leaves it out. A seller whose newest mandate
   * won't deal with the agent's business, by `counterpartyAllowed`, is left out too, and the answer
   * says nothing of why a seller is missing. The search doesn't read what a booking alone settles,
   * which is what Avow approved within each payment limit's period, how the lock stands toward the
   * supplier, and the agent's key on chain, with its expiry and daily limit.
   */
  offerSearch: '/v1/sandbox/offers/search',
  /**
   * Where a selling agent lists an offer version with Avow, a service's or a job's, as an
   * `OfferListingRequest`, signed by its signing key under its business's lock. Avow answers with
   * the `OfferListing` it holds, and the version becomes its item's current version, replacing the
   * one held for the item before. Listing the current version again checks it against the newest mandate again, and answers the
   * listing Avow already holds or the refusal, which leaves the listing in place.
   *
   * Avow refuses a request out of form as `request.invalid`, one signed for another chain as
   * `message.wrong_chain`, and one signed under another lock than the business's own as
   * `message.wrong_contract`. A key that isn't the signing key a sandbox business registered is
   * `request.signer_unknown`, and a body that doesn't parse, or a version that names another
   * business as its supplier, is `message.invalid`. A deployment that holds no seller's mandates
   * lists nothing, since every listing is checked against one, and answers
   * `offer.listing_unavailable` with status 409.
   *
   * A version Avow listed before and that has since been replaced is `offer.superseded`, and one
   * withdrawn is `offer.withdrawn`, both with status 409. Then the version is checked with
   * `sellerOfferProblem` against the newest seller's mandate of the key, read as one chain the
   * business account signed. A key with no mandate is `seller_mandate.missing`, a chain that
   * doesn't read as one is refused with the reason `sellerMandateChainProblem` gives, and a
   * version the mandate doesn't allow is refused with the reason `sellerOfferProblem` gives, each
   * with status 403. A job offer priced where the mandate asks a person to decide is
   * `seller_mandate.job_approval_unavailable`, since nothing lets a person approve a job's sale yet.
   * A business that already lists `OFFER_LISTINGS_MAX` items and lists a new one is
   * `offer.listings_full`, with status 409. When Avow can't read its records or the chain it
   * answers `service.unavailable` and lists nothing.
   */
  offerListings: '/v1/sandbox/offers/listings',
  /**
   * Where a selling agent reads every current listing of its business, oldest first, as
   * `OfferListings`, with an empty object as an `OfferListingsRequest` signed the same way. A
   * business with none answers an empty list.
   */
  offerListingsMine: '/v1/sandbox/offers/listings/mine',
  /**
   * Where a selling agent withdraws an item's current version from the directory, as an
   * `OfferWithdrawalRequest` signed the same way, and Avow answers with an `OfferWithdrawal`.
   * Withdrawing needs no seller's mandate, since it only takes an offer away. The item lists
   * nothing until a new version of it is listed. When a business registers a new signing key,
   * Avow ends every current listing of the old one as withdrawn. A version Avow holds for the
   * business but that isn't current is `offer.superseded` or `offer.withdrawn`, with status 409,
   * and an id Avow holds no listing of for the business is `offer.unknown`, with status 404.
   */
  offerWithdrawals: '/v1/sandbox/offers/withdrawals',
  /** Where an agent asks a business for authority, and asks again to hear the answer. */
  agentRequests: '/v1/sandbox/agent-requests',
  /**
   * Where an agent asks before it knows its business, signed under the factory, and asks again to
   * hear whether an approval bound it to one.
   */
  openAgentRequests: '/v1/sandbox/agent-requests/open',
  /**
   * Where an agent starts a setup, signed by its own key under the factory, with a `SetupAsk`.
   * Avow answers with the `ApprovalRequest`, of the kind `setup`. Asking the same again while it
   * waits answers the same request. A different ask while one waits is refused as
   * `approval_request.already_waiting`, naming the waiting one, which the agent cancels first, so a
   * person never approves a proposal the agent has since changed. A key that already holds
   * authority, or a selling key the business can't take, is refused, and an agent asks at most
   * `APPROVAL_ASKS_PER_DAY` setups in `APPROVAL_ASK_WINDOW`.
   */
  setupRequests: '/v1/sandbox/setup-requests',
  /**
   * Where anyone reads the most a setup may propose or approve on this deployment, with a plain
   * GET and no signature, as `SetupCeilings` in the form `setupCeilingsJson` reads. Reading it
   * grants nothing, and an agent's SDK reads it to refuse a proposal over them before sending it.
   * A deployment from before ceilings answers that it has no such route.
   */
  setupCeilings: '/v1/sandbox/setup-ceilings',
  /**
   * Where anyone reads which choices a setup's booking may offer on this deployment, with a plain
   * GET and no signature, in the form `setupChoicesJson` reads. An agent's SDK offers a budget
   * beside a booking only where this says `budget: true`. A deployment from before budgets answers
   * that it has no such route, which reads as no budgets, so a setup there is offered as Allow
   * once alone.
   */
  setupChoices: '/v1/sandbox/setup-choices',
  /**
   * Where the same key reads its setup, signed the same way with an empty object, as an
   * `ApprovalRequest`. Reading a setup whose approval waits on its transaction carries it on, so
   * an agent that keeps reading finishes a setup the page left part way. Another key's setup is
   * answered as unknown.
   */
  setupRequest: (id: string) => `/v1/sandbox/setup-requests/${approvalRequestId(id)}`,
  /**
   * Where the same key cancels its setup while it waits, signed the same way with an empty object.
   * Avow answers with the request, cancelled. A setup already approved can't be cancelled, and
   * cancelling one already cancelled answers it again.
   */
  setupCancel: (id: string) => `/v1/sandbox/setup-requests/${approvalRequestId(id)}/cancel`,
  /**
   * Where the same key reads the approval of the one booking its setup approved, signed the same
   * way with an empty object, as a `SetupBookingAnswer`. It names a `HumanApproval` only once the
   * setup is active and approved a booking, and null otherwise. Holding it grants nothing by
   * itself: Avow's reserve check takes it once, for exactly that booking, within every limit.
   */
  setupBooking: (id: string) => `/v1/sandbox/setup-requests/${approvalRequestId(id)}/booking`,
  /**
   * Where the same key refreshes the one booking its waiting setup approves, signed the same way,
   * with a `SetupBookingRefresh`: the revision it replaces and the booking the seller's fresh firm
   * quote fixes. Avow takes it only while the setup waits within its deadline, at the revision it
   * holds, as `setupBookingRefreshProblem` passes it, and answers with the setup holding the new
   * booking at the next revision. The deadline never moves, and a setup takes at most
   * `SETUP_BOOKING_REFRESHES_MAX` refreshes. A deployment from before refreshes answers that it
   * has no such route, and the SDK then refreshes nothing.
   */
  setupBookingRefresh: (id: string) =>
    `/v1/sandbox/setup-requests/${approvalRequestId(id)}/booking-refresh`,
  /**
   * Where the setup page reads where each option of a setup that offers several bookings stands,
   * with no sign-in, as `SetupOptionsStanding`, just before a tap goes to the passkey. It names the
   * request and grants nothing. A setup with one booking has no options to read.
   */
  setupOptions: (id: string) => `/v1/sandbox/setup-requests/${approvalRequestId(id)}/options`,
  /**
   * Where an agent whose person has no business yet asks a seller once for a firm quote, signed by
   * its own key under the factory, with a `FirmQuoteAsk`. Avow answers with the ask as
   * `FirmQuoteAskStanding`, waiting. It reaches only a seller whose developer opted in to answer
   * these asks, the ask grants nothing, and asking again with the same body answers the same ask.
   */
  firmQuoteAsks: '/v1/sandbox/firm-quotes',
  /** Where the same key reads its ask and the seller's one answer, signed the same way with an empty object. */
  firmQuoteAsk: (id: string) => `/v1/sandbox/firm-quotes/${approvalRequestId(id)}`,
  /**
   * Where the same key withdraws its ask, signed the same way with a `FirmQuoteWithdrawal`, an empty
   * object. The agent withdraws every option its person didn't pick as soon as it reads the pick.
   * Avow answers with the ask as `FirmQuoteAskStanding`, withdrawn. A deployment from before
   * withdrawals has no such route, and the agent then says the ask was left to lapse.
   */
  firmQuoteWithdrawal: (id: string) =>
    `/v1/sandbox/firm-quotes/${approvalRequestId(id)}/withdrawal`,
  /**
   * Where a selling agent reads the firm quote asks waiting on its business, signed by its enrolled
   * key under its lock with an empty object, as `FirmQuoteAskStanding` items.
   */
  firmQuoteInbox: '/v1/sandbox/firm-quote-inbox',
  /**
   * Where a selling agent answers one ask, once, signed by its enrolled key under its lock, with a
   * `FirmQuoteAnswerBody`: a firm quote its signing key signed, or a decline its buyer may hear.
   */
  firmQuoteAnswer: (id: string) => `/v1/sandbox/firm-quote-inbox/${approvalRequestId(id)}`,
  /**
   * Where a selling agent opts in to firm quote asks or out of them, signed by its registered
   * signing key under its lock, with a `FirmQuoteOptIn` the same key signed. Avow keeps the newest and
   * routes asks to the business only while it says the seller answers, and answers with
   * `FirmQuoteOptInStanding`.
   */
  firmQuoteOptIn: '/v1/sandbox/firm-quote-opt-in',
  /** Where the business's console sends the administrator's approval of one agent's request. */
  agentApproval: (agentKey: Address) =>
    `/v1/sandbox/agent-requests/${agentKey.toLowerCase()}/approval`,
  /**
   * Where the business's console sends a mandate that replaces one of its agent's, signed by the
   * business account. Avow answers with the agent's mandates as `AgentMandates`.
   */
  agentMandate: (agentKey: Address) => `/v1/sandbox/agents/${agentKey.toLowerCase()}/mandate`,
  /** Where an agent reads every mandate it has held, the current one first, as `AgentMandates`. */
  agentMandates: '/v1/sandbox/agents/mandates',
  /**
   * Where an agent reads what Avow counts toward its limits now, as an `AgentCountRead` signed by its
   * enrolled key. Avow answers with an `AgentCount`.
   */
  agentCount: '/v1/sandbox/agents/count',
  /**
   * Where an agent reads whether a person has to be asked about a booking since the business bought
   * the same item a moment ago or its person turned it down, as a `SameItemQuery` signed by its
   * enrolled key. Avow answers with a `SameItemAnswer`, which gives a figure or a time only where all
   * of it was the agent's own. An answer that asks counts toward the purchases an agent may open in
   * an hour, and past that limit the read is refused as `purchase.limit_reached`, with status 429. Avow
   * holds the reserve to the same rule whether or not the agent read it here.
   */
  sameItem: '/v1/sandbox/agents/same-item',
  /**
   * Where a key that hands out a slice posts it, or a new version of it, as a signed `Slice`, with
   * a request the slice's issuer signs: the agent's key, or the key of a worker whose own slice is
   * live. Avow answers with the worker's slices as a `WorkerSlicesAnswer`. It takes a first
   * version only when it fits inside its parent's current version, and a new version only when
   * `sliceReplacementProblem` passes against the version it holds as current. It refuses a key it
   * holds a revocation for as `slice.revoked`, a slice that doesn't fit as `slice.widens`, and a
   * version that doesn't replace the current one as `slice.replaces_mismatch`.
   */
  slices: '/v1/sandbox/agents/slices',
  /**
   * Where a worker reads its slices, or a key above it reads them for it, as a `WorkerSlicesRead`
   * naming the worker's key, signed by that key or by the agent's key or a worker key above it.
   * Avow answers with a `WorkerSlicesAnswer`, and a reader trusts the slices only once
   * `sliceChainProblem` reads them as one chain. A key Avow holds no slice for is
   * `slice.key_mismatch`, with status 404.
   */
  workerSlices: '/v1/sandbox/agents/slices/read',
  /**
   * Where the agent's key or a worker key above another posts a signed `SliceRevocation`, with a
   * request the revocation's signer signs. Avow stores it only once `sliceRevocationProblem`
   * passes, and refuses one that doesn't as `slice.signature_invalid`. Posting it again changes
   * nothing. The administrator revokes from the console instead.
   */
  sliceRevocations: '/v1/sandbox/agents/slices/revocations',
  /**
   * Where a business's console is to send a seller's mandate for one selling agent's signing key,
   * as a `SellerMandatePost`. Avow doesn't take this route yet. Anyone may post one, unsigned,
   * since the business account's signature on the mandate is the only authority, and Avow is to
   * check it before it records anything. The key has to be the signing key the business has
   * registered, as it has to be for the read at `sellerMandates`. Avow is to answer with a
   * `SellerMandateReceipt`. Posting the same mandate again before it expires answers the same
   * `mandateHash`, `replaces` and `recordedAt`, and only `current` may differ, since it says
   * whether the mandate is the key's current one when Avow answers.
   *
   * It is to refuse a signing key in the path that isn't an address as `request.invalid`, a body
   * that doesn't parse as `message.invalid`, a mandate of a type or version it doesn't read as
   * `message.schema_unknown`, and a mandate that isn't well formed as `seller_mandate.invalid`. A
   * mandate signed for another chain is `message.wrong_chain`, one that names a business Avow has
   * no record of is `business.unknown`, and one signed under another lock than that business's is
   * `message.wrong_contract`. A mandate that binds another signing key than the path's, or a key
   * the business hasn't registered, is `seller_mandate.key_mismatch`.
   *
   * Then, before it reads whether the mandate was posted before or how it fits the key's chain,
   * Avow is to refuse a mandate for a key whose revocation it holds as `seller_mandate.revoked`,
   * so a mandate posted again after the key was revoked is refused too. A mandate that names
   * another account than the business's, or whose `replaces` doesn't name the mandate the key
   * holds now, or names any when the key holds none, is `seller_mandate.chain_mismatch`. A key
   * whose chain already holds `MAX_MANDATE_CHAIN` mandates takes no more, as
   * `seller_mandate.chain_full`. One past its expiry is `seller_mandate.expired`, posted again or
   * not, and one the business account didn't sign is `seller_mandate.signature_invalid`. When
   * Avow can't read its records or the chain it is to answer `service.unavailable` and record
   * nothing.
   */
  sellerMandate: (signingKey: Address) =>
    `/v1/sandbox/sellers/${signingKeyInPath(signingKey)}/mandate`,
  /**
   * Where a selling agent is to read every seller's mandate its signing key has held, the current
   * one first, as `SellerMandates`, with the revocation of its key when there is one. Avow doesn't
   * take this route yet. Only the agent may ask, with a request its signing key signs under its
   * business's lock, which carries an empty object as a `SellerMandatesRequest`. The answer is to
   * be what Avow holds for the key, and the agent is to trust it only once
   * `sellerMandateChainProblem` reads it as one chain.
   *
   * It is to refuse a request out of form as `request.invalid`, one signed for another chain as
   * `message.wrong_chain`, and one signed under another lock than the business's own as
   * `message.wrong_contract`. A key that isn't a signing key the business registered is
   * `request.signer_unknown`, a body that isn't an empty object is `message.invalid`, and a key
   * that holds no seller's mandate is `seller_mandate.missing`, with status 404. A selling agent
   * reads that as Avow holding seller's mandates and none for its key, so it sells nothing until
   * one is signed. It reads a deployment that doesn't serve this route as one that holds no
   * seller's mandates, and every other 404 as a refusal. When Avow can't read its records it is
   * to answer `service.unavailable`.
   */
  sellerMandates: '/v1/sandbox/sellers/mandates',
  /**
   * Where a business's console is to send the account's revocation of one selling agent's signing
   * key, as a `SellerKeyRevocationPost`, the way it sends a seller's mandate. Avow doesn't take this
   * route yet. Anyone may post one, unsigned, since the business account's signature is the only
   * authority, and its root key or one of its admin keys signs it. Avow is to answer with a
   * `SellerKeyRevocationReceipt`, and posting the same revocation again answers the same receipt.
   *
   * A revocation is for good. Avow is to record no seller's mandate for the key after it, to
   * approve no new reserve for an agreement the key signed, to take no new quote the key signs and
   * to refuse the key wherever a supplier registers one, for any business. The seller's side hears
   * each of those refusals as `seller_mandate.revoked`. A buyer whose reserve is refused for an
   * agreement the key signed is to hear `supplier.not_authorized`, as `buyerFacingReason` gives,
   * and Avow is to keep `seller_mandate.revoked` in the decision's evidence. It stops new approvals
   * and new quotes only. A commitment already made stays in force, and a revocation can't
   * invalidate an approval already issued on-chain, which a lock goes on taking until its own
   * deadline.
   *
   * It is to refuse a signing key in the path that isn't an address as `request.invalid`, a body
   * that doesn't parse or a revocation that isn't well formed as `message.invalid`, a revocation of
   * a type or version it doesn't read as `message.schema_unknown`, and one signed for another chain
   * as `message.wrong_chain`. A revocation that names another signing key than the path's is
   * `seller_mandate.key_mismatch`, one that names a business Avow has no record of is
   * `business.unknown`, one signed under another lock than that business's is
   * `message.wrong_contract`, and one that names another account than the business's is
   * `seller_mandate.chain_mismatch`. One the business account didn't sign is
   * `seller_mandate.signature_invalid`.
   *
   * Then, with the business's records held, a key Avow already holds a revocation of is
   * `seller_mandate.revoked` when another business revoked it, or this business did under another
   * lock, so a business that moved to a new lock and posts again is refused too. The same business
   * posting under the same lock gets the receipt it got before. Last, the key has to be the signing
   * key the business registers now, or one it registered before that holds a chain of seller's
   * mandates and that no other business registers now, and any other is
   * `seller_mandate.key_mismatch`. When Avow can't read its records or the chain it is to answer
   * `service.unavailable` and record nothing.
   */
  sellerKeyRevocation: (signingKey: Address) =>
    `/v1/sandbox/sellers/${signingKeyInPath(signingKey)}/revocation`,
  /**
   * Where a business starts a check of itself, signed by its account's root key under its own
   * lock. Avow answers with a `BusinessCheck`, whose `url` is the checker's page.
   */
  businessChecks: '/v1/sandbox/business-checks',
  /** Where the same key reads where the business's check stands, as a `BusinessCheck`. */
  businessCheck: '/v1/sandbox/business-checks/current',
  /**
   * Where a business asks the sandbox faucet for more test dollars, signed by its account's root
   * key or by one of its agents that holds authority, under the business's lock. Avow answers with
   * a `TopUp`.
   */
  topUps: '/v1/sandbox/top-ups',
  /**
   * Where an agent asks for a change to the authority it holds, signed by its key under its
   * business's lock, with an `ApprovalAsk`. Avow answers with the `ApprovalRequest`.
   */
  approvalRequests: '/v1/sandbox/approval-requests',
  /** Where the same agent reads its own requests, newest first, as an `ApprovalRequestList`. */
  approvalRequestsMine: '/v1/sandbox/approval-requests/mine',
  /**
   * Where the business account's root key reads every request waiting on its administrator,
   * oldest first, as an `ApprovalRequestList`.
   */
  approvalRequestsWaiting: '/v1/sandbox/approval-requests/waiting',
  /** Where the same agent reads one of its requests, as an `ApprovalRequest`. */
  approvalRequest: (id: string) => `/v1/sandbox/approval-requests/${approvalRequestId(id)}`,
  /**
   * Where a decision on a request goes, as an `ApprovalDecision` the account's root key signed.
   * It needs no other signature, since only that one decides.
   */
  approvalDecision: (id: string) =>
    `/v1/sandbox/approval-requests/${approvalRequestId(id)}/decision`,
  /**
   * Where the console carries out an approved request, with what the change needs the root key to
   * sign, such as the mandate that raises a limit. Avow records it and marks the request active in
   * one step, once it checks the change is exactly the one approved.
   */
  approvalExecution: (id: string) =>
    `/v1/sandbox/approval-requests/${approvalRequestId(id)}/execution`,
  /**
   * Where the console sends the business account's approval of one booking, as the signed
   * `HumanApproval` that `bookingApprovalOf` builds for the request. It needs no other signature,
   * since only the account's root key approves. A decline goes to `approvalDecision`.
   */
  approvalBookingApproval: (id: string) =>
    `/v1/sandbox/approval-requests/${approvalRequestId(id)}/booking-approval`,
  /**
   * Where the page a person approves a booking on asks for Avow's approval of the reserve, so their
   * passkey can fund it in the one transaction it signs, with a `PasskeyReserveAsk`. It takes the
   * person's console session for that business, since the answer shows the agent's limits and holds
   * the order, and a link alone opens neither. The approval Avow answers with, as a
   * `ReserveApproval`, is one only the account's root key can use. An agent funds its own reserves at `API_PATHS.reserveApprovals`.
   */
  passkeyReserve: (id: string) =>
    `/v1/sandbox/approval-requests/${approvalRequestId(id)}/passkey-reserve`,
  /**
   * Where the page sends a `booking` request's `PasskeyBooking` once the passkey signed it: the
   * transaction that funds the reserve, which is the person's approval of the booking. It needs no
   * other signature.
   */
  passkeyBooking: (id: string) =>
    `/v1/sandbox/approval-requests/${approvalRequestId(id)}/passkey-booking`,
  /**
   * Where a business sets which changes its agents may ask for, signed by its account's root key
   * under its lock, with an `ApprovalPolicy`. Avow answers with the policy it holds.
   */
  approvalPolicy: '/v1/sandbox/approval-policy',
  /** Where the same key reads the policy the business has, as an `ApprovalPolicy`. */
  approvalPolicyCurrent: '/v1/sandbox/approval-policy/current',
  /**
   * Where an agent reports one of its wants, signed by its key under its business's lock, with a
   * `WantReport`. Avow keeps it for the business's own console, for 90 days, and answers
   * `{ recorded: true }`. The same report sent again is answered the same, and another under its id
   * is `sandbox.taken`. A deployment that keeps no reports answers 404. It grants nothing.
   */
  wants: '/v1/sandbox/wants',
  /**
   * Where the same agent names one commitment or request the want led to, with a `WantLink`. Avow
   * shows only a record this agent's own key made.
   */
  wantLinks: (wantId: string) => {
    if (!isWantId(wantId)) throw new RangeError(`${wantId} isn't a want's id`)
    return `/v1/sandbox/wants/${wantId}/links`
  },
  /** Where a buyer's agent sends an order to another business. */
  mailboxOrders: '/v1/sandbox/mailbox/orders',
  /** Where a supplier's agent reads the orders waiting on it. */
  mailboxInbox: '/v1/sandbox/mailbox/inbox',
  /** Where either side reads one order. */
  mailboxOrder: (orderId: string) => `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}`,
  /** Where the supplier's agent sends its quote. */
  mailboxQuote: (orderId: string) => `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}/quote`,
  /** Where the buyer's agent says its reserve landed. */
  mailboxReserved: (orderId: string) =>
    `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}/reserved`,
  /** Where the supplier's agent says its acceptance landed. */
  mailboxAccepted: (orderId: string) =>
    `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}/accepted`,
  /** Where the supplier's agent declines an order with a reason, before it's funded. */
  mailboxDecline: (orderId: string) =>
    `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}/decline`,
  /** Where the buyer's agent withdraws its own order, before it's funded. */
  mailboxWithdraw: (orderId: string) =>
    `/v1/sandbox/mailbox/orders/${mailboxOrderId(orderId)}/withdraw`,
  // The paths of a service order, which Avow's testnet sandbox serves.
  /** Where a buyer's agent sends a service order to another business. */
  serviceOrders: '/v1/sandbox/mailbox/service-orders',
  /** Where a supplier's agent reads the service orders waiting on it. */
  serviceInbox: '/v1/sandbox/mailbox/service-inbox',
  /** Where either side reads one service order. */
  serviceOrder: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}`,
  /** Where the supplier's agent sends its quote for a service order. */
  serviceQuote: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}/quote`,
  /** Where the buyer's agent says its reserve for a service order landed. */
  serviceReserved: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}/reserved`,
  /** Where the supplier's agent says its acceptance of a service order landed. */
  serviceAccepted: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}/accepted`,
  /** Where the supplier's agent declines a service order with a reason, before it's funded. */
  serviceDecline: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}/decline`,
  /** Where the buyer's agent withdraws its own service order, before it's funded. */
  serviceWithdraw: (orderId: string) =>
    `/v1/sandbox/mailbox/service-orders/${mailboxOrderId(orderId)}/withdraw`,
  // The paths of a thread order, a service order carried as a negotiation thread.
  /** Where a buyer's agent opens a thread with its signed proposal. */
  threadOrders: '/v1/sandbox/mailbox/threads',
  /** Where a supplier's agent reads the threads waiting on it. */
  threadInbox: '/v1/sandbox/mailbox/thread-inbox',
  /** Where either side reads one thread. */
  threadOrder: (orderId: string) => `/v1/sandbox/mailbox/threads/${mailboxOrderId(orderId)}`,
  /**
   * Where either side sends its next signed move: the supplier's acceptance, or either side's
   * decline, the buyer's withdrawal among them.
   */
  threadMove: (orderId: string) => `/v1/sandbox/mailbox/threads/${mailboxOrderId(orderId)}/moves`,
  /** Where the buyer's agent says its reserve for an agreed thread landed. */
  threadReserved: (orderId: string) =>
    `/v1/sandbox/mailbox/threads/${mailboxOrderId(orderId)}/reserved`,
  /** Where the supplier's agent says its acceptance on the lock landed. */
  threadAccepted: (orderId: string) =>
    `/v1/sandbox/mailbox/threads/${mailboxOrderId(orderId)}/accepted`,
  /**
   * Where a buyer's agent posts a tender, or a seller's signing key an auction, as a
   * `SignedNotice`, signed by the same key under its business's lock. Avow answers with the notice
   * it holds under its digest. Posting checks no mandate, since a notice commits its poster to
   * nothing until the award, which checks both sides.
   */
  auctionNotices: '/v1/sandbox/auctions/notices',
  /**
   * Where a bidder sends a sealed bid, as a `BidSubmission` signed by the bid's own key under its
   * business's lock, the bid itself signed under the notice's. Avow answers with a `BidReceipt`.
   * Nothing in the answer shows another bid. A key cooling down after two lapsed awards is refused
   * as `auction.bidder_cooldown`, with status 429 and the time it takes bids again as `retryAt`.
   */
  auctionBids: '/v1/sandbox/auctions/bids',
  /**
   * Where a supplier's agent reads the open tenders that invite its business, with an empty object
   * signed by its enrolled key under its business's lock, as `{ tenders }`, a list of
   * `TenderInvite`. Avow lists only the tenders still taking bids at its clock that name the
   * reader's business among their suppliers, the soonest to close first and at most
   * `TENDER_INVITES_LISTED_MAX` of them, each with its digest, item, quantity, latest delivery and
   * close. It shows no other business a tender invites and no bid, records nothing, and grants
   * nothing, since a bid reads the tender whole and holds it to its buyer's signature and the
   * bidder's mandate before it's signed. A key that isn't an active agent of a sandbox business is
   * refused as the other signed sandbox reads refuse it.
   */
  auctionInvites: '/v1/sandbox/auctions/invites',
  /**
   * Where an agent opens an attempt at a purchase, a `PurchaseOpen` signed by its enrolled key under
   * its business's lock, before it orders or asks for a reserve. Avow answers `PurchaseOpened`.
   *
   * It opens when nothing the business already has stands in its way: no earlier attempt of the
   * same purchase that was approved and can still become a commitment, and, matched by `ask`, no
   * other purchase `comparePurchases` calls the same or alike within `PURCHASE_RETRY_WINDOW` of the
   * newest thing that happened to it. Otherwise nothing opens and the answer is the earlier purchase. An attempt that opens takes the place of the one before it,
   * whose reserve Avow then refuses as `purchase.superseded`. The same request sent again is
   * answered the same, whatever its request id.
   *
   * An attempt that already gave way is refused as `purchase.superseded`, and a commitment id
   * another purchase holds as `sandbox.taken`, both with status 409. An `after` the business has no
   * purchase for is `purchase.unknown`, with status 404, as for a purchase made before Avow kept
   * any, and the attempt can be sent again with `after` null. Past the limits on purchases opened in
   * an hour, by the agent, its business, the client that registered it and the sandbox, it answers `purchase.limit_reached`, with status 429.
   *
   * Avow holds a reserve to its purchase only where its commitment id was registered here. An agent
   * that registers nothing is served as before, and a deployment from before purchases has no such
   * route.
   */
  purchases: '/v1/sandbox/purchases',
  /**
   * Where any active agent of a business reads its purchases, with a `PurchasesRead` signed the same
   * way: one by its intent id, or the newest `PURCHASES_LISTED_MAX` tried or approved within
   * `PURCHASES_LISTED_WITHIN`, as `{ purchases }`. An id the business has no purchase under answers
   * an empty list. Only the agent that first opened a purchase reads the words of its want, whoever carried it on since. Avow says only what its records show, and the lock decides what stands.
   */
  purchasesRecent: '/v1/sandbox/purchases/recent',
  /**
   * Where an agent reads which of its own bookings were cancelled late, with `{ commitmentIds }`
   * naming up to `LATE_CANCELLATIONS_ASKED_MAX` of them, signed by its enrolled key under its
   * business's lock. Avow answers `{ cancellations }`, one entry for each booking named that this
   * agent made and Avow recorded as cancelled, the earliest first. An entry is a
   * `CancellationAnswer` with its `commitmentId`, and always names the request that cancelled it.
   *
   * Any other id is left out without a word, whether nothing cancelled it, another agent made it or
   * nobody did, so an answer says nothing of anyone else's bookings. A revoked agent is refused as
   * `agent.revoked` or `mandate.revoked`. One client's reads are limited each minute, as
   * `sandbox.limit_reached`. It records nothing, and a deployment from before it has no such route.
   */
  lateCancellations: '/v1/sandbox/late-cancellations',
  /**
   * Where an award's winner declines it, with `{ awardHash }` signed by the key that signed the
   * winning bid under its business's lock: a supplier's signing key on a tender and a buyer's agent
   * key on an auction. Avow ends the award as declined at once, so the next read of the notice makes
   * the next round, and answers `{ awardHash, end: 'declined' }`, the same for a decline sent again.
   * An award that isn't the newest on its notice, or whose window ended, is refused as
   * `auction.award_lapsed`, and one that ended another way as `auction.award_ended`. A decline costs
   * the winner nothing and counts toward no cooldown.
   */
  auctionDeclines: '/v1/sandbox/auctions/declines',
  /**
   * Where the poster or a business that may bid reads a notice, with an empty object signed as the
   * other auction routes are, as an `AuctionRead`. A notice the reader may not know of answers as
   * one Avow doesn't hold, `auction.unknown`.
   */
  auctionNotice: (noticeHash: string) => {
    if (!/^0x[0-9a-f]{64}$/.test(noticeHash)) {
      throw new RangeError(`${noticeHash} isn't a notice's digest in lower case`)
    }
    return `/v1/sandbox/auctions/notices/${noticeHash}`
  },
  sessionEvents: (sessionId: string) => {
    if (!isSessionId(sessionId)) throw new RangeError(`${sessionId} isn't a session id`)
    return `/v1/sandbox/sessions/${sessionId}/events`
  },
} as const

/** Where the sandbox's screen publishes the facts of the deployment it runs against. */
export const SANDBOX_DEPLOYMENT_PATH = '/config.json'

/** What a sandbox client needs to know about the testnet deployment it registers and books on. */
export interface SandboxDeployment {
  /** The chain every message is signed for. The sandbox runs only on a testnet. */
  chainId: number
  rpcUrl: string
  /** Avow's API, the audience every request names. */
  apiUrl: string
  /** Avow's demo supplier's adapter. */
  supplierUrl: string
  /**
   * Avow's test customer, which offers the developer's business jobs. A deployment without one
   * offers none.
   */
  customerUrl?: string
  /** The factory that makes each business's lock. */
  factory: Address
  /** The token reserves are held in, which the sandbox pays its test dollars in. */
  token: Address
  /** The fallback arbiter Avow's approvals name, which a booking's terms have to name too. */
  arbiter: Address
  /** The supplier's share of a disputed charge at day 90, which Avow's approvals name. */
  day90SupplierShareBps: number
  /**
   * Seconds Avow keeps a late cancellation from each moment it's measured against before it
   * confirms a charge from it, since its records carry its clock and the lock's times are block
   * times. A deployment that publishes none keeps `DEFAULT_CLOCK_MARGIN`.
   */
  clockMargin?: bigint
}

/**
 * The clock margin Avow keeps when a deployment publishes none, in seconds. Avow confirms a
 * late-cancellation charge only for a cancellation at least this far inside the window it records
 * cancellations in, at each end, and this far before the report, and refers one any closer.
 */
export const DEFAULT_CLOCK_MARGIN = 30n

const origin = z.string().refine(isApiAudience, 'an http or https origin, with no path')

/** The deployment's facts as the screen publishes them. Fields a client doesn't use are left out. */
export const sandboxDeploymentJson = z.object({
  chainId: z.number().int().refine(isTestnetChain, 'a testnet chain'),
  rpcUrl: z.url({ protocol: /^https?$/ }),
  apiUrl: origin,
  supplierUrl: origin,
  customerUrl: origin.optional(),
  factory: address,
  token: address,
  arbiter: address,
  day90SupplierShareBps: z.number().int().min(0).max(10_000),
  clockMargin: z.number().int().min(0).max(3600).optional(),
})

/** Reads the deployment's facts, refusing any chain that isn't a testnet. */
export function parseSandboxDeployment(json: unknown): Parsed<SandboxDeployment> {
  const parsed = sandboxDeploymentJson.safeParse(json)
  return parsed.success
    ? {
        ok: true,
        value: {
          chainId: parsed.data.chainId,
          rpcUrl: parsed.data.rpcUrl,
          apiUrl: parsed.data.apiUrl,
          supplierUrl: parsed.data.supplierUrl,
          ...(parsed.data.customerUrl === undefined
            ? {}
            : { customerUrl: parsed.data.customerUrl }),
          factory: parsed.data.factory,
          token: parsed.data.token,
          arbiter: parsed.data.arbiter,
          day90SupplierShareBps: parsed.data.day90SupplierShareBps,
          ...(parsed.data.clockMargin === undefined
            ? {}
            : { clockMargin: BigInt(parsed.data.clockMargin) }),
        },
      }
    : { ok: false, reason: 'message.invalid' }
}

/** The amounts behind a refusal, each in micros of a dollar. */
export interface RefusalAmounts {
  /** What the booking needed reserved. */
  needed: bigint
  /** The authority the agent had left: its cap on open reserves, less what its bookings hold. */
  left: bigint
  /** The agent's whole authority, the most it can hold in bookings at once, its open-reserves cap. */
  authority: bigint
  /**
   * The most the agent's mandate allows for one commitment, its cap per commitment, or null in a
   * refusal posted before refusals recorded it.
   */
  capPerCommitment: bigint | null
  /**
   * The booking's price, as `termsPrice` reads it from its terms, or null when the refusal came
   * before there were terms, or was posted before refusals recorded it.
   */
  price: bigint | null
  /**
   * The most the agent's mandate allows one commitment's price to come to, or null when its
   * mandate has no price limit or the refusal was posted before refusals recorded it. The lock never
   * reads a price, so the SDK and Avow are the two layers that hold an agent to it.
   */
  priceCapPerCommitment: bigint | null
  /**
   * The mandate's limit over a rolling window: the most the prices may come to, the window in
   * seconds, and what the agent's key had committed within it before the booking as whoever
   * refused counted it, or null when it wasn't counted. Null when the mandate has no such limit,
   * or the refusal was posted before refusals recorded it.
   */
  pricePeriodLimit: { limit: bigint; period: bigint; committed: bigint | null } | null
  /**
   * The most the agent's key can move in a day, the spending limit the business's root key set on
   * the account's keychain, or null when the key has no daily limit on the lock's token.
   */
  dailyLimit: bigint | null
  /** What the agent's key could still move that day when it was refused, or null when unread. */
  dailyLeft: bigint | null
}

/**
 * Who made an event. `business` is the runner, which alone holds the business's root key and
 * changes the authority, so it marks `authority_changed` and no other event. `script` is the
 * developer's agent file, `mcp` is the agent a model drives through the sandbox's MCP server, and
 * `session` is the developer's agent session. Each acts with only the agent's key, and every other
 * event names one of them. So the source follows from the event's type, and no event the agent's
 * key signs can claim the business.
 */
export const SESSION_SOURCES = ['business', ...AGENT_SOURCES] as const
export type SessionSource = (typeof SESSION_SOURCES)[number]

/** The tools the sandbox's MCP server gives a model. */
export const SANDBOX_TOOLS = ['authority', 'check', 'book', 'commitments'] as const
export type SandboxTool = (typeof SANDBOX_TOOLS)[number]

/** A run starting, once each time the developer runs their agent or a model calls a tool. */
export interface RunStarted {
  type: 'run_started'
  run: number
  source: AgentSource
  /** The tool the model called, or null for a run of the agent's file. */
  tool: SandboxTool | null
}

/**
 * The agent's authority, signed by the business's root key. The business posts it whenever it
 * signs and enrolls a new mandate, and again for the mandate the agent already holds when a
 * session hasn't had it, as on a first run, after a fresh business or once a session closed.
 */
export interface AuthorityChanged {
  type: 'authority_changed'
  run: number
  source: 'business'
  /** The mandate's cap on open reserves, in micros. */
  authority: bigint
  /**
   * The cap before a new mandate replaced it, or null when there was none before, or when the
   * business is announcing the mandate the agent already holds to a session new to it.
   */
  previous: bigint | null
  /** The business ids of the suppliers the mandate allows. */
  suppliers: string[]
  /** The mandate's hash under the business's lock, which its agent key carries on-chain. */
  mandateHash: Hex
}

/** A booking refused before any money moved, with the reason code and who refused it. */
export interface Refused {
  type: 'refused'
  run: number
  source: AgentSource
  code: ReasonCode
  layer: RefusalLayer
  amounts: RefusalAmounts
}

/** A reserve funded in the business's lock, which the reference names. */
export interface Committed {
  type: 'committed'
  run: number
  source: AgentSource
  reference: CommitmentReference
  /** The reserve, in micros. */
  amount: bigint
}

/** The supplier checked the commitment and its acceptance landed on the lock. */
export interface Accepted {
  type: 'accepted'
  run: number
  source: AgentSource
  reference: CommitmentReference
}

/** One thing a sandbox business's agent did, as its session's screen shows it. */
export type SessionEvent =
  | RunStarted
  | AuthorityChanged
  | Refused
  | Committed
  | Accepted
  | JobEvent
  | AgentSessionEvent

export const SESSION_EVENT_TYPES = [
  'run_started',
  'authority_changed',
  'refused',
  'committed',
  'accepted',
  ...JOB_EVENT_TYPES,
  ...AGENT_SESSION_EVENT_TYPES,
] as const satisfies readonly SessionEvent['type'][]

/** The request body that posts one event to a session. */
export interface SessionEventPost {
  event: SessionEvent
}

/** Avow's answer to a posted event: its place in the session, counting from 1. */
export interface SessionEventAnswer {
  sequence: number
}

const sandboxEventJson = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('run_started'),
    run: runJson,
    source: agentSourceJson,
    tool: z.enum(SANDBOX_TOOLS).nullable(),
  }),
  z.strictObject({
    type: z.literal('authority_changed'),
    run: runJson,
    source: z.literal('business'),
    authority: u256,
    previous: u256.nullable(),
    suppliers: z.array(businessIdJson).min(1).max(20),
    mandateHash: bytes32,
  }),
  z.strictObject({
    type: z.literal('refused'),
    run: runJson,
    source: agentSourceJson,
    code: reasonCodeJson,
    layer: z.enum(REFUSAL_LAYERS),
    amounts: z.strictObject({
      needed: u256,
      left: u256,
      authority: u256,
      capPerCommitment: u256.nullable().default(null),
      price: u256.nullable().default(null),
      priceCapPerCommitment: u256.nullable().default(null),
      pricePeriodLimit: z
        .strictObject({ limit: u256, period: u64, committed: u256.nullable() })
        .nullable()
        .default(null),
      dailyLimit: u256.nullable(),
      dailyLeft: u256.nullable(),
    }),
  }),
  z.strictObject({
    type: z.literal('committed'),
    run: runJson,
    source: agentSourceJson,
    reference: commitmentReferenceJson,
    amount: u256,
  }),
  z.strictObject({
    type: z.literal('accepted'),
    run: runJson,
    source: agentSourceJson,
    reference: commitmentReferenceJson,
  }),
  ...JOB_EVENT_SCHEMAS,
])

/** Every session event's JSON form: the sandbox's own, a job's and the agent session's. */
export const sessionEventJson = z.union([sandboxEventJson, ...AGENT_SESSION_EVENT_SCHEMAS])

export const sessionEventPostJson = z.strictObject({ event: sessionEventJson })

export const sessionEventAnswerJson = z.strictObject({
  sequence: z.number().int().positive(),
})

/** Reads one session event from its JSON form, with amounts as decimal strings. */
export function parseSessionEvent(json: unknown): Parsed<SessionEvent> {
  const parsed = sessionEventJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** Reads the body of a request that posts an event to a session, as Avow's API takes it. */
export function parseSessionEventPost(json: unknown): Parsed<SessionEventPost> {
  const parsed = sessionEventPostJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** Reads Avow's answer to a posted event. */
export function parseSessionEventAnswer(json: unknown): Parsed<SessionEventAnswer> {
  const parsed = sessionEventAnswerJson.safeParse(json)
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: 'message.invalid' }
}

/** Who refused, as a sentence names each layer. */
export const REFUSED_BY: Record<RefusalLayer, string> = {
  service: 'your service.ts',
  sdk: 'the SDK',
  avow: 'Avow',
  customer: "the customer's verifier",
  supplier: 'the supplier',
  relay: "Avow's relay",
  lock: 'the lock',
  keychain: "your account's keychain",
  unknown: 'nothing on the way',
}

/**
 * The layers that hold an agent to a price limit, in words, as `PRICE_LIMIT_ENFORCED_BY` lists
 * them, such as "the SDK and Avow".
 */
export const PRICE_LIMIT_LAYERS = PRICE_LIMIT_ENFORCED_BY.map((l) => REFUSED_BY[l]).join(' and ')

/**
 * A refusal in plain words with its amounts, then when the same booking could pass, then what the
 * agent can do now, so the developer's terminal, a model's MCP tools and the session's screen say
 * the same thing from the same event. `resumesAt` is when the limit that refused lets the same
 * booking pass, where the SDK read one, as `whenRetryPasses` takes it.
 */
export function refusalSentence(
  r: Pick<Refused, 'code' | 'layer' | 'amounts'>,
  resumesAt?: bigint | null,
): string {
  const next = nextStepNow(r)
  return `${refusalReason(r)} ${whenRetryPasses(r, resumesAt)}${next === null ? '' : ` ${next}`}`
}

/**
 * The first part of `refusalSentence`, the refusal and its amounts. A refusal by the SDK or by
 * Avow goes on to say what the chain holds without trusting either. The lock takes no reserve
 * without Avow's approval, and the account's keychain holds the agent's key to the daily limit the
 * business set. The caps the lock checks are the ones Avow's approval carries, so the sentence
 * never says the lock would refuse what Avow approved.
 */
export function refusalReason(r: Pick<Refused, 'code' | 'layer' | 'amounts'>): string {
  const who = REFUSED_BY[r.layer]
  const { needed, left, authority, capPerCommitment, dailyLimit, dailyLeft } = r.amounts
  const { price, priceCapPerCommitment: priceCap } = r.amounts
  const onChain =
    r.layer !== 'sdk' && r.layer !== 'avow'
      ? ''
      : dailyLimit === null
        ? " The lock takes no reserve without Avow's approval."
        : ` The lock takes no reserve without Avow's approval, and your agent's key moves at most ${formatUsd(dailyLimit)} a day, a limit your business set on chain.`
  if (r.layer === 'unknown') {
    return `The reserve for this ${formatUsd(needed)} booking never landed, and nothing on the way said why, so no money moved.`
  }
  switch (r.code) {
    case 'keychain.over_daily_limit':
      return `This booking needs ${formatUsd(needed)}. Your agent had ${formatUsd(left)} left of its ${formatUsd(authority)} held at once, so Avow approved it, but ${
        dailyLimit === null || dailyLeft === null
          ? 'that is more than its key can still move today'
          : `its key has ${formatUsd(dailyLeft)} left of its ${formatUsd(dailyLimit)} a day`
      }, so ${who} refused it and no money moved. Your business set that daily limit on chain, and no approval from Avow lifts it.`
    case 'keychain.over_one_time_limit':
      return `This booking needs ${formatUsd(needed)}. Your agent had ${formatUsd(left)} left of its ${formatUsd(authority)} held at once, but its key has less of its one-time limit left than that, so ${who} refused it and no money moved. Your business set that one-time limit on chain, it never refills, and no approval from Avow lifts it.`
    case 'mandate.over_payment_limit':
      // With no daily limit it's a one-time one, whose figure isn't among the amounts.
      if (dailyLimit === null || dailyLeft === null) {
        const limit =
          dailyLimit === null
            ? "the one-time limit on your agent's key"
            : `the ${formatUsd(dailyLimit)} your agent's key may move within a day`
        return `This booking needs ${formatUsd(needed)}, more than is left of ${limit} once what Avow already approved is counted, so ${who} refused it and no money moved.${onChain}`
      }
      return needed > dailyLimit
        ? `This booking needs ${formatUsd(needed)}, more than your mandate lets your agent's key move, so ${who} refused it and no money moved.${onChain}`
        : `This booking needs ${formatUsd(needed)}, and Avow has already approved all but ${formatUsd(dailyLeft)} of the ${formatUsd(dailyLimit)} your agent's key may move within a day, so ${who} refused it and no money moved.${onChain}`
    case 'mandate.over_open_reserves_cap':
      return `This booking needs ${formatUsd(needed)} and your agent has ${formatUsd(left)} left of its ${formatUsd(authority)} held at once, so ${who} refused the reserve and no money moved.${onChain}`
    case 'mandate.over_commitment_cap':
      return `This booking needs ${formatUsd(needed)}, more than ${capPerCommitment === null ? 'your mandate allows' : `the ${formatUsd(capPerCommitment)} your mandate allows`} for one commitment, so ${who} refused the reserve and no money moved.${onChain}`
    case 'mandate.over_price_period_limit': {
      const held = r.amounts.pricePeriodLimit
      const within = held === null ? 'its period' : `any ${formatPeriod(held.period)}`
      const allows =
        held === null
          ? 'what your mandate allows'
          : `the ${formatUsd(held.limit)} your mandate allows`
      const already =
        held?.committed == null ? '' : `, with ${formatUsd(held.committed)} already committed`
      return `This booking's price ${price === null ? '' : `of ${formatUsd(price)} `}would take what your agent commits within ${within} past ${allows}${already}, so ${who} refused it and no money moved. The lock never reads a price, so ${PRICE_LIMIT_LAYERS} are what hold your agent to this limit.`
    }
    case 'mandate.over_price_limit':
      return `This booking's price is ${price === null ? 'more than your mandate allows' : `${formatUsd(price)}, more than ${priceCap === null ? 'your mandate allows' : `the ${formatUsd(priceCap)} your mandate allows`}`} for one commitment, so ${who} refused it and no money moved. The lock never reads a price, so ${PRICE_LIMIT_LAYERS} are what hold your agent to this limit.`
    default:
      return `${who.charAt(0).toUpperCase()}${who.slice(1)} refused this ${formatUsd(needed)} booking and no money moved. ${describeReason(r.code)}.${onChain}`
  }
}

/** The codes Avow's relay gives when it's only short of time or budget for now. */
const RELAY_FOR_NOW: readonly ReasonCode[] = [
  'sponsorship.rate_limited',
  'sponsorship.budget_spent',
  'service.unavailable',
  'request.in_progress',
]

/**
 * When the same booking could pass, said as plainly as the refusal. Held reserves come back as
 * their bookings release or are cancelled, the key's daily limit starts again each day while a
 * one-time limit never refills, a limit over a rolling period frees up as earlier commitments
 * leave it, and the relay can be short of time or budget for a while. Anything else in the mandate
 * changes only when the business signs a new one, and a refusal nothing explained might not come
 * again.
 *
 * `resumesAt`, in unix seconds, is when the limit that refused lets the same booking pass, as the
 * SDK read it: the keychain's end of the key's day, when the lock is due to release or charge
 * enough of what the agent holds, or when enough of what the agent committed leaves the rolling
 * period. With one, the
 * sentence names the time. Where the amounts show the booking is larger than the whole limit, it
 * says no wait lets it pass.
 */
export function whenRetryPasses(
  r: Pick<Refused, 'code' | 'layer'> & { amounts?: RefusalAmounts | null },
  resumesAt?: bigint | null,
): string {
  const a = r.amounts ?? null
  const at = resumesAt ?? null
  if (r.layer === 'unknown') {
    return 'The same booking might pass if you try again.'
  }
  if (r.code === 'keychain.over_one_time_limit') {
    return "The key's one-time limit never refills, so the same booking can't pass with this key, and no change to the mandate refills it."
  }
  if (r.layer === 'keychain') {
    if (a?.dailyLimit != null && a.needed > a.dailyLimit) {
      return `The booking needs more than the ${formatUsd(a.dailyLimit)} its key may move in a whole day, so no wait lets it pass. It can pass only once the business raises the daily limit on chain.`
    }
    return at === null
      ? "The same booking can pass once the key's day starts again, or once the business raises the daily limit on chain. Reserves cancelled today still count until then."
      : `The same booking can pass from ${formatUtc(at)}, when the key's day starts again, or sooner once the business raises the daily limit on chain. Reserves cancelled today still count until then.`
  }
  if (r.layer === 'service') {
    return r.code === 'service.compute_off'
      ? 'The same booking can pass once the compute switch in service.ts is on again.'
      : 'The same booking can pass once service.ts allows it, such as with a compute budget that covers the rate.'
  }
  if (r.layer === 'customer') {
    return "The customer's verifier gives the same answer until what it checked changes."
  }
  if (r.layer === 'supplier') {
    return 'The supplier gives the same answer until its limits allow the booking, such as once one of its open bookings ends.'
  }
  if (r.layer === 'relay') {
    if (r.code === 'sponsorship.altered') {
      return 'Nothing was sent, so the same booking can pass when you try again.'
    }
    return RELAY_FOR_NOW.includes(r.code)
      ? "Avow's relay was only limiting how much it takes for now, so the same booking can pass when you try again later."
      : "Avow's relay refuses the same transaction again, so the same booking can pass only once what it checked changes."
  }
  if (RELAY_FOR_NOW.includes(r.code)) {
    return 'Avow was busy or out of reach, so the same booking can pass when you try again later.'
  }
  if (r.code === 'mandate.over_open_reserves_cap') {
    if (a !== null && a.needed > a.authority) {
      return `The booking needs more than the ${formatUsd(a.authority)} your agent may hold at once, so no wait lets it pass. It can pass only once the business raises the authority.`
    }
    return at === null
      ? 'The same booking can pass once enough of what the agent holds is released, when a booking ends or is cancelled, or once the business raises the authority.'
      : `The same booking can pass from ${formatUtc(at)}, when the lock is due to release or charge enough of what the agent holds, unless a charge or a dispute comes first. It can pass sooner if a booking is cancelled, or once the business raises the authority.`
  }
  if (r.code === 'mandate.over_price_period_limit') {
    const held = a?.pricePeriodLimit ?? null
    if (held !== null && a?.price != null && a.price > held.limit) {
      return `The booking's price is more than the ${formatUsd(held.limit)} your mandate allows in any ${formatPeriod(held.period)}, so no wait lets it pass. It can pass only once the business signs a new mandate that allows it.`
    }
    if (at !== null) {
      return `The same booking can pass from ${formatUtc(at)}, when enough of what the agent committed leaves the rolling ${held === null ? 'period' : formatPeriod(held.period)} as its own records count it, or once the business signs a new mandate that allows it. Avow's count is the one that binds.`
    }
    return 'The same booking can pass once enough of what the agent committed leaves the rolling period, or once the business signs a new mandate that allows it.'
  }
  if (
    r.code === 'mandate.over_payment_limit' &&
    a?.dailyLimit != null &&
    a.needed <= a.dailyLimit
  ) {
    return 'The same booking can pass once enough of what Avow approved is more than a day old, or sooner if one of those reserves turns out never to have landed.'
  }
  // With no daily limit it's a one-time one, and Avow refuses for what it already approved under it.
  if (r.code === 'mandate.over_payment_limit' && r.layer === 'avow' && a?.dailyLimit === null) {
    return "The key's one-time limit never refills, so the same booking can pass only if a reserve Avow already approved for this key turns out never to have landed."
  }
  if (r.code.startsWith('mandate.')) {
    return 'The same booking can pass only once the business signs a new mandate that allows it.'
  }
  return 'The same booking gets the same answer until what was checked changes.'
}

/**
 * The most one booking could reserve now under every limit the amounts name, so a step offered
 * after one limit refused never points past another: what's left held at once, the cap per
 * commitment and what the key has left today.
 */
function reserveRoom(a: RefusalAmounts): bigint {
  const each = [a.left, a.capPerCommitment, a.dailyLeft].filter((x): x is bigint => x !== null)
  const least = each.reduce((m, x) => (x < m ? x : m))
  return least < 0n ? 0n : least
}

/**
 * What the agent can do now after a limit refused it, from the refusal's amounts: the most a
 * booking could reserve or be priced at under the limit that refused, and who can change that
 * limit. It names no tool, since a terminal, a model and the session's screen all read it, and it
 * says only what the agent can ask for, since no agent approves or widens anything itself. Null for
 * a refusal no limit made.
 */
export function nextStepNow(
  r: Pick<Refused, 'code' | 'layer'> & { amounts?: RefusalAmounts | null },
): string | null {
  const a = r.amounts ?? null
  if (a === null || r.layer === 'unknown') return null
  switch (r.code) {
    case 'keychain.over_daily_limit':
      if (a.dailyLeft === null || a.dailyLeft <= 0n) {
        return 'Its key can move nothing more today. The daily limit is on chain, so the agent can only wait, and no request it sends raises it.'
      }
      return reserveRoom(a) === 0n
        ? 'For now its other limits leave it nothing to book. The daily limit is on chain, and no request the agent sends raises it.'
        : `For now it can book a reserve of up to ${formatUsd(reserveRoom(a))}, within what its key has left today. The daily limit is on chain, and no request the agent sends raises it.`
    case 'keychain.over_one_time_limit':
      return "Nothing more moves with this key. If the task needs more, the agent's person can connect a new agent."
    case 'mandate.over_open_reserves_cap':
      return reserveRoom(a) === 0n
        ? 'For now it can book nothing more, or ask its person for a higher limit held at once, which they approve with their passkey.'
        : `For now it can book a reserve of up to ${formatUsd(reserveRoom(a))}, or ask its person for a higher limit held at once, which they approve with their passkey.`
    case 'mandate.over_commitment_cap':
      return a.capPerCommitment === null || reserveRoom(a) === 0n
        ? 'For now it can book a smaller reserve, or ask its person for a higher limit per commitment, which they approve with their passkey.'
        : `For now it can book a reserve of up to ${formatUsd(reserveRoom(a))} in one commitment, or ask its person for a higher limit per commitment, which they approve with their passkey.`
    case 'mandate.over_price_period_limit': {
      const held = a.pricePeriodLimit
      const room =
        held === null || held.committed === null
          ? null
          : held.committed >= held.limit
            ? 0n
            : held.limit - held.committed
      return room === null || room === 0n
        ? 'For now it can commit nothing more within the period, or ask its person for a higher limit over the period, which they approve with their passkey.'
        : `For now it can commit up to ${formatUsd(room)} more in price within the period, or ask its person for a higher limit over the period, which they approve with their passkey.`
    }
    case 'mandate.over_price_limit':
      return a.priceCapPerCommitment === null
        ? 'For now it can book one priced lower. Only the business changes this limit, by signing a new mandate.'
        : `For now it can book one priced at up to ${formatUsd(a.priceCapPerCommitment)}. Only the business changes this limit, by signing a new mandate.`
    default:
      return null
  }
}
