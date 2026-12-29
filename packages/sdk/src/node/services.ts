import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  type ApprovalRequest,
  type CommitmentReference,
  DECLINE_RETRY_MAX,
  DECLINE_RULES,
  type DeclineNext,
  type DeclineReason,
  discloseSection,
  formatUsd,
  isJobOfferVersion,
  type JobOfferVersion,
  type OfferListing,
  type OfferNegotiation,
  type OfferVersion,
  ORDER_DECLINES,
  type OrderDeclineRequest,
  offerIdOf,
  offerNegotiationProblem,
  offerVersionId,
  PAYMENT_ROUTES,
  type PaymentRoute,
  parseServiceOfferVersion,
  proposalTerms,
  quotedText,
  SERVICE_QUANTITY_MAX,
  type SellerMandateTerms,
  type ServiceOfferVersion,
  type ServiceOrder,
  type ServiceOrderRequest,
  sellerMandateTermsJson,
  serviceOfferQuote,
  shownText,
  supplierMayDecline,
  type ThreadOrder,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { sandboxAgent } from '../sandbox/agent.js'
import type { HeldBuy } from '../sandbox/held-price.js'
import { AlreadyBought, type BuyingIntent } from '../sandbox/intents.js'
import { STOPPED_AGENT } from '../sandbox/key-standing.js'
import type { OfferSearchInput } from '../sandbox/offer-search.js'
import type { AskedChange } from '../sandbox/requests.js'
import { SELLER_MANDATE_HELD_BY, SIGNED_AND_UNSERVED } from '../sandbox/seller-mandate.js'
import {
  canOrderAgain,
  type Published,
  type SandboxServices,
  type ServiceBuyOutcome,
  type ServiceBuyStep,
  type ServiceOfferDraft,
  sandboxServices,
} from '../sandbox/services.js'
import { receiptUrl, verifyUrl } from '../sandbox/session.js'
import { howToBargain, openTermsSentence, readOpenTerms } from './bargain.js'
import { bargainWayOut } from './guided-bargain.js'
import { takeIntentFlags } from './intent-input.js'
import { withNextStep } from './next-step.js'
import { readSearchArgs, searchSentences } from './offer-search.js'
import { fileStore } from './platform.js'
import { specSentence } from './spec-sentence.js'

/**
 * Services from a terminal, and the words the command line and the MCP server both say about an
 * offer and an order. A supplier's agent publishes an offer and hands the buyer's agent the file,
 * and the buyer's agent orders from that file.
 */

const HOUR = 3600
const DAY = 24 * HOUR

/** What an offer's inputs are called, in the units a person sets them in. */
export interface OfferInput {
  name?: unknown
  summary?: unknown
  /** Dollars for one unit. */
  price?: unknown
  evidence?: unknown
  /** What cancelling late can cost, as a percentage of the price. */
  late_cancellation_percent?: unknown
  /** What not being there to take delivery can cost, as a percentage of the price. */
  no_show_percent?: unknown
  lead_hours?: unknown
  max_per_booking?: unknown
  per_day?: unknown
  free_cancel_hours?: unknown
  payment?: unknown
  payment_due_days?: unknown
  /**
   * The terms open to bargaining, as `none` or any of price, quantity and lead-time separated by
   * commas. Left out, the offer opens nothing and reads exactly as one always did.
   */
  bargain?: unknown
  /** The shortest lead time a buyer may bargain for, in hours, when the lead time is open. */
  lead_hours_min?: unknown
  /** The longest lead time a buyer may bargain for, in hours, when the lead time is open. */
  lead_hours_max?: unknown
}

/** The most each input takes, so an offer always reads back from the folder it's kept in. */
export const MOST = { dollars: 1_000_000_000, hours: 24 * 365, days: 365 }

/** A number from zero to `most`, exact to `step`, or null. Left out, it's `otherwise`. */
export function amount(
  v: unknown,
  most: number,
  step: number,
  otherwise: number | null,
): number | null {
  if (v === undefined) return otherwise
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > most) return null
  // 12.345% or a price past six decimals would be rounded without saying so, so it's refused.
  const steps = v / step
  return Math.abs(steps - Math.round(steps)) < 1e-6 ? v : null
}

const CHARGES_ERROR =
  'Give both charges as percentages of the price from 0 to 100, to two decimals at most, what cancelling late can cost and what not being there to take delivery can cost.'

const textOr = (error: string) => (v: unknown) => {
  const t = typeof v === 'string' ? v.trim() : ''
  return t ? t : { error }
}
const charge = (v: unknown) => amount(v, 100, 0.01, null) ?? { error: CHARGES_ERROR }

/**
 * How each input a seller has to give reads, with the limits and the words it refuses an answer
 * with. `readOfferInput` reads them this way, and so does anything that asks for them one at a time.
 */
export const ASKED_INPUTS = {
  name: textOr('Name what the offer sells.'),
  summary: textOr('Say in a sentence what the buyer gets.'),
  evidence: textOr('Say what counts as delivery.'),
  price: (v: unknown) => {
    const price = amount(v, MOST.dollars, 0.000001, null)
    return price === null || price === 0
      ? {
          error: `Give the price of one unit in dollars, above zero, up to ${MOST.dollars.toLocaleString('en-US')} and to six decimals at most.`,
        }
      : price
  },
  late_cancellation_percent: charge,
  no_show_percent: charge,
  per_day: (v: unknown) =>
    amount(v, SERVICE_QUANTITY_MAX, 1, null) || {
      error: `Bookings a day are a whole number from 1 to ${SERVICE_QUANTITY_MAX}.`,
    },
} satisfies Partial<Record<keyof OfferInput, (v: unknown) => string | number | { error: string }>>

/**
 * An offer as its supplier sets it, in dollars, percentages, hours and days, turned into the draft
 * the template takes. Both charges are asked for, since they set the reserve a booking takes, and
 * nothing else has to be given. The template's own rules are checked when it's published.
 */
