import {
  BUSINESS_NAME_RULE,
  businessNameFits,
  describeReason,
  formatPeriod,
  formatUsd,
  lengthOf,
  offerDeliveryAfter,
  quotedText,
  type ReasonCode,
  reasonUrl,
  refusalSentence,
  SETUP_ASKED_WHAT_RULE,
  type ServiceOrder,
  setupAskedWhatFits,
  shownText,
} from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'
import { cancellationTermsWords } from '../sandbox/cancellation.js'
import { passedPrice } from '../sandbox/choice-words.js'
import { stopLink } from '../sandbox/connect.js'
import type { ServiceBuyOutcome, WantOutcome } from '../sandbox/services.js'
import { fromDollars } from '../sandbox/terms.js'
import { DAY_FORM, EXACT_TIME_FORM, momentWords, utcOffsetOf } from '../sandbox/time-words.js'
import {
  type PassedOver,
  type Want,
  type WantBlocked,
  type WantCandidate,
  type WantChange,
  type WantChoice,
  type WantRanked,
  type WantReceipt,
  type WantRefusal,
  wantReceipt,
} from '../sandbox/want.js'
import { isWantPick, pickedSentence, WANT_PICKS } from '../sandbox/want-pick.js'
import { alsoNamedSentence, settledSentence } from '../sandbox/want-seller.js'
import { plannedQuote } from '../sandbox/want-setup.js'
import { bookedChat, paymentDue } from './booked-chat.js'
import {
  type Acceptance,
  acceptanceAt,
  type BookedHead,
  bookedHeadFacts,
  bookedHeadLines,
} from './booked-report.js'
import { changeInputArgs } from './change-input.js'
import { exactTimeIn } from './local-time.js'
import { ANOTHER_FOLDER_AGENT } from './mcp-host.js'
import { readSearchInput, SELLERS_NAMES } from './offer-search.js'
import { type Telling, unapprovedSentence } from './person-words.js'
import {
  orderLink,
  orderReceipt,
  orderSentence,
  outcomeRefusal,
  outcomeSentence,
  soldOut,
  soldOutWhileDeciding,
} from './services.js'
import type { ToolAnswer } from './tool-answer.js'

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
  /** Who the person said to buy from, in their words, when they said so. */
  seller?: unknown
}

/** What `seller` says when the person named nobody, which the MCP tool needs said. */
export const NOBODY_NAMED = 'nobody named'

/** The seller a tool's `seller` gives, or undefined for none given or nobody named. */
export const sellerGiven = (seller: unknown): unknown =>
  typeof seller === 'string' && seller.trim().toLowerCase() === NOBODY_NAMED
    ? undefined
    : (seller ?? undefined)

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

/** Why a want can't be read. */
export interface UnreadWant {
  error: string
  /**
   * The delivery as given, down to the second, when all it lacks is the person's offset from UTC.
   * The want reads fine then, so a tool answers with what to add and never as a failure.
   */
  needsOffset?: string
}

/** A day or a time with no offset, down to the second, as `exactTimeIn` reads it. */
const localTimeOf = (given: string): string => (exactTimeIn(given, 'UTC') ?? given).slice(0, 19)

/**
 * What a tool answers for a want it couldn't read. "By Friday" is an ordinary sentence, so where only
 * the offset is missing it's the want's next step and no error. It names no zone as the person's,
 * since this server can't tell, and nothing is booked on a guess. Anything else throws.
 */
export function unreadWant({ error, needsOffset }: UnreadWant): ToolAnswer {
  if (needsOffset === undefined) throw new RangeError(error)
  return {
    text: `One thing to add, and nothing was booked yet. This server can't tell whether it runs on your person's computer, so it doesn't assume their time zone. Call want again now with the same fields and deliver_by as ${needsOffset} followed by your person's offset from UTC, written like +09:00. Take the offset from what they told you or what your client says about them, and only if neither says, ask them for their time zone.`,
    structured: { status: 'needs_time_zone', deliverBy: needsOffset },
    isError: false,
  }
}

