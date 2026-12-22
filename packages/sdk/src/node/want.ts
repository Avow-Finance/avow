import {
  describeReason,
  formatUsd,
  lengthOf,
  MANDATE_CHANGE_FIELDS,
  offerDeliveryAfter,
  quotedText,
  refusalSentence,
  SETUP_ASKED_WHAT_RULE,
  type ServiceOrder,
  setupAskedWhatFits,
} from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import { cancellationTermsWords } from '../sandbox/cancellation.js'
import { stopLink } from '../sandbox/connect.js'
import type { ServiceBuyOutcome, WantOutcome } from '../sandbox/services.js'
import { fromDollars } from '../sandbox/terms.js'
import { momentWords, utcOffsetOf } from '../sandbox/time-words.js'
import {
  type PassedOver,
  type Want,
  type WantBlocked,
  type WantCandidate,
  type WantChange,
  type WantChoice,
  type WantLift,
  type WantRanked,
  type WantReceipt,
  type WantRefusal,
  wantReceipt,
} from '../sandbox/want.js'
import { isWantPick, pickedSentence, WANT_PICKS } from '../sandbox/want-pick.js'
import { plannedQuote } from '../sandbox/want-setup.js'
import {
  type Acceptance,
  acceptanceAt,
  type BookedHead,
  bookedHeadFacts,
  bookedHeadLines,
} from './booked-report.js'
import { changeInputArgs } from './change-input.js'
import { exactTimeIn } from './local-time.js'
import { readSearchInput, STRANGERS_WORDS } from './offer-search.js'
import {
  orderLink,
  orderReceipt,
  orderSentence,
  outcomeRefusal,
  outcomeSentence,
} from './services.js'
import { changeSaid } from './try-ask.js'

/**
 * What `want` says, from the MCP server and from `avow-sandbox want`, and how both read a want. A
 * person says "I want 8 H100s for 24 hours by Friday, no more than $400", the model or the developer
 * turns it into four fields, and the SDK's `want` finds, checks and books. The words here only read
 * the fields and say what came back.
 */