export function readOfferInput(input: OfferInput): ServiceOfferDraft | { error: string } {
  const name = ASKED_INPUTS.name(input.name)
  if (typeof name !== 'string') return name
  const summary = ASKED_INPUTS.summary(input.summary)
  if (typeof summary !== 'string') return summary
  const evidence = ASKED_INPUTS.evidence(input.evidence)
  if (typeof evidence !== 'string') return evidence
  const price = ASKED_INPUTS.price(input.price)
  if (typeof price !== 'number') return price
  const late = ASKED_INPUTS.late_cancellation_percent(input.late_cancellation_percent)
  if (typeof late !== 'number') return late
  const noShow = ASKED_INPUTS.no_show_percent(input.no_show_percent)
  if (typeof noShow !== 'number') return noShow
  const lead = amount(input.lead_hours, MOST.hours, 1 / 3600, 24)
  const free = amount(input.free_cancel_hours, MOST.hours, 1 / 3600, 0)
  const due = amount(input.payment_due_days, MOST.days, 1 / 86_400, 7)
  if (lead === null || free === null || due === null) {
    return { error: 'Hours run from zero to a year, and days to pay from zero to 365.' }
  }
  const most = amount(input.max_per_booking, SERVICE_QUANTITY_MAX, 1, 1)
  if (!most)
    return { error: `Units a booking are a whole number from 1 to ${SERVICE_QUANTITY_MAX}.` }
  const perDay = input.per_day === undefined ? 10 : ASKED_INPUTS.per_day(input.per_day)
  if (typeof perDay !== 'number') return perDay
  const route = input.payment === undefined ? 'transfer' : input.payment
  if (!(PAYMENT_ROUTES as readonly unknown[]).includes(route)) {
    return { error: `Payment is ${PAYMENT_ROUTES.join(' or ')}.` }
  }
  const draft: ServiceOfferDraft = {
    item: { name, summary },
    currency: 'USD',
    unitPrice: BigInt(Math.round(price * 1_000_000)),
    rules: {
      evidence,
      leadTime: BigInt(Math.round(lead * HOUR)),
      maxPerBooking: most,
      dailyCapacity: perDay,
      freeCancelWindow: BigInt(Math.round(free * HOUR)),
      lateCancellationBps: Math.round(late * 100),
      noShowBps: Math.round(noShow * 100),
      payment: { route: route as PaymentRoute, dueAfterDelivery: BigInt(Math.round(due * DAY)) },
    },
  }
  const negotiation = readNegotiation(input, draft.rules)
  if (negotiation === null) return draft
  return 'error' in negotiation ? negotiation : { ...draft, negotiation }
}

/**
 * What an offer opens to bargaining, read from the seller's answers and checked with the spec's
 * own rule for it, or null for an offer that opens nothing. Such an offer has no `negotiation`
 * field at all, so its id and its file stay byte for byte what they always were.
 */
