import {
  describeReason,
  formatUsd,
  lengthOf,
  offerDeliveryAfter,
  quotedText,
  refusalSentence,
  type ServiceOrder,
} from '@avow-finance/spec'
import type { ServiceBuyOutcome, WantOutcome } from '../sandbox/services.js'
import { fromDollars } from '../sandbox/terms.js'
import { momentWords, utcOffsetOf } from '../sandbox/time-words.js'
import {
  type PassedOver,
  type Want,
  type WantCandidate,
  type WantChange,
  type WantChoice,
  type WantReceipt,
  type WantRefusal,
  wantReceipt,
} from '../sandbox/want.js'
import { authorizedSentence, receiptSentence } from './booking-words.js'
import { readSearchInput, STRANGERS_WORDS } from './offer-search.js'
import { orderLink, orderReceipt, orderSentence, outcomeSentence, span } from './services.js'
import { changeSaid } from './try-ask.js'

/**
 * What `want` says, from the MCP server and from `avow-sandbox want`, and how both read a want. A
 * person says "I want 4 test GPU hours by tomorrow, no more than $20", the model or the developer
 * turns it into four fields, and the SDK's `want` finds, checks and books. The words here only read
 * the fields and say what came back.
 */

/** A want's fields, as the MCP tool takes them. Each is the person's, and none has a default. */
export interface WantInput {
  what?: unknown
  quantity?: unknown
  deliver_by?: unknown
  max_total?: unknown
}

/** Every field a want needs, in the order an answer names the missing ones. */
export const WANT_FIELDS = ['what', 'quantity', 'deliver_by', 'max_total'] as const

/** What each field is, in the words an answer asks the person with. */
const FIELD_WORDS: Record<(typeof WANT_FIELDS)[number], string> = {
  what: 'what they want',
  quantity: 'how many units',
  deliver_by: 'the latest delivery they accept',
  max_total: 'the most they pay in total',
}

/** An exact time with its offset, so "by Friday" can't be read in the wrong zone. */
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

/**
 * A want read from its fields at `now`, or why it can't be. A field left out is named, so the
 * agent asks its person for that one alone. The rest is held to the rules a search of Avow's
 * directory is held to, and the delivery has to be an exact time with its offset, after now.
 */
export function readWantInput(input: WantInput, now: bigint): Want | { error: string } {
  const missing = WANT_FIELDS.filter((f) => input[f] === undefined || input[f] === null)
  if (missing.length > 0) {
    return {
      error: `Ask your person for ${missing.map((f) => FIELD_WORDS[f]).join(' and ')}, then call want again with ${missing.join(', ')}. Nothing was booked.`,
    }
  }
  const { what, deliver_by: deliverBy } = input
  if (typeof what !== 'string' || what.trim() === '') {
    return { error: 'what is the words for what your person wants, such as test GPU hour.' }
  }
  if (typeof deliverBy !== 'string' || !EXACT_TIME.test(deliverBy)) {
    return {
      error:
        'deliver_by is an exact time with its offset, such as 2026-12-11T17:00:00+09:00, so turn "by Friday" into the time your person means in their zone.',
    }
  }
  const read = readSearchInput({
    query: what,
    budget: input.max_total,
    kind: 'service',
    quantity: input.quantity,
    deliver_by: deliverBy,
  })
  if ('error' in read) return read
  if (read.deliverBy === null || read.deliverBy === undefined || read.deliverBy <= now) {
    return { error: 'deliver_by has to be later than now.' }
  }
  const offset = utcOffsetOf(deliverBy)
  return {
    what: what.trim(),
    quantity: read.quantity ?? 1,
    deliverBy: read.deliverBy,
    maxTotal: read.budget,
    ...(offset === null ? {} : { offsetMinutes: offset }),
  }
}

/** The flags `avow-sandbox want` takes, each with the field it sets. */
const WANT_FLAGS: Record<string, [keyof WantInput, 'text' | 'number']> = {
  '--what': ['what', 'text'],
  '--quantity': ['quantity', 'number'],
  '--by': ['deliver_by', 'text'],
  '--max-total': ['max_total', 'number'],
}

/** A want read from `avow-sandbox want`'s flags, or why it can't run. */
export function readWantArgs(args: readonly string[], now: bigint): Want | { error: string } {
  const input: WantInput = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const known = Object.hasOwn(WANT_FLAGS, flag) ? WANT_FLAGS[flag] : undefined
    if (!known) return { error: `want doesn't take ${flag}` }
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    if (known[1] === 'number' && !/^[0-9]+(\.[0-9]+)?$/.test(value)) {
      return { error: `${flag} takes a number` }
    }
    input[known[0]] = known[1] === 'number' ? Number(value) : value
  }
  const read = readWantInput(input, now)
  if ('error' in read && WANT_FIELDS.some((f) => input[f] === undefined)) {
    return { error: 'want needs --what, --quantity, --by and --max-total' }
  }
  return read
}

