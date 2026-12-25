import {
  type AvowDomain,
  type DeclineReason,
  digestOf,
  FIRM_QUOTE_LASTS,
  type FirmQuote,
  type FirmQuoteAnswerBody,
  type FirmQuoteAskStanding,
  firmQuoteAskProblem,
  firmQuoteTypedData,
  MESSAGE_VERSIONS,
  NO_BUSINESS_YET,
  negotiationRules,
  offerQuote,
  offerVersionId,
  proposedVersion,
  publishedOffer,
  type ReasonCode,
  SERVICE_ORDER_CLOCK_SKEW,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type ServiceTerms,
  type Signed,
  serviceOfferTerms,
  setupBookingLapse,
  supplierDeclineReason,
  termsHash,
  termsMovedFrom,
} from '@avow-finance/spec'
import { type Address, type Hex, zeroHash } from 'viem'
import { type BargainPolicy, sellerBargainMove } from './seller-bargain.js'
import { mandateToHold, SellerMandateRefusal, type SellerStanding } from './seller-mandate.js'

/**
 * A selling agent's answer to a firm quote ask: one signed quote, or one decline, to a buying agent
 * whose person has no business yet. It answers only when its developer opted in through
 * `BargainPolicy.firmQuotes`, and otherwise says nothing at all.
 *
 * The price is the one the bargaining rule in `seller-bargain.ts` picks for the buyer's ask as the
 * opening proposal of a thread, and every check a thread's move takes runs before anything is
 * signed: the offer is one this folder publishes, the terms are ones the offer lets a buyer agree
 * to, and the seller's mandate in force allows the sale and the terms it moves, counting what the
 * folder already sold. The buyer has no business yet, so the mandate reads it as a buyer no list
 * names, with no country and no business check, and a mandate that names its buyers, excludes any
 * country or requires a check refuses it. Where Avow holds seller's mandates and none for the key,
 * it stops before it signs or sends anything, as `sell` does.
 *
 * A quote holds no place in the offer's capacity and records no sale, so asks can't fill the
 * seller's day. The quote names the seller's mandate in force, and the sale is held to the newest
 * mandate again, with the buyer known, when the buyer orders it once its setup has landed.
 */

/** The buyer a seller's mandate reads a firm quote's sale with, from the spec. */
export { NO_BUSINESS_YET } from '@avow-finance/spec'

/** What answering an ask came to. */
export type FirmQuoteSellStep =
  /** The agent signed and sent a firm quote at this unit price, for this whole price. */
  | { step: 'quoted'; quote: Signed<FirmQuote>; total: bigint; standing: SellerStanding }
  /**
   * The agent declined with a reason its buyer hears. `refusal` is the agent's own reason when it
   * differs, for the agent and nobody else.
   */
  | {
      step: 'declined'
      reason: DeclineReason
      refusal: ReasonCode | null
      standing: SellerStanding | null
    }
  /**
   * Nothing was signed or sent: the developer didn't opt in, the ask was answered or lapsed, or it
   * leaves the buyer too little time to approve.
   */
  | { step: 'skipped'; why: 'not_opted_in' | 'answered' | 'lapsed' }

/** What answering uses, which `sandboxServices` hands in and a test replaces. */
export interface FirmQuoteSellingDeps {
  businessId: string
  /** The service offer versions this folder publishes. */
  published(): Promise<readonly ServiceOfferVersion[]>
  sellerStanding(): Promise<SellerStanding>
  signing: { address: Address; sign(p: { hash: Hex }): Promise<Hex> }
  settlement: ServiceSettlement
  /** The chain and factory a quote signs under. */
  factory: AvowDomain
  /**
   * Holds a sale to the mandate in force, counting every sale the folder quoted and recording
   * nothing, or throws its `SellerMandateRefusal`.
   */
  checkSale(
    standing: SellerStanding,
    sale: { askId: string; terms: ServiceTerms; offer: ServiceOfferVersion; buyer: string },
  ): Promise<void>
  /**
   * Whether this agent goes on to read the reserves a buyer's passkey funds on its quotes and
   * accepts them, as a listener does. A quote is then sent saying so, and Avow lets a passkey fund
   * only a quote that said it. An agent that answers one ask and stops leaves it out, since a
   * reserve that landed on its quote would wait on a seller that never looks.
   */
  followsPasskeyFunds?: boolean
  /**
   * Sends the one answer to Avow. `says.followsPasskeyFunds` is true only with a quote from an
   * agent that follows a reserve the buyer's passkey funds, and the sender then says so in
   * `PASSKEY_FUNDS_HEADER`.
   */
  answer(
    id: string,
    body: FirmQuoteAnswerBody,
    says: { followsPasskeyFunds: boolean },
  ): Promise<void>
  /** Keeps a quote the agent signed, with the offer it's on, so it quotes the order it fixes. */
  keep(quote: Signed<FirmQuote>, offer: ServiceOfferVersion): Promise<void>
  now(): bigint
}

/** The least time a quote leaves the buyer, below which the agent sends nothing. */
const LEAST_LEFT = 120n

const earliest = (a: bigint, b: bigint) => (a < b ? a : b)