function readNegotiation(
  input: OfferInput,
  rules: ServiceOfferDraft['rules'],
): OfferNegotiation | null | { error: string } {
  const banded = input.lead_hours_min !== undefined || input.lead_hours_max !== undefined
  const open = input.bargain === undefined ? { value: [] } : readOpenTerms(input.bargain)
  if ('error' in open) return { error: `The terms open to bargaining don't read. ${open.error}` }
  if (open.value.length === 0) {
    return banded
      ? { error: 'A lead time band is for an offer that opens lead-time to bargaining.' }
      : null
  }
  let leadTime: OfferNegotiation['leadTime'] = null
  if (open.value.includes('leadTime') || banded) {
    const min = amount(input.lead_hours_min, MOST.hours, 1 / 3600, null)
    const max = amount(input.lead_hours_max, MOST.hours, 1 / 3600, null)
    if (min === null || max === null) {
      return {
        error:
          'Give the shortest and the longest lead time a buyer may bargain for, in hours up to a year, when lead-time is open to bargaining.',
      }
    }
    leadTime = { min: BigInt(Math.round(min * HOUR)), max: BigInt(Math.round(max * HOUR)) }
  }
  const negotiation: OfferNegotiation = { open: open.value, leadTime }
  const problem = offerNegotiationProblem(negotiation, rules)
  return problem ? { error: problem } : negotiation
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** A length of time in the largest unit that reads whole, such as `2 hours` or `90 minutes`. */
export function span(seconds: bigint): string {
  const s = Number(seconds)
  if (s % DAY === 0) return count(s / DAY, 'day')
  if (s % HOUR === 0) return count(s / HOUR, 'hour')
  return count(Math.round(s / 60), 'minute')
}

const percent = (bps: number) => `${bps / 100}%`

/**
 * An offer in sentences, with every rule that sets what a booking costs and reserves, for a
 * service or a job. A server that leaves the `negotiate` tool out says so, and none is named.
 */
export function offerSentences(
  v: OfferVersion,
  has: { negotiate: boolean } = { negotiate: true },
): string[] {
  if (isJobOfferVersion(v)) return jobOfferSentences(v)
  const r = v.rules
  const charges = [
    r.lateCancellationBps > 0 ? `${percent(r.lateCancellationBps)} for cancelling late` : null,
    r.noShowBps > 0 ? `${percent(r.noShowBps)} for not being there to take delivery` : null,
  ].filter((c) => c !== null)
  return [
    `${quotedText(v.item.name)} from ${v.supplier}. ${shownText(v.item.summary)}.`.replace(
      /\.\.$/,
      '.',
    ),
    `${formatUsd(v.unitPrice)} a unit, up to ${count(r.maxPerBooking, 'unit')} a booking, delivered within ${span(r.leadTime)} of booking.`,
    `Delivery is shown by this evidence. ${shownText(r.evidence)}.`.replace(/\.\.$/, '.'),
    r.payment.route === 'transfer'
      ? `The price is paid by transfer within ${span(r.payment.dueAfterDelivery)} of the delivery deadline, and the reserve doesn't secure it.`
      : `The supplier invoices the price, due within ${span(r.payment.dueAfterDelivery)} of the delivery deadline, and the reserve doesn't secure it.`,
    `The supplier can charge ${charges.join(' and ')}, as a share of the whole price, and a booking reserves the larger.`,
    r.freeCancelWindow === 0n
      ? 'No booking is free to cancel.'
      : `Cancelling is free for ${span(r.freeCancelWindow)} after booking.`,
    ...(v.spec === undefined ? [] : [specSentence(v.spec)]),
    ...bargainSentences(v, has.negotiate),
  ]
}

/** What an offer opens to bargaining and what stands between that and a bargained booking. */
function bargainSentences(v: ServiceOfferVersion, withNegotiate: boolean): string[] {
  const open = openTermsSentence(v)
  return open ? [open, howToBargain(withNegotiate)] : []
}

/** A job offer in sentences, with every rule that sets what a job costs and reserves. */
function jobOfferSentences(v: JobOfferVersion): string[] {
  const r = v.rules
  const charges = [
    r.lateCancellationBps > 0 ? `${percent(r.lateCancellationBps)} for cancelling late` : null,
    r.noShowBps > 0 ? `${percent(r.noShowBps)} for not handing over the inputs` : null,
  ].filter((c) => c !== null)
  const { gpu, count: gpus, region } = v.compute
  return [
    `A job of ${quotedText(v.work.kind)} from ${v.supplier}. ${shownText(v.work.summary)}.`.replace(
      /\.\.$/,
      '.',
    ),
    `${formatUsd(v.price)} a job, run on ${count(gpus, shownText(gpu))} in ${shownText(region)}.`,
    `Work starts ${span(r.startAfter)} after the order and is delivered within ${span(r.turnaround)} of the start, and the supplier takes up to ${count(r.dailyCapacity, 'job')} a day.`,
    r.gracePeriod === 0n
      ? 'The buyer hands over the inputs by the start.'
      : `The buyer hands over the inputs within ${span(r.gracePeriod)} of the start.`,
    "The price is paid by transfer on delivery, and the reserve doesn't secure it.",
    `The supplier can charge ${charges.join(' and ')}, as a share of the price, and a job reserves the larger.`,
    'Cancelling is free until work starts.',
  ]
}

/** What booking a quantity of an offer comes to, in a sentence. */
export function bookingSentence(v: ServiceOfferVersion, quantity: number): string {
  const quote = serviceOfferQuote(v, quantity)
  return `${count(quantity, 'unit')} of ${quotedText(v.item.name)} from ${v.supplier} costs ${formatUsd(quote.total)} and reserves ${formatUsd(quote.reserve)}.`
}

/**
 * The receipt anyone can open for a funded order's commitment, or null before it's funded. It
 * shows the terms' subject, which says what was bought and by when, and nothing of the price or the
 * buyer's mandate.
 */
export const orderReceipt = (order: ServiceOrder): string | null =>
  order.status === 'reserved' || order.status === 'accepted'
    ? receiptUrl({
        reference: orderReference(order),
        subject: discloseSection(order.quote.terms, order.quote.salt, 'subject'),
        fundedIn: order.reserve.fundedIn,
      })
    : null

/**
 * The receipt for a funded thread order's commitment, or null before it's funded. It carries what
 * any receipt carries: where the commitment sits, the agreed terms' subject and the funding
 * transaction. The subject opens with its own salt, derived from the salt of the supplier's quote
 * the agreed terms hash under, so it opens that section alone. It carries no thread, so no offer,
 * counter-offer, price or terms' salt leaves the buyer through it, and the bargaining stays in the
 * agent's report to its own person.
 */
export function threadReceipt(order: ThreadOrder): string | null {
  if (order.status !== 'reserved' && order.status !== 'accepted') return null
  const { thread } = order
  const accept = thread.moves.findLast((m) => m.move.kind === 'accept')?.move
  // An acceptance follows the proposal it accepts, so the newest proposal is the agreed one.
  const proposal = thread.moves.findLast(
    (m) => m.move.kind === 'propose' || m.move.kind === 'counter',
  )?.move
  const quote =
    accept && thread.moves.find((m) => m.quote?.agreement.termsHash === accept.termsHash)?.quote
  if (!accept || !proposal || !quote) return null
  const terms = proposalTerms(thread.base, proposal, thread.settlement)
  return receiptUrl({
    reference: {
      kind: 'commitment',
      chainId: order.buyer.chainId,
      lock: order.buyer.lock,
      commitmentId: accept.commitmentId,
      side: 'buyer',
      termsHash: accept.termsHash,
    },
    subject: discloseSection(terms, quote.salt, 'subject'),
    fundedIn: order.reserve.fundedIn,
  })
}

/** The link anyone can open to check a funded order's commitment, or null before it's funded. */
export const orderLink = (order: ServiceOrder): string | null =>
  order.status === 'reserved' || order.status === 'accepted'
    ? verifyUrl(orderReference(order))
    : null

/** Where a funded order's commitment sits on the buyer's lock, as a link names it. */
const orderReference = (
  order: Extract<ServiceOrder, { status: 'reserved' | 'accepted' }>,
): CommitmentReference => ({
  kind: 'commitment',
  chainId: order.buyer.chainId,
  lock: order.buyer.lock,
  commitmentId: order.commitmentId,
  side: 'buyer',
  termsHash: order.quote.agreement.termsHash,
})

/**
 * Where an order stands, in a sentence a person or a model can act on. With `quoted`, the item's
 * name, which its seller wrote, is in quotes, for a report that tells the model to read words in
 * quotes as the seller's description.
 */
export function orderSentence(order: ServiceOrder, o: { quoted?: boolean } = {}): string {
  const item = o.quoted ? quotedText(order.offer.item.name) : shownText(order.offer.item.name)
  const what = `Order ${order.orderId}, ${count(order.quantity, 'unit')} of ${item} from ${order.offer.supplier} for ${order.buyer.businessId}`
  if (order.status === 'requested') {
    return `${what}, waits for the supplier's quote until ${new Date(Number(order.expiry) * 1000).toISOString()}. Nothing is reserved.`
  }
  // Avow's copy of an ended order knows of no reserve until the buyer's agent reports it.
  const none = 'quote' in order && order.quote ? 'no reserve reported' : 'nothing reserved'
  if (order.status === 'expired') return `${what}, lapsed with ${none}.`
  if (order.status === 'declined') {
    return `${what}, was declined by the supplier with ${none}. ${declineSentence(order.decline)}`
  }
  if (order.status === 'withdrawn') return `${what}, was withdrawn by the buyer with ${none}.`
  if (order.status === 'quoted') return `${what}, is quoted and waits for the buyer to fund it.`
  if (order.status === 'reserved') {
    return `${what}, is funded and waits for the supplier to accept by ${new Date(Number(order.reserve.acceptBy) * 1000).toISOString()}.`
  }
  return `${what}, is accepted.`
}

/** What a decline's next step tells the agent that reads it to do. */
const NEXT_WORDS: Record<DeclineNext, string> = {
  retry_later: 'Send the order again later.',
  change_order:
    'This order as it stands won’t be taken, so send a different one. Never send the same one again unchanged.',
  choose_another: 'This business won’t take the order, so look for another one.',
  none: 'There is nothing to answer.',
}

/**
 * What a decline says, from its reason code and typed fields alone, since it carries no words the
 * other side wrote. A replaced offer's current version is named by its id and price, and the agent
 * reads and checks it as any offer it has never seen before it orders it. A time to ask again is
 * advice, and nothing holds either side to it.
 */
export function declineSentence(decline: OrderDeclineRequest): string {
  const parts = [`Reason code ${decline.reason}.`, NEXT_WORDS[DECLINE_RULES[decline.reason].next]]
  if (decline.retryAt !== null) {
    parts.push(
      `The supplier suggests asking again after ${new Date(Number(decline.retryAt) * 1000).toISOString()}.`,
    )
  }
  if (decline.available !== null)
    parts.push(`The supplier would take ${count(decline.available, 'unit')}.`)
  if (decline.current) {
    parts.push(
      `The offer was replaced by version ${offerVersionId(decline.current)} at ${formatUsd(decline.current.unitPrice)} a unit. Check that version as a new offer before ordering it.`,
    )
  }
  return parts.join(' ')
}

/** A unix time in seconds, written as ISO 8601. */
const isoAt = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString()

/** What sending an order again, because the supplier hadn't answered, says. */
export function orderedAgainSentence(
  step: Extract<ServiceBuyStep, { step: 'ordered_again' }>,
): string {
  return `The supplier hadn't answered order ${step.replaces} yet, so it was withdrawn and the same order was sent again as order ${step.order.orderId}, which waits for a quote until ${isoAt(step.order.expiry)}. Nothing is reserved until a quote is funded.`
}

/** How buying ended, in a sentence. */
export function outcomeSentence(outcome: ServiceBuyOutcome): string {
  if (canOrderAgain(outcome)) {
    return `The supplier hasn't answered yet, and nothing was reserved. You can send the same order again for purchase ${outcome.againFor} before ${isoAt(outcome.orderAgainBefore)}.`
  }
  if (outcome.ok) return 'The supplier accepted, so the commitment stands.'
  if (outcome.asked) return unapprovedSentence(outcome.asked)
  if (outcome.order.status === 'declined') {
    return `The supplier declined the order, and nothing was reserved. ${declineSentence(outcome.order.decline)}`
  }
  if (outcome.order.status === 'withdrawn')
    return 'You withdrew the order, and nothing was reserved.'
  if (outcome.reason === 'order.expired') return 'The order lapsed, and nothing was reserved.'
  if (outcome.reason === 'acceptance.missed') {
    return "The supplier didn't accept in time, so the reserve goes back to the business."
  }
  if (outcome.reason === 'approval.human_invalid') return APPROVAL_RAN_OUT
  return outcome.order.status === 'reserved'
    ? `The order stopped after it was funded, with reason code ${outcome.reason}.${outcome.reason === 'agent.revoked' ? ` ${STOPPED_AGENT}` : ''}`
    : `The order was refused with reason code ${outcome.reason}, and nothing was reserved.${askAgainWords(outcome)}`
}

/** When the agent can ask its person again, for an ask Avow refused as too soon. */
export const askAgainWords = ({ askAgainAt }: { askAgainAt?: bigint }): string =>
  askAgainAt === undefined
    ? ''
    : ` This agent can ask your person about a booking like it again after ${isoAt(askAgainAt)}.`

/** What a person hears when their approval no longer covered the booking by the time it was funded. */
export const APPROVAL_RAN_OUT =
  "Not booked. Your person's approval ran out before the seller answered the order, so nothing was reserved. Ask them again if they still want it."

/** What a booking's request came to, for one the administrator can't approve any more. */
const NOT_APPROVED: Partial<Record<ApprovalRequest['status']['state'], string>> = {
  declined: 'Your person declined this booking',
  expired: 'Nobody approved this booking in time',
  stale: "Your agent's mandate changed after it asked about this booking",
}

/** Why a booking put to a person ended with nothing reserved, for an order or a thread alike. */
export const unapprovedSentence = ({ request }: AskedChange): string =>
  `${NOT_APPROVED[request.status.state] ?? "The approval doesn't cover this booking any more"}, so nothing was reserved. Ask your person before you try again.`

/** What a person hears when they approved a booking its seller could no longer make. */
export const SOLD_OUT_WHILE_DECIDING =
  'Not booked. The seller sold out while your person was deciding, and nothing was reserved.'

/** Whether an order ended because its seller had none left. */
export const soldOut = (outcome: ServiceBuyOutcome): boolean =>
  !outcome.ok &&
  outcome.order.status === 'declined' &&
  outcome.order.decline.reason === 'capacity.exhausted'

/**
 * What a booking says while a person decides it, for an order or a thread alike. An approval books
 * this one booking and changes no limit, and the agent funds it by itself once it comes.
 */
export const awaitingPersonSentence = ({ request }: AskedChange): string =>
  `Nothing is booked yet. Your person decides this one booking, since your agent's mandate asks them before a booking like it, and it lapses at ${isoAt(request.expiresAt)}. Your agent books it by itself once they approve, and none of its limits change.`

/** What a terminal prints once a booking is put to a person, while the command waits on them. */
export const askedLine = (asked: AskedChange): string =>
  `${awaitingPersonSentence(asked)} They approve or decline it with their passkey here, and the link grants nothing by itself: ${asked.link}`

/** A booking's request as an answer's JSON carries it, while it waits and after. */
export const personFacts = ({ request, link }: AskedChange) => ({
  request: request.id,
  state: request.status.state,
  link,
  expiresAt: Number(request.expiresAt),
})

/**
 * The reason code a buy that ended without a commitment names for its buyer: the supplier's reason
 * for a decline, or the code the order stopped with. Null when the buy went through, when the
 * buyer withdrew it, and when the supplier only hasn't answered yet.
 */
export function outcomeRefusal(outcome: ServiceBuyOutcome): string | null {
  // A booking a person didn't approve, or approved too late, says its whole next step itself.
  if (!outcome.ok && outcome.reason === 'approval.human_invalid') return null
  if (outcome.ok || canOrderAgain(outcome) || outcome.asked) return null
  if (outcome.order.status === 'declined') return outcome.order.decline.reason
  return outcome.order.status === 'withdrawn' ? null : outcome.reason
}

/** An offer read from what a supplier shared, as an object or as its JSON text. */
export function readSharedOffer(shared: unknown): ServiceOfferVersion | null {
  let json = shared
  if (typeof shared === 'string') {
    try {
      json = JSON.parse(shared)
    } catch {
      return null
    }
  }
  const offer = parseServiceOfferVersion(json)
  return offer.ok ? offer.value : null
}

/** An offer read from the file a supplier's agent wrote, or the reason it can't be read. */
export function readOfferFile(file: string): ServiceOfferVersion {
  let text: string
  try {
    text = readFileSync(resolve(file), 'utf8')
  } catch {
    throw new RangeError(`There's no file ${file} to read the offer from.`)
  }
  const offer = readSharedOffer(text)
  if (!offer) throw new RangeError(`${file} doesn't hold an offer the service template takes.`)
  return offer
}

/**
 * The unfinished order this agent already sent for an offer and quantity, to pick up. One past its
 * expiry is left alone, since a new order is what's wanted then.
 */
export async function unfinishedFor(
  services: Pick<SandboxServices, 'unfinished'>,
  offer: ServiceOfferVersion,
  quantity: number,
): Promise<ServiceOrderRequest | null> {
  const id = offerVersionId(offer)
  const now = BigInt(Math.floor(Date.now() / 1000))
  const left = (await services.unfinished()).find(
    (r) => r.quantity === quantity && r.expiry > now && offerVersionId(r.offer) === id,
  )
  return left ?? null
}

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
}