const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`

/**
 * Who sells an offer, as every answer names it. A test seller is a test business, and any other
 * seller is a sandbox business no check has verified, whose name is its own words in quotes.
 */
export function sellerWords(c: WantCandidate): string {
  return c.testBusiness
    ? `${c.supplier.name} (${c.version.supplier})`
    : `sandbox business ${quotedText(c.supplier.name)} (${c.version.supplier}), which no check has verified`
}

/**
 * One fitting offer as two sentences: its price and reserve, then how long after booking it
 * delivers beside when the person needs it, so the two times can't read as disagreeing.
 */
export function candidateWords(c: WantCandidate, want: Want): string {
  const after = lengthOf(offerDeliveryAfter(c.version))
  return `${units(want.quantity)} of ${quotedText(c.version.item.name)} from ${sellerWords(c)} costs ${formatUsd(c.quote.total)} and reserves ${formatUsd(c.quote.reserve)}. It delivers ${after ? `${after} after it's booked` : "as soon as it's booked"}, and your person needs it by ${momentWords(want.deliverBy, want.offsetMinutes)}.`
}

/** A refusal in plain words, with its amounts when the check had them. */
function refusalWords(r: WantRefusal): string {
  return r.amounts
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts })
    : `${describeReason(r.code)}.`
}

/** What the administrator would do to let a refused offer through, in a few words. */
export function wantChangeSaid(c: WantChange, offsetMinutes?: number): string {
  switch (c.kind) {
    case 'name_supplier':
    case 'raise_limit':
      return changeSaid(c)
    case 'allow_category':
      return 'add services to what your agent may commit to'
    case 'raise_price_limit':
      return `raise the price limit for one commitment to ${formatUsd(fromDollars(c.to))}, a limit the SDK's check and Avow's API hold your agent to`
    case 'raise_price_period_limit':
      return `raise the limit on prices committed over the mandate's period to ${formatUsd(fromDollars(c.to))}, a limit the SDK's check and Avow's API hold your agent to`
    case 'raise_payment_limit':
      return `raise the mandate's payment limit to ${formatUsd(fromDollars(c.to))}`
    case 'extend_mandate':
      return `sign a mandate that lasts until at least ${momentWords(c.until, offsetMinutes)}`
  }
}

/** How many better fits the mandate refused before the one booked, when any were. */
function passedOverWords(passed: readonly PassedOver[]): string[] {
  if (passed.length === 0) return []
  return [
    `Your mandate refused ${passed.length === 1 ? 'a cheaper or sooner fit' : `${passed.length} cheaper or sooner fits`} first, so this is the best that passed.`,
  ]
}

/**
 * How to cancel or dispute what was booked. The agent's key can't cancel on the lock, so the
 * business does, and a charge the business disputes is contested on its own lock, which pauses the
 * charge for a ruling.
 */
export function cancelAndDisputeWords(r: WantReceipt, offsetMinutes?: number): string[] {
  const at = (unix: bigint) => momentWords(unix, offsetMinutes)
  const charges = [
    r.lateCancellation > 0n
      ? `a late cancellation can be charged up to ${formatUsd(r.lateCancellation)} of the reserve`
      : null,
    r.noShow > 0n ? `a no-show up to ${formatUsd(r.noShow)}` : null,
  ].filter((c): c is string => c !== null)
  return [
    `To cancel, your person cancels from your business before ${at(r.freeCancelBy)} and the whole reserve comes back. Your agent's key can't cancel on the lock.${charges.length ? ` After that, ${charges.join(', and ')}.` : ''}`,
    `If the seller reports a charge your business disputes, the business contests it on its own lock within ${span(r.contestWindow)} of Avow confirming it, which pauses the charge for a ruling. With nothing charged, the reserve comes back at ${at(r.releaseDate)}.`,
  ]
}

/**
 * What a want booked, with the reserve first, then what, from whom, the proof and the way out, its
 * times in the person's own time when `offsetMinutes` is known.
 */
export function bookedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
  offsetMinutes?: number,
): string[] {
  const at = (unix: bigint) => momentWords(unix, offsetMinutes)
  const r = wantReceipt(order)
  if (!r) return [orderSentence(order)]
  const link = orderLink(order)
  const receipt = orderReceipt(order)
  return [
    `Your agent reserved ${formatUsd(r.reserve)} in your business's lock for ${sellerWords(choice.candidate)}.`,
    authorizedSentence(choice.authorized),
    `Bought ${units(r.quantity)} of ${quotedText(r.item)} for ${formatUsd(r.price)}, ${formatUsd(r.unitPrice)} a unit, with delivery due by ${at(r.deliverBy)}. The price is paid outside the lock, by the route the offer names, and the reserve backs only the charges below.`,
    order.status === 'accepted'
      ? 'The seller accepted on the lock, so the commitment stands.'
      : `The seller has until ${at(r.acceptBy)} to accept on the lock, and the reserve comes back if it doesn't.`,
    ...(receipt ? [receiptSentence(receipt)] : []),
    ...(link ? [`Anyone can check the commitment at ${link}`] : []),
    ...cancelAndDisputeWords(r, offsetMinutes),
    ...passedOverWords(choice.passedOver),
    STRANGERS_WORDS,
  ]
}