/**
 * A delivery deadline as an exact time with its offset, and whether that offset is the person's
 * computer's, since they named none, or why it can't be read.
 */
function readDeliverBy(
  given: unknown,
  zone: string | null,
): { exact: string; assumed: boolean } | UnreadWant {
  if (typeof given === 'string') {
    if (EXACT_TIME.test(given)) return { exact: given, assumed: false }
    // Any zone tells a day or a time with no offset apart from words that are neither.
    if (exactTimeIn(given, 'UTC') !== null) {
      const exact = zone === null ? null : exactTimeIn(given, zone)
      if (exact !== null) return { exact, assumed: true }
      return {
        error: `This agent can't tell your person's time zone, since it may not run on their computer. Give the delivery as ${EXACT_TIME_FORM}, from the time zone your person told you, and ask them for it only if they haven't. Nothing was booked.`,
        needsOffset: localTimeOf(given),
      }
    }
  }
  return {
    error: `The delivery time is ${DAY_FORM}, or ${EXACT_TIME_FORM}, so turn "by Friday" into that day.`,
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
): Want | UnreadWant {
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
  const seller = input.seller ?? undefined
  if (seller !== undefined && !businessNameFits(seller)) {
    return {
      error: `seller can't be used. ${BUSINESS_NAME_RULE} Give the name your person said, or a business ID, and leave it out when they named nobody.`,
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
    ...(seller === undefined ? {} : { seller }),
  }
}

/** The flags `avow-sandbox want` takes, each with the field it sets. */
const WANT_FLAGS: Record<string, [keyof WantInput, 'text' | 'number']> = {
  '--what': ['what', 'text'],
  '--quantity': ['quantity', 'number'],
  '--by': ['deliver_by', 'text'],
  '--max-total': ['max_total', 'number'],
  '--pick': ['pick', 'text'],
  '--seller': ['seller', 'text'],
}

/** A want read from `avow-sandbox want`'s flags, or why it can't run. */
export function readWantArgs(
  args: readonly string[],
  now: bigint,
  zone: string | null = null,
): Want | UnreadWant {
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
    ? `${shownText(c.supplier.name)} (${c.version.supplier})`
    : `sandbox business ${quotedText(c.supplier.name)} (${c.version.supplier}), which no check has verified`
}

/** The seller by name alone, labelled a test business or as one no check has verified. */
export function sellerName(c: SellerOf): string {
  return c.testBusiness
    ? shownText(c.supplier.name)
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
): BookedHead {
  return {
    reserved: funded.reserved,
    seller: sellerName(choice.candidate),
    acceptance: funded.acceptance,
    receipt: funded.receipt,
    stop: stopLink(choice.agentKey),
    authorized: choice.authorized,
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
): BookedHead | null {
  const r = wantReceipt(order)
  const receipt = orderReceipt(order)
  if (!r || !receipt) return null
  const acceptance = acceptanceAt(order, now)
  return fundedHead(choice, { reserved: r.reserve, receipt, acceptance })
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

/**
 * A fit in one line for an answer that books nothing: how many units of what, from whom, for how
 * much, what a booking would hold and how long after booking it delivers.
 */
const figureWords = (c: WantCandidate, want: Want): string => {
  const after = lengthOf(offerDeliveryAfter(c.version))
  return `${units(want.quantity)} of ${quotedText(c.version.item.name)} from ${sellerWords(c)}. ${c.bargain ? 'Asks' : 'Costs'} ${formatUsd(c.quote.total)}, holds ${heldFor(c, want)}, delivers ${after ? `${after} after it's booked` : "as soon as it's booked"}.`
}

/** A refusal in plain words, with its amounts when the check had them. */
function refusalWords(r: WantRefusal): string {
  return r.amounts
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts })
    : `${describeReason(r.code)}.`
}

/**
 * One change that lets a refused offer through, as a sentence of what the business would do. The
 * seller is named as every answer names one, and a price limit with the two layers that hold it.
 */
export function wantChangeSentence(
  c: WantChange,
  seller: SellerOf,
  offsetMinutes?: number,
): string {
  const layers = "a limit the SDK's check and Avow's API hold it to"
  const to = (dollars: number) => formatUsd(fromDollars(dollars))
  switch (c.kind) {
    case 'name_supplier':
      return `Let it book with ${sellerName(seller)}. That names the seller on your business's lock too.`
    case 'raise_limit':
      return c.limit === 'per_commitment'
        ? `Raise the most one booking may reserve to ${to(c.to)}.`
        : `Raise the most it may hold in reserve at once to ${to(c.to)}.`
    case 'allow_category':
      return 'Add services to what it may book.'
    case 'raise_price_limit':
      return `Raise the price limit for one booking to ${to(c.to)}, ${layers}.`
    case 'raise_price_period_limit':
      return `Raise the most its bookings may cost in any ${formatPeriod(c.period)} to ${to(c.to)}, ${layers}.`
    case 'raise_payment_limit':
      return `Raise the most its key may move in a day to ${to(c.to)}.`
    case 'extend_mandate':
      return `Let it run until at least ${momentWords(c.until, offsetMinutes)}.`
  }
}

/** The command line that asks for a mandate change from a file of `request_change`'s arguments. */
export const ASK_CHANGE_FROM_FILE = 'save them to a file for avow-sandbox ask-to-change --change'

/** What an answer opens with when the agent's limits refuse a booking, whichever of them do. */
const LIMITS_REFUSE = "This agent's limits don't allow this booking, so nothing was booked."

/** The most a booking of this fit would hold, as `candidateWords` says it. */
const heldFor = (c: WantCandidate, want: Want): string =>
  c.bargain ? `up to ${formatUsd(plannedQuote(want, c).reserve)}` : formatUsd(c.quote.reserve)

/** How a person gets another agent, as each host's words say it, and what that agent does first. */
const anotherAgentWords = (anotherAgent: string): string =>
  `The new agent is ${anotherAgent}, and its connect tool gets the link you approve it on.`

/** What a refusal over a limit says whenever it names one, since the fix is never two smaller asks. */
const NEVER_SPLIT = 'Never split a booking to fit under a limit.'

/** `NEVER_SPLIT` when any of the changes a booking needs is a higher limit. */
const splitWords = (changes: readonly WantChange[]): string[] =>
  changes.some((c) => c.kind.startsWith('raise_')) ? [NEVER_SPLIT] : []

/** What another agent's limits have to allow for this booking, with nothing held or spent yet. */
const newLimitsWords = (c: WantCandidate, want: Want, until?: bigint): string => {
  const price = c.bargain ? `up to ${formatUsd(want.maxTotal)}` : formatUsd(c.quote.total)
  const lasts =
    until === undefined ? '' : `, and last until at least ${momentWords(until, want.offsetMinutes)}`
  return `Its limits have to allow ${heldFor(c, want)} held in reserve and a price of ${price}, for services from ${sellerName(c)}${lasts}.`
}

/** The code a check refused with and where it's explained, after everything a person reads. */
const codeWords = (code: ReasonCode): string =>
  `Reason code ${code}, explained at ${reasonUrl(code)}`

/** The code alone, where its page gives another way past the refusal than the answer does. */
const bareCode = (code: ReasonCode): string => `Reason code ${code}.`

/**
 * What an agent set up for one booking says when it's asked for another. Its key can never hold
 * money for a second one, so no limit is named to raise and no request is offered.
 */
function oneBookingLines(c: WantCandidate, want: Want, anotherAgent: string): string[] {
  return [
    'You approved one booking, and this would be another, so nothing was booked. To book it, connect a new agent to your business and approve that one with your passkey.',
    anotherAgentWords(anotherAgent),
    newLimitsWords(c, want),
    "Raising this agent's limits can't help, since its key could hold money for that one booking only, so don't call request_change.",
  ]
}

/**
 * The other way past a limit that frees up by itself, when it's all that refused the booking and the
 * whole limit has room for it.
 */
function waitWords({ code, amounts }: WantRefusal, changes: number): string[] {
  if (changes !== 1 || !amounts) return []
  const { needed, authority, price, pricePeriodLimit: period } = amounts
  if (code === 'mandate.over_open_reserves_cap' && needed <= authority) {
    return ['It may also pass later, once enough of what this agent holds comes back.']
  }
  if (
    code === 'mandate.over_price_period_limit' &&
    period !== null &&
    price !== null &&
    price <= period.limit
  ) {
    return [
      `It may also pass later, once enough of what this agent booked is more than ${formatPeriod(period.period)} old.`,
    ]
  }
  return []
}

/** What lets the best fit through, every change of it, and the one step that asks for them. */
function liftLines(
  choice: Extract<WantChoice, { kind: 'needs_approval' }>,
  want: Want,
  anotherAgent: string,
): string[] {
  const { lift, best } = choice
  const sentences = (changes: readonly WantChange[]) =>
    changes.map((c) => wantChangeSentence(c, best.candidate, want.offsetMinutes))
  if (lift.newAgent) {
    const ends = lift.changes.find((c) => c.kind === 'extend_mandate')
    return [
      "This agent's approval ends before this booking would, and its key can't last longer, so nothing was booked. To book it, connect a new agent to your business and approve that one with your passkey.",
      anotherAgentWords(anotherAgent),
      newLimitsWords(best.candidate, want, ends?.until),
      NEVER_SPLIT,
    ]
  }
  const said = [...sentences(lift.changes), ...splitWords(lift.changes)]
  const n = lift.changes.length
  if (lift.request) {
    return [
      `${LIMITS_REFUSE} Your business can allow it by approving ${n === 1 ? 'one change' : `${n} changes together`} with its passkey.`,
      ...said,
      ...waitWords(best.refusal, n),
      `Nothing was asked yet. To ask, call request_change with these arguments, or ${ASK_CHANGE_FROM_FILE}. ${JSON.stringify(changeInputArgs(lift.request))}`,
    ]
  }
  // The page can't add services, so that change is asked for apart from the ones made there.
  if (lift.services) {
    const isServices = (c: WantChange) => c.kind === 'allow_category'
    const there = lift.changes.filter((c) => !isServices(c))
    return [
      `${LIMITS_REFUSE} Your business can allow it with its passkey, by making ${there.length === 1 ? 'one change' : `${there.length} changes`} on this agent's page and approving one request that adds services.`,
      `Open the page: ${stopLink(choice.agentKey)}`,
      ...sentences(there),
      ...splitWords(there),
      `Nothing was asked yet. To ask for services, call request_change with these arguments, or ${ASK_CHANGE_FROM_FILE}. ${JSON.stringify(changeInputArgs(lift.services))}`,
    ]
  }
  const onPage = `Your business can allow it by making ${n === 1 ? 'one change' : `${n} changes`} on this agent's page, with its passkey.`
  return [
    `${LIMITS_REFUSE} ${onPage}`,
    `Open the page: ${stopLink(choice.agentKey)}`,
    ...said,
    `Nothing was asked, since request_change can't carry ${n === 1 ? 'this' : 'all of this'}.`,
  ]
}

/**
 * The same for a connected app, which can ask for no change to its limits: what its person would
 * change, and the page they change it on.
 */
function connectedLiftLines(
  { lift, best, agentKey }: Extract<WantChoice, { kind: 'needs_approval' }>,
  want: Want,
): string[] {
  if (lift.newAgent) {
    return [
      "This app's connection ends before this booking would, so nothing was booked. Your person can connect the app again and approve it with their passkey, and then ask again.",
    ]
  }
  return [
    "This app's limits don't allow this booking, so nothing was booked. This app can't ask for more, so only your person can change that, with their passkey.",
    ...lift.changes.map((c) => wantChangeSentence(c, best.candidate, want.offsetMinutes)),
    ...splitWords(lift.changes),
    `Where they see this app's limits: ${stopLink(agentKey)}`,
  ]
}

/** The changes found before something no change lifts stopped the search, as they'd be made. */
const evenWith = (b: WantBlocked, seller: SellerOf, offsetMinutes?: number): string[] =>
  b.changes.length === 0
    ? []
    : [
        `It would need ${b.changes.length === 1 ? 'this change' : `these ${b.changes.length} changes`}.`,
        ...b.changes.map((c) => wantChangeSentence(c, seller, offsetMinutes)),
        ...splitWords(b.changes),
      ]

/** Why the changes the best fit needs still leave it refused. */
function blockedLines(b: WantBlocked, seller: SellerOf, offsetMinutes?: number): string[] {
  const even = evenWith(b, seller, offsetMinutes)
  switch (b.stop.kind) {
    case 'refusal':
      // Avow couldn't be read, so nobody knows whether the check would pass.
      if (b.stop.refusal.code === 'service.unavailable') {
        return [
          ...even,
          "Avow couldn't be read after that, so this agent didn't finish checking, and the booking may need more.",
        ]
      }
      return [
        ...even,
        `${even.length > 0 ? 'Even then your' : 'Your'} agent's check would still refuse it with ${b.stop.refusal.code}, which no request from this agent lifts. ${refusalWords(b.stop.refusal)}`,
      ]
    case 'over_ceiling':
      return [...even, b.stop.detail]
    case 'unaskable':
      return [...even, `No one request can carry the changes it needs, since ${b.stop.detail}.`]
    case 'steps':
      return [...even, "Your agent's check still refused it after those, so it stopped looking."]
  }
}

/** What the agent passed over for the one it booked, whether refused or its person's to allow. */
export const passedOverWords = (passed: readonly PassedOver[]): string[] => [
  ...refusedFirst(passed),
  ...theirsToAllow(passed),
]

/** How many better fits the mandate refused before the one booked, when any were. */
export function refusedFirst(passed: readonly PassedOver[]): string[] {
  const refused = passed.filter((p) => p.refusal.code !== 'approval.human_required').length
  return refused === 0
    ? []
    : [
        `Your mandate refused ${refused === 1 ? 'a cheaper or sooner fit' : `${refused} cheaper or sooner fits`} first, so this is the best that passed.`,
      ]
}

/** Each fit only the agent's person can allow, by its seller and price, so they can still choose it. */
export const theirsToAllow = (passed: readonly PassedOver[]): string[] =>
  passed
    .filter((p) => p.refusal.code === 'approval.human_required')
    .map(
      ({ candidate: c }) =>
        `This agent passed over ${sellerWords(c)} ${passedPrice(c)}, which only your person can approve.`,
    )

/**
 * What was booked, by when the seller has to accept while it hasn't, and what's held, until when and
 * what cancelling costs, the same for every service booking whichever way it was made. The lead line
 * says where the seller stands, so a seller that accepted needs no more, and one that missed its
 * deadline leaves nothing to cancel. Times are in the person's own time when `offsetMinutes` is known.
 */
export function bookedTermsLines(
  r: WantReceipt,
  acceptance: Acceptance,
  offsetMinutes?: number,
): string[] {
  const at = (unix: bigint) => momentWords(unix, offsetMinutes)
  return [
    `${units(r.quantity)} of ${quotedText(r.item)} for ${formatUsd(r.price)}${acceptance === 'missed' ? '' : `, with delivery due by ${at(r.deliverBy)}`}. The price is paid outside the lock.`,
    ...(acceptance === 'awaited'
      ? [
          `The seller has until ${at(r.acceptBy)} to accept on the lock, and the reserve comes back if it doesn't.`,
        ]
      : []),
    ...(acceptance === 'missed' ? [] : cancellationTermsWords(r.cancellation, at)),
  ]
}

/** What a want says of its seller before the rest: which business a shared name took, and any it left. */
export const sellerLines = ({ settled, alsoNamed }: WantChoice): string[] => [
  ...(settled ? [settledSentence(settled)] : []),
  ...(alsoNamed ? [alsoNamedSentence(alsoNamed)] : []),
]

/** What a want booked, with the reserve first, then the links, then what, for how much and the way out. */
export function bookedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
  now: bigint,
  offsetMinutes?: number,
): string[] {
  const r = wantReceipt(order)
  const head = wantBookedHead(choice, order, now)
  if (!r || !head) return [orderSentence(order)]
  return [
    ...bookedHeadLines(head),
    ...bookedTermsLines(r, head.acceptance, offsetMinutes),
    ...passedOverWords(choice.passedOver),
    ...rankedWords(choice.picked),
    SELLERS_NAMES,
  ]
}

/** A want's booking for a chat, as `bookedChat` words it, or null before its reserve landed. */
export function bookedWantChat(
  choice: Extract<WantChoice, { kind: 'book' }>,
  order: ServiceOrder,
  want: Want,
  now: bigint,
  /** What the model hears after everything else, such as how to read on. */
  more: readonly string[] = [],
): string | null {
  const receipt = wantReceipt(order)
  const head = wantBookedHead(choice, order, now)
  if (!receipt || !head) return null
  return bookedChat({
    head,
    receipt,
    testBusiness: choice.candidate.testBusiness,
    want,
    listed: choice.candidate.quote.total,
    now,
    offsetMinutes: want.offsetMinutes,
    picked: [...rankedWords(choice.picked), ...theirsToAllow(choice.passedOver)],
    rest: [...refusedFirst(choice.passedOver), ...more],
  })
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

/**
 * What a want says first when its person named the seller and the agent's rules don't: who it is,
 * and that nobody else was booked. The step that asks for it follows, as for any change.
 */
function namedSellerLines(
  { best, lift }: Extract<WantChoice, { kind: 'needs_approval' }>,
  want: Want,
): string[] {
  if (want.seller === undefined || !lift.changes.some((c) => c.kind === 'name_supplier')) return []
  return [
    `Your person asked for ${sellerName(best.candidate)}, and this agent's rules don't name that seller yet. Nobody else was booked in its place.`,
  ]
}

/**
 * What a want says when nothing was sent: what needs approval, what was refused, or no fit. Each
 * opens with one or two sentences for the person and the next step, true whichever limits refused,
 * then every change the booking needs, and the figures of the fit after those. `anotherAgent` is how
 * this agent's host says a person gets another one.
 */
export function unsentLines(
  choice: Exclude<WantChoice, { kind: 'book' | 'bargain' }>,
  want: Want,
  anotherAgent: string = ANOTHER_FOLDER_AGENT,
  /** Whether this agent can ask for a change with `request_change`. */
  asksChange = true,
): string[] {
  switch (choice.kind) {
    case 'needs_approval':
      return [
        ...namedSellerLines(choice, want),
        ...(asksChange ? liftLines(choice, want, anotherAgent) : connectedLiftLines(choice, want)),
        figureWords(choice.best.candidate, want),
        choice.lift.changes.some((c) => c.kind === 'extend_mandate')
          ? bareCode(choice.best.refusal.code)
          : codeWords(choice.best.refusal.code),
        SELLERS_NAMES,
      ]
    case 'refused': {
      const { best, blocked, oneBooking } = choice
      const { candidate, refusal } = best
      if (oneBooking) {
        return [
          ...oneBookingLines(candidate, want, anotherAgent),
          figureWords(candidate, want),
          bareCode(refusal.code),
          SELLERS_NAMES,
        ]
      }
      const others = choice.passedOver.length - 1
      return [
        "This booking can't go ahead now, so nothing was booked.",
        ...(blocked
          ? blockedLines(blocked, candidate, want.offsetMinutes)
          : [
              `No request from this agent lifts what refused it${others > 0 ? `, for this or the ${others} other fit${others === 1 ? '' : 's'} checked` : ''}.`,
              refusalWords(refusal),
            ]),
        figureWords(candidate, want),
        ...(blocked ? [codeWords(refusal.code)] : []),
        SELLERS_NAMES,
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
 * The reason code a want that booked nothing leaves its answer to add the next step for: the
 * refusal of its best fit, or what its order ended with. Null for a want that booked, found no fit
 * or still waits on its supplier, and for one whose answer says its whole next step itself, since
 * the step for the first refusal alone would leave out every other change the booking needs.
 */
export function wantRefusal(outcome: Exclude<WantOutcome, { kind: 'bargained' }>): string | null {
  if (outcome.kind === 'needs_approval') return null
  if (outcome.kind === 'refused') {
    const { best, blocked, oneBooking } = outcome
    if (oneBooking) return null
    // With changes that aren't enough, what stopped them is what's left to do something about.
    if (blocked) return blocked.stop.kind === 'refusal' ? blocked.stop.refusal.code : null
    return best.refusal.code
  }
  return outcome.kind === 'booked' ? outcomeRefusal(outcome.outcome) : null
}

/** What a want says once it chose an offer and its order ended without a funded reserve. */
export function unfundedLines(
  choice: Extract<WantChoice, { kind: 'book' }>,
  outcome: ServiceBuyOutcome,
  told?: Telling,
): string[] {
  return [
    `Ordered ${units(choice.terms.subject.quantity)} of ${quotedText(choice.candidate.version.item.name)} from ${sellerWords(choice.candidate)}.`,
    outcomeSentence(outcome, told),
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
  const change = (c: WantChange) => {
    if ('until' in c) return { ...c, until: Number(c.until) }
    return 'period' in c ? { ...c, period: Number(c.period) } : c
  }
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
      ...(lift.services ? { services: changeInputArgs(lift.services) } : {}),
      ...(lift.newAgent ? { newAgent: true } : {}),
      passedOver: choice.passedOver.map(passed),
    }
  }
  if (choice.kind === 'refused') {
    const { blocked } = choice
    return {
      status: choice.kind,
      ...(choice.oneBooking ? { oneBooking: true } : {}),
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
    ...bookedFacts(order && wantBookedHead(choice, order, now), r, choice.candidate.testBusiness),
  }
}

const paymentFacts = (due: WantReceipt['payment'] | null) =>
  due && { route: due.route, dueBy: Number(due.dueBy) }

/** A booked head's facts, or each of them null before the reserve landed. */
export const bookedFacts = (
  head: BookedHead | null,
  r: WantReceipt | null,
  testBusiness: boolean,
) => ({
  ...(head
    ? bookedHeadFacts(head)
    : { seller: null, acceptance: null, receipt: null, stop: null, authorized: null }),
  // What a booking can cost and when, which a person asks about after the few lines they heard.
  charges: r && {
    lateCancellation: Number(r.lateCancellation) / 1_000_000,
    noShow: Number(r.noShow) / 1_000_000,
  },
  heldUntil: r && Number(r.releaseDate),
  // Null where nothing is due, as the chat's own words say.
  payment: paymentFacts(paymentDue(head?.acceptance, r, testBusiness)),
})

/**
 * What a want came to, as `avow-sandbox want` prints it at the end. A bargain's is
 * `bargainedLines`, in `want-bargain.ts`.
 */
export function wantOutcomeLines(
  outcome: Exclude<WantOutcome, { kind: 'bargained' }>,
  want: Want,
  now: bigint,
  told?: Telling,
): string[] {
  if (outcome.kind === 'unapproved') return [unapprovedSentence(outcome.asked, outcome.money, told)]
  if (outcome.kind !== 'booked') {
    return [...sellerLines(outcome), ...unsentLines(outcome, want)]
  }
  const { choice } = outcome
  if (outcome.approved && soldOut(outcome.outcome)) {
    return [soldOutWhileDeciding(outcome.outcome.money)]
  }
  return outcome.outcome.ok || wantReceipt(outcome.outcome.order)
    ? bookedLines(choice, outcome.outcome.order, now, want.offsetMinutes)
    : unfundedLines(choice, outcome.outcome, told)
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