/** The flags `offer publish` takes, each with the input it sets and whether it's a number. */
const PUBLISH_FLAGS: Record<string, [keyof OfferInput, 'text' | 'number']> = {
  '--name': ['name', 'text'],
  '--summary': ['summary', 'text'],
  '--price': ['price', 'number'],
  '--evidence': ['evidence', 'text'],
  '--late-cancellation': ['late_cancellation_percent', 'number'],
  '--no-show': ['no_show_percent', 'number'],
  '--lead-hours': ['lead_hours', 'number'],
  '--max': ['max_per_booking', 'number'],
  '--per-day': ['per_day', 'number'],
  '--free-cancel-hours': ['free_cancel_hours', 'number'],
  '--payment': ['payment', 'text'],
  '--due-days': ['payment_due_days', 'number'],
  '--bargain': ['bargain', 'text'],
  '--lead-hours-min': ['lead_hours_min', 'number'],
  '--lead-hours-max': ['lead_hours_max', 'number'],
}

/** What `offer publish` was given, read from its flags, or why it can't run. */
export function readPublishArgs(args: readonly string[]): OfferInput | { error: string } {
  const input: OfferInput = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    const known = Object.hasOwn(PUBLISH_FLAGS, flag) ? PUBLISH_FLAGS[flag] : undefined
    if (!known) return { error: `offer publish doesn't take ${flag}` }
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    if (known[1] === 'number' && !/^[0-9]+(\.[0-9]+)?$/.test(value)) {
      return { error: `${flag} takes a number` }
    }
    input[known[0]] = known[1] === 'number' ? Number(value) : value
  }
  return input
}