/** What a want says when nothing was sent: what needs approval, what was refused, or no fit. */
export function unsentLines(choice: Exclude<WantChoice, { kind: 'book' }>, want: Want): string[] {
  switch (choice.kind) {
    case 'needs_approval': {
      const { best } = choice
      return [
        `Needs approval. The best fit is this. ${candidateWords(best.candidate, want)}`,
        `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
        `To book it, your business's administrator would have to ${wantChangeSaid(best.change, want.offsetMinutes)}. Nothing was booked and nothing was asked, so tell your person.`,
        STRANGERS_WORDS,
      ]
    }
    case 'refused': {
      const { best } = choice
      return [
        candidateWords(best.candidate, want),
        `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
        `No change your business's administrator approves lifts that${choice.passedOver.length > 1 ? `, for this or the ${choice.passedOver.length - 1} other fit${choice.passedOver.length === 2 ? '' : 's'} checked` : ''}. Nothing was booked.`,
        STRANGERS_WORDS,
      ]
    }
    case 'no_fit':
      return [
        `No standing offer fits ${units(want.quantity)} of ${quotedText(want.what)} delivered by ${momentWords(want.deliverBy, want.offsetMinutes)} for at most ${formatUsd(want.maxTotal)} in total. Nothing was booked.`,
        ...(choice.listed
          ? []
          : ["This sandbox's directory listed nothing, so only test sellers were read."]),
        ...(choice.testSellers ? [] : ['This sandbox lists no test sellers.']),
        'Fewer units, a later delivery, a higher total or other words may find one.',
      ]
  }
}

/** What a want says once it chose an offer and its order ended without a funded reserve. */
export function unfundedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  outcome: ServiceBuyOutcome,
): string[] {
  return [
    `Ordered ${units(choice.terms.subject.quantity)} of ${quotedText(choice.candidate.version.item.name)} from ${sellerWords(choice.candidate)}.`,
    outcomeSentence(outcome),
  ]
}

/** The facts a want's answer carries as JSON, the same as its text says. */
export function wantFacts(choice: WantChoice, order: ServiceOrder | null): Record<string, unknown> {
  const candidate = (c: WantCandidate) => ({
    offer: c.id,
    item: c.version.item.name,
    supplier: c.version.supplier,
    supplierName: c.supplier.name,
    testBusiness: c.testBusiness,
    price: Number(c.quote.total) / 1_000_000,
    reserve: Number(c.quote.reserve) / 1_000_000,
    deliverBy: Number(c.deliverBy),
  })
  const passed = (p: PassedOver) => ({
    ...candidate(p.candidate),
    refusal: { code: p.refusal.code, layer: p.refusal.layer },
    change: p.change && {
      ...p.change,
      ...('until' in p.change ? { until: Number(p.change.until) } : {}),
    },
  })
  if (choice.kind === 'no_fit') return { status: 'no_fit', listed: choice.listed }
  if (choice.kind !== 'book') {
    return {
      status: choice.kind,
      best: passed(choice.best),
      passedOver: choice.passedOver.map(passed),
    }
  }
  const r = order ? wantReceipt(order) : null
  return {
    status: r ? 'booked' : 'ordered',
    chosen: candidate(choice.candidate),
    passedOver: choice.passedOver.map(passed),
    order: order?.orderId ?? null,
    orderStatus: order?.status ?? null,
    reserved: r && Number(r.reserve) / 1_000_000,
    authorized: {
      perCommitment: Number(choice.authorized.perCommitment) / 1_000_000,
      atOnce: Number(choice.authorized.atOnce) / 1_000_000,
    },
    price: r && Number(r.price) / 1_000_000,
    freeCancelBy: r && Number(r.freeCancelBy),
    link: order ? orderLink(order) : null,
    receipt: order ? orderReceipt(order) : null,
  }
}

/** What a want came to, as `avow-sandbox want` prints it at the end. */
export function wantOutcomeLines(outcome: WantOutcome, want: Want): string[] {
  if (outcome.kind !== 'booked') return unsentLines(outcome, want)
  const { choice } = outcome
  return outcome.outcome.ok || wantReceipt(outcome.outcome.order)
    ? bookedLines(choice, outcome.outcome.order, want.offsetMinutes)
    : unfundedLines(choice, outcome.outcome)
}