/** Answers one firm quote ask, by the rule above. */
export async function sellFirmQuote(
  deps: FirmQuoteSellingDeps,
  standingAsk: FirmQuoteAskStanding,
  policy: BargainPolicy = {},
): Promise<FirmQuoteSellStep> {
  if (policy.firmQuotes !== true) return { step: 'skipped', why: 'not_opted_in' }
  if (standingAsk.answer.kind !== 'waiting') return { step: 'skipped', why: 'answered' }
  const now = deps.now()
  if (standingAsk.expiresAt <= now) return { step: 'skipped', why: 'lapsed' }
  const { ask } = standingAsk

  const decline = async (
    reason: DeclineReason,
    refusal: ReasonCode | null,
    standing: SellerStanding | null,
  ): Promise<FirmQuoteSellStep> => {
    await deps.answer(standingAsk.id, { decline: reason }, { followsPasskeyFunds: false })
    return { step: 'declined', reason, refusal: refusal === reason ? null : refusal, standing }
  }

  if (ask.builtAt > now + SERVICE_ORDER_CLOCK_SKEW) return { step: 'skipped', why: 'lapsed' }

  // Where Avow holds seller's mandates and none for this key, nothing is signed or sent.
  const standing = await deps.sellerStanding()
  const held = mandateToHold(standing)
  const mandate = held ? held.chain.current.signed.message : null

  // The offer in an ask is the buyer's copy, so only a version published here is quoted.
  const published = await deps.published()
  const base = publishedOffer({ offer: ask.offer }, published)
  if (!base || base.supplier !== deps.businessId) {
    const replaced = published.some((v) => v.item.name === ask.offer.item.name)
    return decline(replaced ? 'offer.superseded' : 'offer.withdrawn', null, standing)
  }
  // The buyer's ask, held to the offer as a thread's opening proposal is.
  const rules = negotiationRules(base)
  const asked = { quantity: ask.quantity, unitPrice: ask.unitPrice, leadTime: ask.leadTime }
  const unfit = firmQuoteAskProblem(base, asked)
  if (unfit === 'terms.not_negotiable' || unfit === 'quantity.out_of_range') {
    return decline(unfit, null, standing)
  }
  if (unfit) return decline('terms.not_negotiable', null, standing)

  // The rule's answer to the ask as the opening proposal of a thread, with no moves before it.
  const picked = sellerBargainMove({
    base,
    moves: [],
    head: { side: 'buyer', kind: 'propose', ...asked },
    proposals: 1,
    rules,
    mandate,
    policy,
  })
  if (picked.move === 'decline') return decline(picked.reason, null, standing)
  const change = picked.move === 'counter' ? picked.change : {}
  const agreed = {
    quantity: change.quantity ?? asked.quantity,
    unitPrice: change.unitPrice ?? asked.unitPrice,
    leadTime: change.leadTime ?? asked.leadTime,
  }
  // The buyer fixed the units, so a quote for others answers a different ask.
  if (agreed.quantity !== asked.quantity) return decline('quantity.out_of_range', null, standing)

  const version = proposedVersion(base, agreed)
  const terms = serviceOfferTerms(version, agreed.quantity, ask.builtAt, deps.settlement)
  // Every check of the seller's mandate a thread's move takes, with the buyer read as one with no
  // business yet, and the terms it moves held to what the mandate lets the agent move.
  try {
    if (
      mandate &&
      termsMovedFrom(base, null, agreed).some((t) => !mandate.negotiable.includes(t))
    ) {
      throw new SellerMandateRefusal('seller_mandate.term_not_negotiable', 'sale')
    }
    await deps.checkSale(standing, {
      askId: standingAsk.id,
      terms,
      offer: version,
      buyer: NO_BUSINESS_YET,
    })
  } catch (error) {
    if (!(error instanceof SellerMandateRefusal) || error.of === 'missing') throw error
    const reason = supplierDeclineReason(error.reason)
    return decline(reason, error.reason, standing)
  }

  // The quote stands no longer than the buyer's booking can be approved.
  const expiry = earliest(now + FIRM_QUOTE_LASTS, setupBookingLapse({ terms }))
  if (expiry <= now + LEAST_LEFT) return { step: 'skipped', why: 'lapsed' }
  const message: FirmQuote = {
    seller: deps.businessId,
    signingKey: deps.signing.address,
    baseOffer: offerVersionId(base),
    buyerKey: standingAsk.buyerKey,
    quantity: agreed.quantity,
    unitPrice: agreed.unitPrice,
    leadTime: agreed.leadTime,
    builtAt: ask.builtAt,
    commitmentId: ask.commitmentId,
    salt: ask.salt,
    termsHash: termsHash(terms, ask.salt),
    sellerMandate: held ? held.chain.current.hash : zeroHash,
    expiry,
  }
  const td = firmQuoteTypedData(message, deps.factory)
  const quote: Signed<FirmQuote> = {
    type: 'FirmQuote',
    schemaVersion: MESSAGE_VERSIONS.FirmQuote,
    chainId: deps.factory.chainId,
    lock: deps.factory.verifyingContract,
    message,
    signature: await deps.signing.sign({ hash: digestOf(td) }),
  }
  // Kept before it's sent, so an order the quote fixes is always found.
  await deps.keep(quote, base)
  await deps.answer(
    standingAsk.id,
    { quote },
    { followsPasskeyFunds: deps.followsPasskeyFunds === true },
  )
  return {
    step: 'quoted',
    quote,
    total: offerQuote(version, agreed.quantity).total,
    standing,
  }
}