/** A want's fields, as the MCP tool takes them. Each is the person's, and none has a default. */
export interface WantInput {
  what?: unknown
  quantity?: unknown
  deliver_by?: unknown
  max_total?: unknown
  /** How the person said to pick between sellers, when they said so. */
  pick?: unknown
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
 * A delivery deadline as an exact time with its offset, and whether that offset is the person's
 * computer's, since they named none, or why it can't be read.
 */
function readDeliverBy(
  given: unknown,
  zone: string | null,
): { exact: string; assumed: boolean } | { error: string } {
  if (typeof given === 'string') {
    if (EXACT_TIME.test(given)) return { exact: given, assumed: false }
    // Any zone tells a day or a time with no offset apart from words that are neither.
    if (exactTimeIn(given, 'UTC') !== null) {
      const exact = zone === null ? null : exactTimeIn(given, zone)
      if (exact !== null) return { exact, assumed: true }
      return {
        error:
          "This agent can't tell your person's time zone, since it may not run on their computer. Give the delivery time with its offset, such as 2026-12-11T17:00:00+09:00, from the time zone your person told you, and ask them for it only if they haven't. Nothing was booked.",
      }
    }
  }
  return {
    error:
      'The delivery time is a day alone, such as 2026-12-11, or an exact time with its offset, such as 2026-12-11T17:00:00+09:00, so turn "by Friday" into that day.',
  }
}

/**
 * A want read from its fields at `now`, or why it can't be. A field left out is named, so the
 * agent asks its person for that one alone. The rest is held to the rules a search of Avow's
 * directory is held to, its words for what it wants to plain text by `setupAskedWhatFits`, and
 * the delivery has to be after now. One given with no offset is read in `zone`, the time zone of the
 * person's computer, and the want then says so, and with no `zone` it's refused, never guessed.
 */
export function readWantInput(
  input: WantInput,
  now: bigint,
  zone: string | null = null,
): Want | { error: string } {
  const missing = WANT_FIELDS.filter((f) => input[f] === undefined || input[f] === null)
  if (missing.length > 0) {
    return {
      error: `Ask your person for ${missing.map((f) => FIELD_WORDS[f]).join(' and ')}, then call want again with ${missing.join(', ')}. Nothing was booked.`,
    }
  }
  const { what, deliver_by: given } = input
  if (typeof what !== 'string' || what.trim() === '') {
    return { error: 'what is the words for what your person wants, such as H100 hour.' }
  }
  // A setup's page shows these words as the agent's, so every want holds them to the one rule,
  // whether or not this agent has a business yet.
  if (!setupAskedWhatFits(what.trim())) {
    return { error: `what can't be used. ${SETUP_ASKED_WHAT_RULE}.` }
  }
  const when = readDeliverBy(given, zone)
  if ('error' in when) return when
  const deliverBy = when.exact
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
  const pick = input.pick
  if (pick !== undefined && pick !== null && !isWantPick(pick)) {
    return {
      error: `pick is one of ${WANT_PICKS.join(', ')}, and only when your person said how to pick between sellers.`,
    }
  }
  const offset = utcOffsetOf(deliverBy)
  return {
    what: what.trim(),
    quantity: read.quantity ?? 1,
    deliverBy: read.deliverBy,
    maxTotal: read.budget,
    ...(offset === null ? {} : { offsetMinutes: offset }),
    ...(when.assumed ? { computerZone: true as const } : {}),
    ...(isWantPick(pick) ? { pick } : {}),
  }
}

/** The flags `avow-sandbox want` takes, each with the field it sets. */
const WANT_FLAGS: Record<string, [keyof WantInput, 'text' | 'number']> = {
  '--what': ['what', 'text'],
  '--quantity': ['quantity', 'number'],
  '--by': ['deliver_by', 'text'],
  '--max-total': ['max_total', 'number'],
  '--pick': ['pick', 'text'],
}

/** A want read from `avow-sandbox want`'s flags, or why it can't run. */
export function readWantArgs(
  args: readonly string[],
  now: bigint,
  zone: string | null = null,
): Want | { error: string } {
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
  const read = readWantInput(input, now, zone)
  if ('error' in read && WANT_FIELDS.some((f) => input[f] === undefined)) {
    return { error: 'want needs --what, --quantity, --by and --max-total' }
  }
  return read
}

const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`

/** What naming a seller reads: whether it's a test business, its name and its business id. */
export type SellerOf = Pick<WantCandidate, 'testBusiness' | 'version'> & {
  supplier: Pick<WantCandidate['supplier'], 'name'>
}

/**
 * Who sells an offer, as every answer names it. A test seller is a test business, and any other
 * seller is a sandbox business no check has verified, whose name is its own words in quotes.
 */
export function sellerWords(c: SellerOf): string {
  return c.testBusiness
    ? `${c.supplier.name} (${c.version.supplier})`
    : `sandbox business ${quotedText(c.supplier.name)} (${c.version.supplier}), which no check has verified`
}

/** The seller by name alone, labelled a test business or as one no check has verified. */
export function sellerName(c: SellerOf): string {
  return c.testBusiness
    ? c.supplier.name
    : `sandbox business ${quotedText(c.supplier.name)}, which no check has verified`
}

/**
 * What a funded booking's opening reads from the choice that led to it, or from the one booking a
 * setup approved, which names its seller the same way.
 */
type HeadChoice = Pick<
  Extract<WantChoice, { kind: 'book' | 'bargain' }>,
  'authorized' | 'agentKey'
> & {
  candidate: SellerOf
}

/**
 * The opening of a want's report once a reserve landed, fixed-price or bargained alike, from what
 * the lock reserved, the receipt link and whether the seller accepted on the lock.
 */
export function fundedHead(
  choice: HeadChoice,
  funded: { reserved: bigint; receipt: string; acceptance: Acceptance },
  offsetMinutes?: number,
): BookedHead {
  return {
    reserved: funded.reserved,
    seller: sellerName(choice.candidate),
    sellerId: choice.candidate.version.supplier,
    acceptance: funded.acceptance,
    receipt: funded.receipt,
    stop: stopLink(choice.agentKey),
    authorized: choice.authorized,
    ...(offsetMinutes === undefined ? {} : { offsetMinutes }),
  }
}

/**
 * The opening of a want's report once its reserve landed, or null before then, with where the
 * seller stands at `now`. The receipt carries the terms' subject, which says what was bought and by
 * when, and nothing of the price or the mandate.
 */
export function wantBookedHead(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
  now: bigint,
  offsetMinutes?: number,
): BookedHead | null {
  const r = wantReceipt(order)
  const receipt = orderReceipt(order)
  if (!r || !receipt) return null
  const acceptance = acceptanceAt(order, now)
  return fundedHead(choice, { reserved: r.reserve, receipt, acceptance }, offsetMinutes)
}

/**
 * The sentence after what was bought, saying where the seller stands on the lock, the same for a
 * fixed-price booking and a bargained one. `acceptBy` is the deadline in the person's words.
 */
export function acceptanceSentence(acceptance: Acceptance, acceptBy: string): string {
  switch (acceptance) {
    case 'accepted':
      return 'The seller accepted on the lock, so the commitment stands.'
    case 'missed':
      return `The seller had until ${acceptBy} to accept on the lock and didn't, so the reserve goes back to your business.`
    case 'awaited':
      return `The seller has until ${acceptBy} to accept on the lock, and the reserve comes back if it doesn't.`
  }
}