const fileName = (name: string) =>
  `${
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'offer'
  }.offer.json`

/** The `offer` verbs that act on Avow's listing of one version, named by its id. */
const AVOW_VERBS = ['list-with-avow', 'withdraw-from-avow'] as const
const OFFER_VERBS = [
  'publish',
  'list',
  'withdraw',
  ...AVOW_VERBS,
  'listed-with-avow',
  'search',
] as const
type OfferVerb = (typeof OFFER_VERBS)[number]
const isOfferVerb = (v: string | undefined): v is OfferVerb =>
  (OFFER_VERBS as readonly (string | undefined)[]).includes(v)

/** What `offer` was asked to do, read from its arguments before the folder is read. */
export type OfferAsk =
  | { verb: 'publish'; draft: ServiceOfferDraft }
  | { verb: 'list' | 'listed-with-avow' }
  | { verb: 'withdraw' | (typeof AVOW_VERBS)[number]; id: Hex }
  | { verb: 'search'; search: OfferSearchInput }

/** What `offer` was asked to do, or why it can't run, so a mistyped flag is the first thing said. */
export function readOfferArgs(args: readonly string[]): OfferAsk | { error: string } {
  const [verb, ...rest] = args
  if (!isOfferVerb(verb)) {
    return { error: `offer takes ${OFFER_VERBS.slice(0, -1).join(', ')} or ${OFFER_VERBS.at(-1)}` }
  }
  if (verb === 'publish') {
    const input = readPublishArgs(rest)
    if ('error' in input) return input
    const draft = readOfferInput(input)
    return 'error' in draft ? draft : { verb, draft }
  }
  if (verb === 'search') {
    const search = readSearchArgs(rest)
    return 'error' in search ? search : { verb, search }
  }
  if (verb === 'list' || verb === 'listed-with-avow') {
    return rest.length === 0 ? { verb } : { error: `offer ${verb} takes nothing more` }
  }
  const [id, ...more] = rest
  if (!id || more.length > 0 || !/^0x[0-9a-fA-F]{64}$/.test(id)) {
    return { error: `offer ${verb} takes the id of an offer` }
  }
  return { verb, id: id as Hex }
}

/**
 * `avow-sandbox offer publish | list | withdraw <id>`, which keep offers in `.avow`, and
 * `list-with-avow <id> | withdraw-from-avow <id> | listed-with-avow`, which list a published
 * version in Avow's directory, take it away and show what Avow lists. Publishing writes the offer
 * to a file beside `.avow`, which is what a buyer's agent orders from, and sends nothing to Avow.
 * `search` is the buyer's side, which searches Avow's directory under the agent's mandate.
 */
export async function offerCommand(args: readonly string[]): Promise<void> {
  const ask = readOfferArgs(args)
  if ('error' in ask) return fail(ask.error)
  if (ask.verb === 'search') {
    // A search is the buyer's, signed by the agent's key under the mandate it holds.
    const agent = await sandboxAgent({ store: fileStore(), session: null })
    const outcome = await agent.searchOffers(ask.search)
    console.log(searchSentences(outcome).join('\n'))
    return
  }
  const services = await sandboxServices({ store: fileStore() })
  if (ask.verb === 'list') {
    const published = await services.published()
    if (published.length === 0) console.log('This business has published no offers.')
    for (const version of published) {
      console.log(`${offerIdOf(version)}\n  ${offerSentences(version).join('\n  ')}`)
    }
    return
  }
  if (ask.verb === 'list-with-avow') {
    const listed = await services.listWithAvow(ask.id)
    if (!listed.ok) return fail(listed.notice)
    console.log(listedLines(listed.listing).join('\n'))
    return
  }
  if (ask.verb === 'withdraw-from-avow') {
    const { id } = await services.withdrawFromAvow(ask.id)
    console.log(
      `Avow no longer lists ${id}. It stays published here, and a booking already accepted stands.`,
    )
    return
  }
  if (ask.verb === 'listed-with-avow') {
    const listed = await services.listedWithAvow()
    if (listed.length === 0) console.log('Avow lists no offers for this business.')
    for (const { id, version } of listed) {
      console.log(`${id}\n  ${offerSentences(version).join('\n  ')}`)
    }
    return
  }
  if (ask.verb === 'withdraw') {
    const gone = await services.withdraw(ask.id)
    console.log(
      gone
        ? 'Withdrawn. An order for it is no longer quoted, and a booking already accepted stands.'
        : 'This business has no published offer with that id.',
    )
    return
  }
  if (ask.verb !== 'publish') return
  const draft = ask.draft
  const published = await services.publish(draft).catch((error: unknown) => {
    const way = bargainWayOut(error, draft, askToBargain)
    if (way) return fail(way)
    throw error
  })
  console.log(
    [
      ...publishedLines(published, writeOfferFile(published.version)),
      'Run npx avow-sandbox listen here to quote and accept the orders that come.',
    ].join('\n'),
  )
}

