import {
  type ChainedTerms,
  checkSellerMandate,
  type OfferVersion,
  type ReasonCode,
  type SaleContent,
  type SaleCounterparty,
  type SellerCategory,
  type SellerLedger,
  type SellerMandateChain,
  type SellerMandateCheckInput,
  type SellerMoveInput,
  type ServiceOfferVersion,
  sellerMoveCheck,
  sellerOfferProblem,
  sellingLimitFor,
  TESTNET_DEMO_PROFILE,
  type Terms,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'

/**
 * A selling agent's own reading of its seller's mandate, and the checks it holds itself to before
 * it lists an offer or quotes a sale. A seller's mandate is the authority its business's
 * administrator signed for its signing key. An Avow deployment either holds seller's mandates or
 * holds none. Where it holds them, its API checks a sale against the key's newest one as well, and
 * a key it holds none for sells nothing until an administrator signs one. Where it holds none, the
 * agent's signing key is its only limit. No lock or keychain holds a seller to a mandate either
 * way, and every word here follows which answer Avow gave.
 */

/** A day, in seconds, which a sale's ledger and an offer's capacity count over. */
export const DAY = 86_400n

/**
 * What a selling agent is told where the Avow deployment it talks to holds no seller's mandates,
 * which it reads from the deployment not serving them.
 */
export const SELLER_MANDATES_OFF =
  "Avow holds no seller's mandates on this deployment, so it holds this agent to no seller's limit. The agent's signing key is its only limit, and it sells as it did before."

/** How an agent asks for a seller's mandate, which only its business's administrator signs. */
export const ASK_FOR_SELLER_MANDATE =
  "Ask for one with the request_seller_mandate tool, npx avow-sandbox ask-to-sell or the SDK's askToSell, with the limits your person sets. Only the administrator's passkey signs one."

/**
 * Why an agent sells nothing where Avow holds seller's mandates and none for its signing key, as
 * the start of a sentence a refusal ends with its reason code.
 */
export const SELLER_MANDATE_MISSING_WORDS =
  "Avow holds no seller's mandate for this agent's signing key, so the agent can't sell a service or a job until its business's administrator signs one"

/** What a selling agent is told where Avow holds seller's mandates and none for its signing key. */
export const SELLER_MANDATE_MISSING = `${SELLER_MANDATE_MISSING_WORDS}. ${ASK_FOR_SELLER_MANDATE}`

/**
 * Who else holds a seller to a mandate Avow serves. An agent reads a mandate only from a
 * deployment that holds seller's mandates, so these words are never said where Avow holds none.
 */
export const SELLER_MANDATE_HELD_BY =
  "Avow checks each service or job sale against it too, when the agent quotes and before it approves the buyer's reserve. No lock or keychain holds a seller to it."

/**
 * What is said of a request that reads as signed while Avow serves the agent no mandate. Only
 * what Avow serves says a mandate is in force, so a request's own state never does.
 */
export const SIGNED_AND_UNSERVED =
  "It reads as signed, and Avow holds no seller's mandate for this agent's signing key now, so this agent sells nothing."

/** What a selling agent is told when it acts under a seller's mandate. */
export const sellerMandateNotice = (hash: Hex) =>
  `This agent checked the sale against its seller's mandate ${hash}, which its own SDK holds it to. ${SELLER_MANDATE_HELD_BY}`

/**
 * Where a selling agent stands, by what Avow answered when the agent read its mandates.
 *
 * - `off`: the deployment holds no seller's mandates, so the agent sells as it did before, with
 *   its signing key as its only limit.
 * - `missing`: Avow holds seller's mandates and none for this key, so the agent sells nothing
 *   until an administrator signs one.
 * - `in_force`: the agent acts under its newest mandate, read as one chain the business account
 *   signed.
 */
export type SellerStanding =
  | { state: 'off'; notice: string }
  | { state: 'missing'; notice: string }
  | { state: 'in_force'; chain: SellerMandateChain; notice: string }

/** A standing with a mandate in force. */
export type MandateInForce = Extract<SellerStanding, { state: 'in_force' }>

/**
 * What a refusal is about: an offer or a sale the mandate doesn't allow, mandates that don't read,
 * or no mandate where Avow holds them.
 */
export type RefusalOf = 'offer' | 'sale' | 'chain' | 'missing'

const REFUSED: Record<RefusalOf, string> = {
  offer: "The seller's mandate doesn't allow this offer",
  sale: "The seller's mandate doesn't allow this sale",
  chain: "This agent couldn't read its seller's mandates, so it doesn't sell",
  missing: SELLER_MANDATE_MISSING_WORDS,
}

/**
 * A refusal by the agent's own reading of its seller's mandates, with the spec's reason for it.
 * One for a missing mandate says how to ask for one.
 */
export class SellerMandateRefusal extends Error {
  readonly reason: ReasonCode
  readonly of: RefusalOf
  constructor(reason: ReasonCode, of: RefusalOf) {
    super(`${REFUSED[of]} (${reason}).${of === 'missing' ? ` ${ASK_FOR_SELLER_MANDATE}` : ''}`)
    this.name = 'SellerMandateRefusal'
    this.reason = reason
    this.of = of
  }
}

/**
 * The mandate an offer or a sale is held to, or null where the deployment holds no seller's
 * mandates and the agent's signing key is its only limit. Where Avow holds seller's mandates and
 * none for the key it throws a refusal, since Avow refuses every such sale, so the agent stops
 * before it books, signs or sends anything for one.
 */
export function mandateToHold(standing: SellerStanding): MandateInForce | null {
  if (standing.state === 'in_force') return standing
  if (standing.state === 'off') return null
  throw new SellerMandateRefusal('seller_mandate.missing', 'missing')
}

/**
 * The hash of the mandate a quote's agreement names: the one in force, or null where the
 * deployment holds no seller's mandates. It throws as `mandateToHold` does, so no agreement is
 * signed for an agent that can't sell.
 */
export const namedMandateOf = (standing: SellerStanding): Hex | null =>
  mandateToHold(standing)?.chain.current.hash ?? null

/**
 * Throws a refusal when the mandate in force doesn't let the agent list this offer version, a
 * service's or a job's, or when Avow holds seller's mandates and none for the key. A job priced
 * where the mandate asks a person to decide is refused, since nothing lets a person approve a
 * job's sale yet.
 */
export function holdOffer(
  standing: SellerStanding,
  version: OfferVersion,
  signingKey: Address,
  now: bigint,
): void {
  const held = mandateToHold(standing)
  if (!held) return
  const reason = sellerOfferProblem({
    mandate: held.chain.current.signed.message,
    version,
    signingKey,
    revoked: false,
    now,
  })
  if (reason) throw new SellerMandateRefusal(reason, 'offer')
}

/** One sale this agent quoted, as its ledger counts it. */
export interface CountedSale {
  /** Whether it's a service or a job, which with its item says which line of limits governs it. */
  category: SellerCategory
  /** The item, by the name a service's offer gives it or the kind of work a job does. */
  item: string
  units: number
  /** The whole price, in micros. */
  price: bigint
  /** When the sale was quoted, in unix seconds. */
  at: bigint
  /** The last moment the agent can accept it, in unix seconds. */
  until: bigint
  /** When the terms say the sale is delivered by, in unix seconds. */
  deliverBy: bigint
  accepted: boolean
}

/**
 * What the ledger holds for a sale under the mandate, from the sales this agent quoted apart from
 * the one being checked. `unitsToday` counts the units of every sale quoted this UTC day that the
 * same line of limits governs and that can still bind the seller or already does. `outstanding`
 * counts the price of every sale that can still bind the seller, or binds it and isn't due yet.
 * The agent reads only its own folder, so a sale another agent made with the same key isn't here.
 */
export function ledgerFor(
  standing: MandateInForce,
  category: SellerCategory,
  item: string,
  sales: readonly CountedSale[],
  now: bigint,
): SellerLedger {
  const m = standing.chain.current.signed.message
  const line = sellingLimitFor(m, category, item)
  const dayStart = now - (now % DAY)
  const binding = (s: CountedSale) => s.accepted || s.until > now
  let unitsToday = 0
  let outstanding = 0n
  for (const s of sales) {
    if (!binding(s)) continue
    const sameLine = line !== null && sellingLimitFor(m, s.category, s.item) === line
    if (sameLine && s.at >= dayStart) unitsToday += s.units
    if (!s.accepted || s.deliverBy > now) outstanding += s.price
  }
  return { unitsToday, outstanding }
}

/** Why an order isn't accepted when its agreement names another mandate than the one in force. */
export const NAMED_MANDATE_CHANGED =
  "The order's agreement names another seller's mandate than the one in force now, or one that has ended, so the sale wasn't held to the mandate in force. This agent doesn't accept it, and the order lapses."

/**
 * Throws when the seller's mandate in force isn't the one a quote's agreement names, by its hash,
 * so an order is never accepted on an agreement that names a mandate the sale wasn't held to. An
 * agreement that names none matches only where the deployment holds no seller's mandates. Where
 * Avow holds them and none for the key, it throws the refusal for a missing mandate.
 */
export function holdToNamedMandate(standing: SellerStanding, named: Hex | undefined): void {
  const current =
    standing.state === 'in_force' ? standing.chain.current.hash.toLowerCase() : undefined
  if (named?.toLowerCase() !== current) throw new Error(NAMED_MANDATE_CHANGED)
  mandateToHold(standing)
}

/**
 * What every check of a sale this agent makes reads beside the sale's terms, offer and key: the
 * mandate in force, the buyer, the ledger, any sale a person approved, and Avow's testnet profile.
 * Avow's records of the buyer aren't open to a selling agent yet, so the buyer's country is unknown
 * and it counts as not having passed a business check.
 */
export function saleCheckBeside(
  held: MandateInForce,
  sale: { buyer: string; ledger: SellerLedger; approvedSale?: SaleContent | null },
  now: bigint,
): Omit<SellerMandateCheckInput, 'terms' | 'offer' | 'signingKey'> {
  const buyer: SaleCounterparty = {
    businessId: sale.buyer,
    country: null,
    passedBusinessCheck: false,
  }
  return {
    mandate: held.chain.current.signed.message,
    buyer,
    ledger: sale.ledger,
    approvedSale: sale.approvedSale ?? null,
    profile: TESTNET_DEMO_PROFILE,
    revoked: false,
    now,
  }
}

/**
 * Throws a refusal when the mandate in force doesn't let the agent agree to these terms, or when
 * Avow holds seller's mandates and none for the key. Avow's records of the buyer aren't open to a
 * selling agent yet, so the buyer's country is unknown and it counts as not having passed a
 * business check, which a mandate that excludes any country or requires a check refuses. A sale
 * the mandate hands to a person passes only as the exact sale `approvedSale` names, and is refused
 * as `approval.human_required` otherwise, so its agent can ask. A job is never approved this way,
 * so a job the mandate hands to a person is refused as `seller_mandate.job_approval_unavailable`.
 */
export function holdSale(
  standing: SellerStanding,
  sale: {
    terms: Terms | ChainedTerms
    /** The offer a service's terms book, or null for a job, which is sold from none. */
    offer: ServiceOfferVersion | null
    buyer: string
    signingKey: Address
    ledger: SellerLedger
    /**
     * The move in a negotiation thread the sale is agreed by, for a counter-offer or an
     * acceptance. The sale is then read with `sellerMoveCheck`, which also refuses a move on a
     * term the mandate doesn't let the agent move.
     */
    move?: Pick<SellerMoveInput, 'thread' | 'proposal'>
    /**
     * The sale a person approved under this mandate, which the caller read as approved, within
     * `SALE_APPROVAL_LASTS` of its approval and used by no other sale, or null for none.
     */
    approvedSale?: SaleContent | null
  },
  now: bigint,
): void {
  const held = mandateToHold(standing)
  if (!held) return
  const input = { ...saleCheckBeside(held, sale, now), signingKey: sale.signingKey }
  const verdict = sale.move
    ? sellerMoveCheck({ ...input, ...sale.move })
    : checkSellerMandate({ ...input, terms: sale.terms, offer: sale.offer })
  if (verdict.result === 'approved') return
  // A job books no offer version, so nothing a person approves names one.
  const job = verdict.result === 'needs_human' && sale.offer === null && !sale.move
  throw new SellerMandateRefusal(
    job ? 'seller_mandate.job_approval_unavailable' : verdict.reason,
    'sale',
  )
}
