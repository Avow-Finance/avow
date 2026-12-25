import {
  type DeclineReason,
  type FirmQuoteFundedDecline,
  type FundedFirmQuote,
  firmQuoteFundedJson,
  PASSKEY_FUNDING_KEY,
  PASSKEY_FUNDS_HEADER,
  PASSKEY_FUNDS_READ,
  proposedVersion,
  publishedOffer,
  type ReasonCode,
  SANDBOX_PATHS,
  type ServiceOfferVersion,
  type ServiceSettlement,
  saleFacts,
  sameHex,
  serviceOfferTerms,
  supplierDeclineReason,
  termsHash,
  termsMovedFrom,
} from '@avow-finance/spec'
import type { ChainReader } from '@avow-finance/verifier'
import { type Address, type Hex, isAddressEqual } from 'viem'
import { avowRequests, routeAbsent, signingRequestKey } from '../http.js'
import type { AcceptableReserve, JobAcceptance } from '../job/accept.js'
import { keptFirmQuote } from './firm-quote-kept.js'
import type { MailboxContext } from './mailbox-context.js'
import { mandateToHold, SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'
import { type HeldSale, holdToMandate } from './seller-sales.js'
import { type Quoted, takePlace } from './service-quoted.js'
import type { SandboxStore } from './store.js'

/**
 * A selling agent's acceptance of a reserve a buyer's passkey funded on one of its firm quotes.
 * The buyer's person approved the booking and set their business up in one transaction, which sent
 * the reserve itself, so no order reached the seller's mailbox and the seller signed no agreement.
 * Avow lists the quote as funded, and that list is a notice. The agent accepts only what its own
 * records and the buyer's lock show:
 *
 * - the quote is one this folder signed and kept, read from the folder's copy alone,
 * - the offer it's on is still published here, and its terms build to the hash the quote signed,
 * - the buyer's lock, from a factory the SDK trusts, holds a reserve under the quote's commitment
 *   id on that terms hash, for this business's account, signing key and payee, sent by the
 *   account's own key,
 * - the seller's mandate in force allows the sale to this buyer, now that the buyer is known,
 *   counting everything else the folder quoted, and the offer's day has a place left,
 * - Avow authorizes it, and the verifier holds its authorization, its approval and the buyer's
 *   signed mandate to the lock and to the terms, with the amount and every deadline among them,
 * - the buyer's agent key is the one the quote was signed for, and the approval the lock holds ends
 *   no later than the quote, so the reserve landed while the quote stood.
 *
 * The lock takes one acceptance for a reserve, and the place the sale takes is kept under the
 * commitment's own id, so a reserve is accepted once however often it's listed.
 *
 * A refusal by the seller's own mandate, a withdrawn or replaced offer and a full day are declined
 * with a reason the buyer may hear. A missing mandate, mandates that don't read as one chain and a
 * revoked key throw before anything is read or sent, as they do for an order. Anything else is left
 * alone or thrown, and nothing is signed.
 */

/** Why a listed quote was left alone, with nothing signed or sent. */
export type FundedQuoteLeft =
  /** The folder keeps no such quote signed by its key, so it isn't this agent's to accept. */
  | 'not_kept'
  /** The buyer's lock isn't one the SDK trusts, isn't the buyer's, or holds no such commitment. */
  | 'not_on_lock'
  /** The lock's reserve was released or cancelled, or is past its acceptance deadline. */
  | 'not_reserved'
  /** The lock holds a reserve under the commitment id that isn't the one the quote fixes. */
  | 'other_reserve'

/** What reading one funded quote came to. */
export type FundedQuoteStep =
  /**
   * The acceptance is on the buyer's lock. `acceptedIn` is null when an earlier run's acceptance
   * was already there.
   */
  | { step: 'accepted'; acceptedIn: Hex | null; standing: SellerStanding }
  /**
   * The agent declined with a reason its buyer may hear. `refusal` is the agent's own reason when
   * it differs, for the agent and nobody else.
   */
  | {
      step: 'declined'
      reason: DeclineReason
      refusal: ReasonCode | null
      standing: SellerStanding
    }
  | { step: 'left'; why: FundedQuoteLeft }

/** An acceptance Avow, the verifier, the relay or the lock refused, which signed or landed nothing. */
export class FundedQuoteRefused extends Error {
  readonly code: ReasonCode
  readonly layer: Extract<JobAcceptance, { ok: false }>['layer']
  constructor(code: ReasonCode, layer: FundedQuoteRefused['layer']) {
    super(`The acceptance was refused by ${layer}: ${code}`)
    this.name = 'FundedQuoteRefused'
    this.code = code
    this.layer = layer
  }
}

/** What accepting uses, which `sandboxServices` hands in and a test replaces. */
export interface FundedQuoteDeps {
  store: SandboxStore
  /** This business as Avow registered it to sell, with the key that signs its quotes. */
  seller: { businessId: string; account: Address; payee: Address; signingKey: Address }
  /** The service offer versions this folder publishes. */
  published(): Promise<readonly ServiceOfferVersion[]>
  sellerStanding(): Promise<SellerStanding>
  settlement: ServiceSettlement
  /** A reader of locks from the factories the SDK trusts. */
  chain: Pick<ChainReader, 'chainId' | 'lock' | 'backing'>
  /**
   * Changes the places the folder's sales hold, in the store's one turn. The change answers the
   * places to keep, or null to keep them as they are, and one that throws writes nothing.
   */
  places(change: (quoted: readonly Quoted[]) => Promise<Quoted[] | null>): Promise<void>
  /** Accepts on the buyer's lock, through Avow's authorization and the verifier's checks. */
  accept(reserve: AcceptableReserve): Promise<JobAcceptance>
  /** Tells Avow the acceptance is on the lock. */
  accepted(id: string, acceptedIn: Hex | null): Promise<void>
  /** Tells Avow the agent won't accept, with a reason its buyer may hear. */
  decline(id: string, reason: DeclineReason): Promise<void>
  now(): bigint
}

/** The name a funded quote's sale holds its place under, which no order has. */
export const fundedQuotePlace = (commitmentId: Hex) => `funded-quote-${commitmentId.toLowerCase()}`

/** Accepts the reserve one listed quote names, by the rule above. */
export async function acceptFundedQuote(
  deps: FundedQuoteDeps,
  listed: FundedFirmQuote,
): Promise<FundedQuoteStep> {
  const { seller } = deps
  // A revoked key or mandates that don't read throw here, before anything is read or sent.
  const standing = await deps.sellerStanding()
  // And so does a deployment that holds seller's mandates and none for this key.
  const held = mandateToHold(standing)

  // Only the folder's own copy of the quote is acted on.
  const now = deps.now()
  const kept = await keptFirmQuote(deps.store, listed.quote, { signingKey: seller.signingKey, now })
  if (!kept || kept.signed.message.seller !== seller.businessId) {
    return { step: 'left', why: 'not_kept' }
  }
  const q = kept.signed.message
  const { buyer } = listed

  // The buyer's lock, read directly. What Avow listed says only where to look.
  if (buyer.chainId !== deps.chain.chainId) return { step: 'left', why: 'not_on_lock' }
  const lock = await deps.chain.lock(buyer.lock)
  if (!lock?.fromFactory || !isAddressEqual(lock.account, buyer.account)) {
    return { step: 'left', why: 'not_on_lock' }
  }
  const backing = await deps.chain.backing(buyer.lock, q.commitmentId, 'buyer')
  if (!backing) return { step: 'left', why: 'not_on_lock' }
  const fixed =
    sameHex(backing.termsHash, q.termsHash) &&
    isAddressEqual(backing.supplier, seller.account) &&
    isAddressEqual(backing.supplierSigner, seller.signingKey) &&
    isAddressEqual(backing.payee, seller.payee)
  if (!fixed) return { step: 'left', why: 'other_reserve' }
  const place = fundedQuotePlace(q.commitmentId)
  if (backing.state === 'accepted') {
    // Only this signing key can have accepted it, so an earlier run did, and Avow hears it again.
    await deps.places(async (quoted) =>
      quoted.map((p) => (p.orderId === place ? { ...p, accepted: true } : p)),
    )
    await deps.accepted(listed.id, null)
    return { step: 'accepted', acceptedIn: null, standing }
  }
  if (backing.state !== 'reserved') return { step: 'left', why: 'not_reserved' }
  // This path is for a reserve the account's own key sent. One an agent's key funded has an order.
  if (!isAddressEqual(backing.fundingKey, PASSKEY_FUNDING_KEY)) {
    return { step: 'left', why: 'other_reserve' }
  }

  const decline = async (reason: DeclineReason, refusal: ReasonCode | null) => {
    await deps.decline(listed.id, reason)
    const step: FundedQuoteStep = {
      step: 'declined',
      reason,
      refusal: refusal === reason ? null : refusal,
      standing,
    }
    return step
  }

  // The offer in a kept quote counts only while this folder still publishes it.
  const published = await deps.published()
  const base = publishedOffer({ offer: kept.offer }, published)
  if (!base || base.supplier !== seller.businessId) {
    const replaced = published.some((v) => v.item.name === kept.offer.item.name)
    return decline(replaced ? 'offer.superseded' : 'offer.withdrawn', null)
  }
  // The terms are built here, from the folder's offer and the quote, and never taken from anyone.
  const version = proposedVersion(base, q)
  const terms = serviceOfferTerms(version, q.quantity, q.builtAt, deps.settlement)
  if (!sameHex(termsHash(terms, q.salt), q.termsHash)) {
    throw new Error(
      "The kept quote's terms no longer build to the hash it signed, so its reserve isn't accepted.",
    )
  }
  const facts = saleFacts(terms)
  if (!facts) throw new Error("The kept quote's terms aren't a service's.")
  if (terms.remedies.acceptBy <= now) return { step: 'left', why: 'not_reserved' }

  // The seller's mandate with the buyer known, and the day's capacity, in one change, so two
  // reserves read at once can't share the last place or both pass a limit.
  const sale: HeldSale = {
    orderId: place,
    terms,
    offer: version,
    buyer: buyer.businessId,
    signingKey: seller.signingKey,
  }
  let full: bigint | null = null
  try {
    await deps.places(async (quoted) => {
      const mandate = held?.chain.current.signed.message
      if (mandate && termsMovedFrom(base, null, q).some((t) => !mandate.negotiable.includes(t))) {
        throw new SellerMandateRefusal('seller_mandate.term_not_negotiable', 'sale')
      }
      await holdToMandate(deps.store, standing, sale, now)
      const taken = takePlace(
        quoted,
        {
          orderId: place,
          item: version.item.name,
          at: now,
          until: terms.remedies.acceptBy,
          accepted: false,
          hashes: [q.termsHash.toLowerCase() as Hex],
          sale: { units: facts.units, price: facts.price, deliverBy: facts.deliverBy },
        },
        version.rules.dailyCapacity,
        now,
      )
      if ('full' in taken) {
        full = taken.full
        return null
      }
      return taken.quoted
    })
  } catch (error) {
    if (!(error instanceof SellerMandateRefusal) || error.of !== 'sale') throw error
    return decline(supplierDeclineReason(error.reason), error.reason)
  }
  if (full !== null) return decline('capacity.exhausted', null)

  const accepted = await deps.accept({
    customer: { chainId: buyer.chainId, lock: buyer.lock },
    agreed: {
      commitmentId: q.commitmentId,
      termsHash: q.termsHash,
      category: facts.category,
      // Avow named the buyer and its mandate. The verifier holds both to Avow's authorization, to
      // the mandate the buyer's account signed and to the lock's own record.
      buyerBusinessId: buyer.businessId,
      mandateHash: buyer.mandateHash,
    },
    terms,
    also: (answer) => {
      // The quote was signed for one agent's key, which the buyer's mandate has to be for.
      if (!isAddressEqual(answer.authorization.message.agentKey, q.buyerKey)) {
        return 'firm_quote.mismatch'
      }
      const approval = answer.approval.message
      if (!isAddressEqual(approval.fundingKey, PASSKEY_FUNDING_KEY)) {
        return 'approval.mandate_mismatch'
      }
      // The lock takes a reserve only before its approval ends, so this one landed while the quote
      // stood.
      return approval.expiry > q.expiry ? 'firm_quote.expired' : null
    },
  })
  if (!accepted.ok) throw new FundedQuoteRefused(accepted.code, accepted.layer)
  await deps.places(async (quoted) =>
    quoted.map((p) => (p.orderId === place ? { ...p, accepted: true } : p)),
  )
  const acceptedIn = accepted.sent?.landed.transactionHash ?? null
  await deps.accepted(listed.id, acceptedIn)
  return { step: 'accepted', acceptedIn, standing }
}

/** What `sandboxServices` hands over so a folder's selling agent follows its funded quotes. */
export interface FundedQuoteWiring
  extends Pick<
    FundedQuoteDeps,
    'store' | 'published' | 'sellerStanding' | 'settlement' | 'places'
  > {
  context: Pick<
    MailboxContext,
    'needSupplier' | 'acceptReserve' | 'chain' | 'send' | 'deployment' | 'domain'
  >
  now(): bigint
}

/**
 * A folder's selling agent on its funded quotes: the list Avow keeps, the acceptance of one, and
 * the sender a quote goes out with when the agent says it follows them.
 */
export function fundedQuoteSelling(w: FundedQuoteWiring) {
  const { context } = w
  const domain = context.domain

  /**
   * The firm quotes Avow lists as funded and not yet accepted. A deployment whose setup page funds
   * no booking has no such route, and lists nothing.
   */
  async function funded(): Promise<FundedFirmQuote[]> {
    const { asSupplier } = context.needSupplier()
    return asSupplier({
      domain,
      path: SANDBOX_PATHS.firmQuoteFunded,
      body: {},
      read: (json) => {
        const read = firmQuoteFundedJson.safeParse(json)
        return read.success
          ? { ok: true as const, value: read.data.funded }
          : { ok: false as const, reason: 'message.invalid' as const }
      },
    }).catch((error: unknown) => {
      if (routeAbsent(error)) return []
      throw error
    })
  }

  function accept(listed: FundedFirmQuote): Promise<FundedQuoteStep> {
    const { asSupplier, signing, supplier } = context.needSupplier()
    const told = (json: unknown) => ({ ok: true as const, value: json })
    return acceptFundedQuote(
      {
        store: w.store,
        seller: {
          businessId: supplier.profile.businessId,
          account: supplier.profile.account,
          payee: supplier.profile.payee,
          signingKey: signing.address,
        },
        published: w.published,
        sellerStanding: w.sellerStanding,
        settlement: w.settlement,
        chain: context.chain,
        places: w.places,
        accept: context.acceptReserve,
        accepted: async (id, acceptedIn) => {
          await asSupplier({
            domain,
            path: SANDBOX_PATHS.firmQuoteFundedAccepted(id),
            body: { acceptedIn },
            read: told,
          })
        },
        decline: async (id, reason) => {
          const body: FirmQuoteFundedDecline = { reason }
          await asSupplier({
            domain,
            path: SANDBOX_PATHS.firmQuoteFundedDecline(id),
            body,
            read: told,
          })
        },
        now: w.now,
      },
      listed,
    )
  }

  /**
   * Sends a request the signing key signs that says this agent follows a reserve the buyer's
   * passkey funds. The header sits outside the signature and says only what the agent's software
   * does, so it grants nothing.
   */
  const sayingItFollows: ReturnType<typeof avowRequests> = (request) =>
    avowRequests({
      baseUrl: context.deployment.apiUrl,
      key: signingRequestKey(context.needSupplier().signing),
      retryFor: 120n,
      fetch: context.send,
      headers: { [PASSKEY_FUNDS_HEADER]: PASSKEY_FUNDS_READ },
    })(request)

  return { funded, accept, sayingItFollows }
}