/** The command that asks for a mandate replacing the one in force, with these terms open. */
export const askToBargain = (answer: string) =>
  `To ask your administrator for a mandate that replaces it, with every other limit as it stands and those terms open to bargaining, run npx avow-sandbox ask-to-sell --may-bargain ${answer}.`

/** What listing a version with Avow says, once Avow has taken it. */
export function listedLines(listing: OfferListing): string[] {
  return [
    `Listed offer ${listing.id} with Avow, checked against seller's mandate ${listing.sellerMandate}.`,
    ...(listing.replaced ? [`It replaces ${listing.replaced}, which Avow no longer lists.`] : []),
    "Avow holds it as the item's current listing. A listing grants nothing, and every order is checked again.",
  ]
}

/**
 * Writes a published offer to the file a buyer's agent orders from, in the working folder beside
 * `.avow`, and answers with where it went.
 */
export function writeOfferFile(version: ServiceOfferVersion): string {
  const file = resolve(fileName(version.item.name))
  writeFileSync(file, `${JSON.stringify(toWire(version), null, 2)}\n`)
  return file
}

/**
 * What publishing an offer says: its id, where the seller stands, the offer and how to order it.
 * An agent that can't sell yet is told to hand the offer on once its seller's mandate is signed.
 */
export function publishedLines(published: Published<ServiceOfferVersion>, file: string): string[] {
  const { version, id, standing } = published
  // Guided setup is the next step for an agent Avow holds no seller's mandate for.
  const hand =
    standing?.state === 'missing'
      ? "Run npx avow-sandbox ask-to-sell for guided setup of the seller's mandate. Once it's signed, give that file to a buyer's agent"
      : "Give that file to a buyer's agent"
  return [
    `Published offer ${id}.`,
    ...(standing ? [standing.notice] : []),
    ...offerSentences(version),
    `The offer is in ${file}. ${hand}, which orders with`,
    `  npx avow-sandbox order --offer ${fileName(version.item.name)} --quantity 1`,
  ]
}

/** Whether `order` orders from a service offer, which `--offer` names, or the demo job. */
export const ordersService = (args: readonly string[]): boolean => args.includes('--offer')

/** Whether `ask-to-sell` asks with terms written whole, which `--terms` names, or runs guided setup. */
export const asksWithTerms = (args: readonly string[]): boolean => args.includes('--terms')

/** What `order --offer` takes, read from its arguments, or why it can't run. */
export function readServiceOrderArgs(
  args: readonly string[],
): { offer: string; quantity: number; expiresIn: bigint | null } | { error: string } {
  let offer: string | null = null
  let quantity = 1
  let expiresIn: bigint | null = null
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    if (flag === '--offer') offer = value
    else if (flag === '--quantity' && /^[1-9][0-9]{0,6}$/.test(value)) quantity = Number(value)
    else if (flag === '--quantity') return { error: '--quantity takes a whole number of units' }
    else if (flag === '--expires-in' && /^[1-9][0-9]{0,4}$/.test(value)) expiresIn = BigInt(value)
    else if (flag === '--expires-in') return { error: '--expires-in takes whole seconds' }
    else return { error: `order doesn't take ${flag} with --offer` }
  }
  if (!offer) return { error: 'order needs --offer, the file the supplier gave you' }
  return { offer, quantity, expiresIn }
}

/**
 * `avow-sandbox order --offer <file> [--quantity n]`. Orders units of a supplier's offer and sees
 * the order through: waits for the quote, checks it against the order, funds the commitment under
 * the agent's mandate and waits for the acceptance. An order for the same offer and quantity this
 * agent sent and didn't see through is picked up instead.
 */
export async function orderServiceCommand(args: readonly string[]): Promise<void> {
  const { intent, rest } = takeIntentFlags(args)
  const read = readServiceOrderArgs(rest)
  if ('error' in read) return fail(read.error)
  let text: string
  try {
    text = readFileSync(resolve(read.offer), 'utf8')
  } catch {
    return fail(`There's no file ${read.offer} to read the offer from.`)
  }
  const offer = readSharedOffer(text)
  if (!offer) return fail(`${read.offer} doesn't hold an offer the service template takes.`)
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const services = await sandboxServices({ store: fileStore() })
  console.log(bookingSentence(offer, read.quantity))
  const left = await unfinishedFor(services, offer, read.quantity)
  if (left) console.log(`Picking up order ${left.orderId}, sent before this agent stopped.`)
  const order = { offer, quantity: read.quantity, ...intent }
  const refused = await seeOrderThrough(services, left ? { resume: left.orderId } : order, {
    ...(read.expiresIn === null ? {} : { expiresIn: read.expiresIn }),
    signal: stop.signal,
    onCarriedOn: () => console.log('You already asked for this, so that booking is carried on.'),
    onStep: (step) => {
      if (step.step === 'ordered') console.log(orderSentence(step.order))
      else if (step.step === 'ordered_again') console.log(orderedAgainSentence(step))
      else if (step.step === 'quoted') console.log('Quoted. Checking the terms against the order.')
      else if (step.step === 'asked') console.log(askedLine(step.asked))
      else if (step.step === 'reserved') console.log('Funded. Waiting for the supplier to accept.')
      else console.log('Accepted.')
    },
  })
  if (refused !== null) fail(refused)
}

/**
 * Orders units of an offer, or carries an order on, and answers with what to say when it ended with
 * nothing booked, or null once the seller accepted. An order a person decides is put to them while
 * the seller holds its price, before it goes out. One given a life of its own goes the usual way.
 * The same order asked for again, after a run that stopped while they decided, is carried on.
 */