/**
 * One fitting offer as two sentences: its price and reserve, then how long after booking it
 * delivers beside when the person needs it, so the two times can't read as disagreeing. A fit the
 * agent bargains for can't book at its listed price, so its words give the seller's ask and the
 * most the agent would reserve within the budget, the `plannedQuote` figure a setup relays.
 */
export function candidateWords(c: WantCandidate, want: Want): string {
  const after = lengthOf(offerDeliveryAfter(c.version))
  const priced = c.bargain
    ? `${sellerWords(c)} asks ${formatUsd(c.quote.total)} for ${units(want.quantity)} of ${quotedText(c.version.item.name)}, over your person's ${formatUsd(want.maxTotal)} budget, and the most this agent would reserve for it within that budget is ${formatUsd(plannedQuote(want, c).reserve)}.`
    : `${units(want.quantity)} of ${quotedText(c.version.item.name)} from ${sellerWords(c)} costs ${formatUsd(c.quote.total)} and reserves ${formatUsd(c.quote.reserve)}.`
  return `${priced} It delivers ${after ? `${after} after it's booked` : "as soon as it's booked"}, and your person needs it by ${momentWords(want.deliverBy, want.offsetMinutes)}.`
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

/** The first letter of a reason in lower case, as it follows "because". */
const lowerFirst = (line: string) => line.charAt(0).toLowerCase() + line.slice(1)

/** Who a supplier the request adds is, named as every answer names a seller. */
const addedWords = (id: string, candidate: WantCandidate) =>
  id === candidate.version.supplier ? sellerWords(candidate) : id

/** The command line that asks for a mandate change from a file of `request_change`'s arguments. */
export const ASK_CHANGE_FROM_FILE = 'save them to a file for avow-sandbox ask-to-change --change'

/**
 * Every change a want found as one sentence each, with the agent's reason for it, from the one
 * request that asks for all of them, in the order a card shows them.
 */
export function liftSentences(lift: WantLift, candidate: WantCandidate): string[] {
  const r = lift.request
  if (!r) return []
  const because = (reason: string | undefined) => (reason ? `, because ${lowerFirst(reason)}` : '')
  const said: string[] = []
  for (const f of MANDATE_CHANGE_FIELDS) {
    if (f === 'suppliers' && r.suppliers && r.suppliers.add.length > 0) {
      const who = r.suppliers.add.map((id) => addedWords(id, candidate)).join(' and ')
      said.push(
        `Add ${who} to your agent's suppliers, which also names it on your business's lock${because(r.reasons.suppliers)}.`,
      )
    } else if (f === 'categories' && r.categories) {
      said.push(`Add services to what your agent may commit to${because(r.reasons.categories)}.`)
    } else if (f === 'capPerCommitment' && r.capPerCommitment !== undefined) {
      said.push(
        `Raise the most one commitment may reserve to ${formatUsd(r.capPerCommitment)}${because(r.reasons.capPerCommitment)}.`,
      )
    } else if (f === 'capOpenReserves' && r.capOpenReserves !== undefined) {
      said.push(
        `Raise what can be held at once to ${formatUsd(r.capOpenReserves)}${because(r.reasons.capOpenReserves)}.`,
      )
    } else if (f === 'pricePeriodLimit' && r.pricePeriodLimit) {
      said.push(
        `Raise the limit on prices committed over the mandate's period to ${formatUsd(r.pricePeriodLimit.amount)}, a limit the SDK's check and Avow's API hold your agent to${because(r.reasons.pricePeriodLimit)}.`,
      )
    }
  }
  return said
}

/** What the administrator would approve for the best fit, and how the agent asks for it. */
function liftLines(lift: WantLift, candidate: WantCandidate, offsetMinutes?: number): string[] {
  if (!lift.request) {
    const said = lift.changes.map((c) => wantChangeSaid(c, offsetMinutes)).join(', and ')
    return [
      `To book it, your business's administrator would have to ${said}. Your agent's check can't look past a change only a new mandate makes, so the booking could still be refused for another reason once it's made. Nothing was booked and nothing was asked, so tell your person.`,
    ]
  }
  const one = lift.changes.length === 1
  return [
    `To book it, your business's administrator would approve ${one ? 'this change' : `these ${lift.changes.length} changes together`} in one request.`,
    ...liftSentences(lift, candidate),
    `Nothing was booked and nothing was asked. To ask for ${one ? 'it' : 'all of them'} in one request, call request_change with these arguments, or ${ASK_CHANGE_FROM_FILE}, then tell your person. ${JSON.stringify(changeInputArgs(lift.request))}`,
  ]
}

/** Why the changes the best fit needs still leave it refused. */
function blockedLine(b: WantBlocked, offsetMinutes?: number): string {
  const said = b.changes.map((c) => wantChangeSaid(c, offsetMinutes)).join(', and ')
  const even = b.changes.length > 0 ? `Even if your business's administrator were to ${said}, ` : ''
  const lead = (line: string) => (even ? `${even}${lowerFirst(line)}` : line)
  switch (b.stop.kind) {
    case 'refusal':
      return lead(
        `Your agent's check would still refuse it with ${b.stop.refusal.code}, which no change your business's administrator approves lifts. ${refusalWords(b.stop.refusal)} Nothing was booked.`,
      )
    case 'over_ceiling':
      return `${b.stop.detail} Nothing was booked.`
    case 'unaskable':
      return lead(
        `No one request can carry the changes it needs, since ${b.stop.detail}. Nothing was booked.`,
      )
    case 'steps':
      return lead(
        `Your agent's check still refused it after ${b.changes.length} changes, so it stopped looking. Nothing was booked.`,
      )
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
 * How to cancel or dispute what was booked, read from the terms' enforceable fields: who cancels
 * and until when for free, what a late cancellation can cost, who may ask for a charge and until
 * when, and how the business contests one.
 */
export function cancelAndDisputeWords(r: WantReceipt, offsetMinutes?: number): string[] {
  return cancellationTermsWords(r.cancellation, (unix) => momentWords(unix, offsetMinutes))
}

/**
 * What a want booked, with the reserve first, then what, from whom, the proof and the way out, its
 * times in the person's own time when `offsetMinutes` is known.
 */
export function bookedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
  now: bigint,
  offsetMinutes?: number,
): string[] {
  const at = (unix: bigint) => momentWords(unix, offsetMinutes)
  const r = wantReceipt(order)
  const head = wantBookedHead(choice, order, now, offsetMinutes)
  if (!r || !head) return [orderSentence(order)]
  const link = orderLink(order)
  return [
    ...bookedHeadLines(head),
    `The seller is ${sellerWords(choice.candidate)}. Bought ${units(r.quantity)} of ${quotedText(r.item)} for ${formatUsd(r.price)}, ${formatUsd(r.unitPrice)} a unit, with delivery due by ${at(r.deliverBy)}. The price is paid outside the lock, by the route the offer names, and the reserve backs only the charges below.`,
    acceptanceSentence(head.acceptance, at(r.acceptBy)),
    ...(link ? [`Anyone can check the commitment against the chain at ${link}`] : []),
    ...cancelAndDisputeWords(r, offsetMinutes),
    ...passedOverWords(choice.passedOver),
    ...rankedWords(choice.picked),
    STRANGERS_WORDS,
  ]
}

/**
 * How the agent picked between sellers alone, naming the fits it checked and passed over, which
 * the receipt says, in the words `want-pick.ts` holds for every want.
 */
export function rankedWords(picked: WantRanked | null): string[] {
  if (picked === null) return []
  const behind = picked.behind.map((c) => `${sellerWords(c)} at ${formatUsd(c.quote.total)} listed`)
  return [pickedSentence(picked.pick, picked.by, behind)]
}

/** What a want says when nothing was sent: what needs approval, what was refused, or no fit. */
export function unsentLines(
  choice: Exclude<WantChoice, { kind: 'book' | 'bargain' }>,
  want: Want,
): string[] {
  switch (choice.kind) {
    case 'needs_approval': {
      const { best } = choice
      return [
        `Needs approval. The best fit is this. ${candidateWords(best.candidate, want)}`,
        `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
        ...liftLines(choice.lift, best.candidate, want.offsetMinutes),
        STRANGERS_WORDS,
      ]
    }
    case 'refused': {
      const { best, blocked } = choice
      if (blocked) {
        return [
          candidateWords(best.candidate, want),
          `Your agent's check refuses it with ${best.refusal.code}. ${refusalWords(best.refusal)}`,
          blockedLine(blocked, want.offsetMinutes),
          STRANGERS_WORDS,
        ]
      }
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

/**
 * The reason code a want that booked nothing names: the mandate's refusal of its best fit, or what
 * its order ended with. Null for a want that booked, found no fit or still waits on its supplier.
 */
export function wantRefusal(outcome: Exclude<WantOutcome, { kind: 'bargained' }>): string | null {
  if (outcome.kind === 'needs_approval' || outcome.kind === 'refused') {
    return outcome.best.refusal.code
  }
  return outcome.kind === 'booked' ? outcomeRefusal(outcome.outcome) : null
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

/**
 * The facts a want's answer carries as JSON, the same as its text says. A bargain's are
 * `bargainFacts`, in `want-bargain.ts`. Its `status` is `booked` once the reserve landed on the
 * lock, as it has been since the field was published, and `acceptance` says where the seller stands
 * at `now`, `awaited`, `accepted` or `missed`, as the report's first line does. Only `accepted`
 * means the commitment stands.
 */
export function wantFacts(
  choice: Exclude<WantChoice, { kind: 'bargain' }>,
  order: ServiceOrder | null,
  now: bigint,
): JsonFacts {
  const candidate = candidateFacts
  const change = (c: WantChange) => ('until' in c ? { ...c, until: Number(c.until) } : c)
  const passed = (p: PassedOver) => ({
    ...candidate(p.candidate),
    refusal: { code: p.refusal.code, layer: p.refusal.layer },
    change: p.change && change(p.change),
  })
  if (choice.kind === 'no_fit') return { status: 'no_fit', listed: choice.listed }
  if (choice.kind === 'needs_approval') {
    const { lift } = choice
    return {
      status: choice.kind,
      best: passed(choice.best),
      changes: lift.changes.map(change),
      request: lift.request && changeInputArgs(lift.request),
      passedOver: choice.passedOver.map(passed),
    }
  }
  if (choice.kind === 'refused') {
    const { blocked } = choice
    return {
      status: choice.kind,
      best: passed(choice.best),
      blocked: blocked && {
        changes: blocked.changes.map(change),
        stop:
          blocked.stop.kind === 'refusal'
            ? {
                kind: 'refusal',
                code: blocked.stop.refusal.code,
                layer: blocked.stop.refusal.layer,
              }
            : blocked.stop,
      },
      passedOver: choice.passedOver.map(passed),
    }
  }
  const r = order ? wantReceipt(order) : null
  return {
    status: r ? 'booked' : 'ordered',
    chosen: candidate(choice.candidate),
    passedOver: choice.passedOver.map(passed),
    picked: rankedFacts(choice.picked),
    order: order?.orderId ?? null,
    orderStatus: order?.status ?? null,
    reserved: r && Number(r.reserve) / 1_000_000,
    price: r && Number(r.price) / 1_000_000,
    freeCancelBy: r && Number(r.freeCancelBy),
    link: order ? orderLink(order) : null,
    ...bookedFacts(order && wantBookedHead(choice, order, now)),
  }
}

/** A booked head's facts, or each of them null before the reserve landed. */
export const bookedFacts = (head: BookedHead | null) =>
  head
    ? bookedHeadFacts(head)
    : { seller: null, acceptance: null, receipt: null, stop: null, authorized: null }

/**
 * What a want came to, as `avow-sandbox want` prints it at the end. A bargain's is
 * `bargainedLines`, in `want-bargain.ts`.
 */
export function wantOutcomeLines(
  outcome: Exclude<WantOutcome, { kind: 'bargained' }>,
  want: Want,
  now: bigint,
): string[] {
  if (outcome.kind !== 'booked') return unsentLines(outcome, want)
  const { choice } = outcome
  return outcome.outcome.ok || wantReceipt(outcome.outcome.order)
    ? bookedLines(choice, outcome.outcome.order, now, want.offsetMinutes)
    : unfundedLines(choice, outcome.outcome)
}

/** A fit as an answer's JSON carries it, priced at its listing. */
const candidateFacts = (c: WantCandidate) => ({
  offer: c.id,
  item: c.version.item.name,
  supplier: c.version.supplier,
  supplierName: c.supplier.name,
  testBusiness: c.testBusiness,
  price: Number(c.quote.total) / 1_000_000,
  reserve: Number(c.quote.reserve) / 1_000_000,
  deliverBy: Number(c.deliverBy),
})

/** How the agent picked between sellers alone, as an answer's JSON carries it, or null. */
export const rankedFacts = (picked: WantRanked | null) =>
  picked && {
    pick: picked.pick,
    by: picked.by,
    behind: picked.behind.map(candidateFacts),
  }