export async function seeOrderThrough(
  services: Pick<SandboxServices, 'buy' | 'orderAtHeldPrice' | 'carryHeldPrice'>,
  order: ({ offer: ServiceOfferVersion; quantity: number } & BuyingIntent) | { resume: string },
  see: {
    expiresIn?: bigint
    signal?: AbortSignal
    pollEvery?: number
    onStep?: (step: ServiceBuyStep) => void
    /** Runs when the order asked for is a booking an earlier run left with the person. */
    onCarriedOn?: () => void
  },
): Promise<string | null> {
  const { expiresIn, onCarriedOn, ...seeing } = see
  try {
    if (!('resume' in order) && expiresIn === undefined) {
      const decided = await services.orderAtHeldPrice({ ...order, ...seeing })
      if (decided.kind !== 'no_hold') return heldEndedWith(decided)
    }
    const life = expiresIn === undefined ? {} : { expiresIn }
    return endedWith(await services.buy({ ...order, ...life, ...seeing }))
  } catch (error) {
    if (!(error instanceof AlreadyBought) || error.earlier.likeness !== 'same') throw error
    const waits = error.earlier.order
    if (error.earlier.state !== 'under_way' || waits?.kind !== 'held') throw error
    onCarriedOn?.()
    return heldEndedWith(await services.carryHeldPrice(waits.orderId, seeing))
  }
}

/** What to say of a booking a person decided at a held price, or null once the seller accepted. */
function heldEndedWith(decided: HeldBuy): string | null {
  if (decided.kind === 'no_hold') return null
  if (decided.kind === 'unapproved') return unapprovedSentence(decided.asked)
  return soldOut(decided.outcome) ? SOLD_OUT_WHILE_DECIDING : endedWith(decided.outcome)
}

const endedWith = (outcome: ServiceBuyOutcome): string | null =>
  outcome.ok ? null : withNextStep(outcomeSentence(outcome), outcomeRefusal(outcome))

/** The terms file `ask-to-sell` names, or what's wrong with its arguments. */
export function readAskToSellArgs(args: readonly string[]): { file: string } | { error: string } {
  const at = args.indexOf('--terms')
  const file = at >= 0 ? args[at + 1] : undefined
  const unknown = args.filter((_, i) => i !== at && i !== at + 1)
  if (!file || file.startsWith('--') || unknown.length > 0) {
    return { error: 'ask-to-sell takes --terms <file>' }
  }
  return { file }
}

/** A seller's mandate's terms from the text of a file, or what's wrong with it. */
export function readTermsText(
  file: string,
  text: string,
): { terms: SellerMandateTerms } | { error: string } {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { error: `${file} doesn't hold JSON` }
  }
  const terms = sellerMandateTermsJson.safeParse(json)
  return terms.success
    ? { terms: terms.data }
    : {
        error: `${file} doesn't hold a seller's mandate's terms as the spec writes them, with amounts and times as decimal strings`,
      }
}

/** What `ask-to-sell` uses beyond its arguments, which a test replaces. */
export interface AskToSellDeps {
  services: () => Promise<
    Pick<SandboxServices, 'askToSell' | 'awaitSellRequest' | 'sellerStanding'>
  >
  readFile: (file: string) => string
  log: (line: string) => void
  fail: (message: string) => void
  signal: AbortSignal
}

/**
 * `avow-sandbox ask-to-sell --terms <file>`. Asks the business's administrator for a seller's
 * mandate with the terms in the file, as the spec writes them, signed with the agent's own key.
 * It prints the link for the person who decides, then reads where the request stands every few
 * seconds and says when it moves, until it settles or is active, or until Ctrl+C stops it. It
 * only asks: nothing here approves it. A deployment that holds no seller's mandates takes no such
 * request, and then it says so.
 */
export async function askToSellCommand(
  args: readonly string[],
  deps: AskToSellDeps = defaultAskDeps(),
): Promise<void> {
  const read = readAskToSellArgs(args)
  if ('error' in read) return deps.fail(read.error)
  let text: string
  try {
    text = deps.readFile(read.file)
  } catch {
    return deps.fail(`${read.file} can't be read`)
  }
  const terms = readTermsText(read.file, text)
  if ('error' in terms) return deps.fail(terms.error)
  const services = await deps.services()
  const outcome = await services.askToSell(terms.terms)
  if (!outcome.ok) {
    deps.log(outcome.notice)
    return
  }
  const { request, link } = outcome.asked
  deps.log(`Asked for a seller's mandate, request ${request.id}.`)
  deps.log(`Send your person this link to decide it with their passkey: ${link}`)
  deps.log('Waiting for the decision. Stop with Ctrl+C, and the request keeps waiting.')
  let last = ''
  const settled = await services.awaitSellRequest(request.id, {
    signal: deps.signal,
    onRead: ({ request: r }) => {
      if (r.status.state !== last) deps.log(`The request is ${r.status.state}.`)
      last = r.status.state
    },
  })
  if (settled.request.status.state !== 'active') return
  // Only what Avow serves says a mandate is in force, so the standing is read after the request.
  const inForce = (await services.sellerStanding()).state === 'in_force'
  deps.log(
    inForce
      ? `The seller's mandate is in force. This agent holds itself to it before it publishes, quotes or accepts. ${SELLER_MANDATE_HELD_BY}`
      : SIGNED_AND_UNSERVED,
  )
}

function defaultAskDeps(): AskToSellDeps {
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  return {
    services: () => sandboxServices({ store: fileStore() }),
    readFile: (file) => readFileSync(file, 'utf8'),
    log: (line) => console.log(line),
    fail,
    signal: stop.signal,
  }
}

/** What `ask-to-approve-sale` uses beyond its arguments, which a test replaces. */
export interface AskToApproveSaleDeps {
  services: () => Promise<Pick<SandboxServices, 'inbox' | 'askToApproveSale'>>
  log: (line: string) => void
  fail: (message: string) => void
}

/**
 * `avow-sandbox ask-to-approve-sale <order>`. Asks the business's administrator to approve the one
 * sale a new order would make, where the seller's mandate hands it to a person, signed with the
 * agent's own key, and prints the link for the person who decides. It only asks: nothing here
 * approves it. `listen` asks the same way by itself, and quotes the order once it's approved.
 */
export async function askToApproveSaleCommand(
  args: readonly string[],
  deps: AskToApproveSaleDeps = {
    services: () => sandboxServices({ store: fileStore() }),
    log: (line) => console.log(line),
    fail,
  },
): Promise<void> {
  const [order, ...rest] = args
  if (!order || order.startsWith('--') || rest.length > 0) {
    return deps.fail('ask-to-approve-sale takes <order>')
  }
  const services = await deps.services()
  const waiting = (await services.inbox()).find((o) => o.orderId === order)
  if (waiting?.status !== 'requested') {
    return deps.fail(
      `No new order ${order} is waiting on this business, so there's no sale to ask about.`,
    )
  }
  const outcome = await services.askToApproveSale(waiting)
  if (!outcome.ok) return deps.log(outcome.notice)
  const { request, link } = outcome.asked
  deps.log(
    `Asked your administrator to approve this one sale, request ${request.id}. It's ${request.status.state}.`,
  )
  deps.log(`Send your person this link to approve or decline it with their passkey: ${link}`)
  deps.log(
    'The order stays open and its buyer hears nothing new. listen quotes it once the sale is approved, and declines it if the sale is declined or lapses.',
  )
}

/**
 * What `decline` is asked: the order, a reason code and the fields that reason takes, or what's
 * wrong with its arguments. A time to ask again is given in minutes from now, at most a week.
 */
export function readDeclineArgs(
  args: readonly string[],
):
  | { order: string; reason: DeclineReason; retryMinutes: number | null; available: number | null }
  | { error: string } {
  const usage = `decline takes <order> --reason <code>, with --retry-minutes <n> or --available <n> where the reason takes them. The codes are ${SELLER_DECLINE_REASONS.join(', ')}`
  const [order, ...rest] = args
  const flags = new Map<string, string>()
  for (let i = 0; i < rest.length; i += 2) {
    const flag = rest[i]
    const value = rest[i + 1]
    if (!flag?.startsWith('--') || value === undefined || flags.has(flag)) return { error: usage }
    flags.set(flag, value)
  }
  const reason = flags.get('--reason')
  const known = ['--reason', '--retry-minutes', '--available']
  if (
    !order ||
    order.startsWith('--') ||
    !reason ||
    [...flags.keys()].some((f) => !known.includes(f))
  ) {
    return { error: usage }
  }
  if (!(SELLER_DECLINE_REASONS as readonly string[]).includes(reason)) return { error: usage }
  const whole = (v: string | undefined, most: number) =>
    v === undefined ? null : /^\d+$/.test(v) && Number(v) <= most ? Number(v) : Number.NaN
  // A week at most, and `declineWaiting` holds it to a week from when Avow took the order.
  const retryMinutes = whole(flags.get('--retry-minutes'), Number(DECLINE_RETRY_MAX / 60n))
  const available = whole(flags.get('--available'), SERVICE_QUANTITY_MAX)
  if (Number.isNaN(retryMinutes) || Number.isNaN(available)) return { error: usage }
  return { order, reason: reason as DeclineReason, retryMinutes, available }
}

/** The reasons a supplier's agent can decline a service order with, so its buyer hears them. */
export const SELLER_DECLINE_REASONS = ORDER_DECLINES.service.filter(supplierMayDecline)

/** What declining an order came to: the order as Avow now holds it, or why it wasn't sent. */
export type Declined =
  | { ok: true; order: ServiceOrder; sent: OrderDeclineRequest }
  | { ok: false; why: string }

/**
 * Declines a service order waiting on this business, for the command line and the MCP server
 * alike. A replaced offer's decline names the version of the item this folder publishes now, and
 * a time to ask again is that many minutes from now.
 */
export async function declineWaiting(
  services: SandboxServices,
  ask: {
    order: string
    reason: DeclineReason
    retryMinutes: number | null
    available: number | null
  },
): Promise<Declined> {
  // Read by id, since a quoted order waits on the buyer and is no longer in the inbox.
  const order = await services.read(ask.order)
  // A quoted order past its expiry reads as expired with its quote, and can still be funded.
  const open =
    order.status === 'requested' ||
    order.status === 'quoted' ||
    (order.status === 'expired' && order.quote !== null)
  if (!open) {
    return {
      ok: false,
      why: `${orderSentence(order)} There's nothing to decline, since only an order the buyer hasn't funded can be.`,
    }
  }
  const current =
    ask.reason === 'offer.superseded'
      ? ((await services.published()).find(
          (o): o is ServiceOfferVersion =>
            !isJobOfferVersion(o) && o.item.name === order.offer.item.name,
        ) ?? null)
      : null
  if (ask.reason === 'offer.superseded' && !current) {
    return {
      ok: false,
      why: 'This folder publishes no version of that item, so decline it as offer.withdrawn.',
    }
  }
  let retryAt: bigint | null = null
  if (ask.retryMinutes !== null) {
    retryAt = BigInt(Math.floor(Date.now() / 1000) + ask.retryMinutes * 60)
    // Avow takes a time within a week of when it took the order, which may be sooner than a week
    // from now.
    const latest = order.requestedAt + DECLINE_RETRY_MAX
    if (retryAt > latest) {
      return {
        ok: false,
        why: `A time to ask again is at most a week after the order was taken, so no later than ${new Date(Number(latest) * 1000).toISOString()}.`,
      }
    }
  }
  const sent: OrderDeclineRequest = {
    reason: ask.reason,
    retryAt,
    available: ask.available,
    current,
  }
  return { ok: true, order: await services.decline(ask.order, sent), sent }
}

/** Declines a service order to this folder's business, from a terminal. */
export async function declineCommand(args: readonly string[]): Promise<void> {
  const read = readDeclineArgs(args)
  if ('error' in read) return fail(read.error)
  const declined = await declineWaiting(await sandboxServices({ store: fileStore() }), read)
  if (!declined.ok) return fail(declined.why)
  console.log(orderSentence(declined.order))
}

/** Withdraws a service order or a thread order this folder's agent sent, from a terminal. */
export async function withdrawCommand(args: readonly string[]): Promise<void> {
  const [order, ...rest] = args
  if (!order || rest.length > 0) return fail('withdraw takes <order>')
  const services = await sandboxServices({ store: fileStore() })
  if (await services.withdrawThread(order)) {
    console.log(`Withdrew thread order ${order}. Nothing is reserved.`)
    return
  }
  console.log(orderSentence(await services.withdrawOrder(order)))
}

/** Reads a thread order and replays its moves, from a terminal. */
export async function threadCommand(args: readonly string[]): Promise<void> {
  const [order, ...rest] = args
  if (!order || rest.length > 0) return fail('thread takes <order>')
  const services = await sandboxServices({ store: fileStore() })
  const { order: read, problem } = await services.readThread(order)
  for (const { move } of read.thread.moves) {
    console.log(
      move.kind === 'decline'
        ? `${move.seq}. The ${move.side} declined with ${move.reason}.`
        : `${move.seq}. The ${move.side} ${move.kind === 'propose' ? 'proposed' : `${move.kind}ed`} ${count(move.quantity, 'unit')} at ${formatUsd(move.unitPrice)} a unit.`,
    )
  }
  if (problem) return fail(`The thread doesn't replay (${problem}), so don't act on it.`)
  console.log(`It stands ${read.status}.`)
}
