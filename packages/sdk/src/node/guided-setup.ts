import { createInterface } from 'node:readline/promises'
import {
  type ApprovalRequest,
  type ApprovalRule,
  describeReason,
  formatUsd,
  isJobOfferVersion,
  JOB_CATEGORY,
  type OfferVersion,
  type OpenTerm,
  quotedText,
  SERVICE_CATEGORY,
  type SellerCategory,
  type SellerMandateTerms,
} from '@avow-finance/spec'
import { AvowApiError } from '../http.js'
import type { JsonValue } from '../json-facts.js'
import { type AskedChange, hasSettled, isUsable } from '../sandbox/requests.js'
import { SIGNED_AND_UNSERVED } from '../sandbox/seller-mandate.js'
import { sellerMandateWords } from '../sandbox/seller-mandate-words.js'
import {
  NOT_NEGOTIABLE,
  openedBy,
  type SellerTermsAnswers,
  type SellerTermsProblem,
  type Selling,
  sellingOf,
} from '../sandbox/seller-terms.js'
import { type SandboxServices, SellAskWaiting, sandboxServices } from '../sandbox/services.js'
import { saidTerms } from '../sandbox/words.js'
import {
  ACCEPT_AT_DOES,
  acceptAtProblem,
  acceptAtSaid,
  readAcceptAt,
  setAcceptAt,
} from './accept-at.js'
import { readOpenTerms } from './bargain.js'
import { bargainAsk, ignoredWords, openedByAll, TERMS_COMMAND } from './guided-bargain.js'
import { fileStore } from './platform.js'
import { amount, MOST } from './services.js'

/**
 * Guided setup for a seller's mandate. A selling agent that Avow holds no mandate for sells
 * nothing, and a mandate's terms are a person's to set. So the first attempt to sell leads here:
 * the developer answers what only a person can say, the agent asks its business's administrator
 * with exactly those terms, and the administrator grants the authority by signing. Nothing here
 * approves anything, and no answer has a silent value.
 *
 * On a terminal it asks each question. Where nobody can type, it names the exact command to run
 * with each answer still missing, and the MCP server names the exact tool call the same way.
 */

/** The command that runs guided setup, which every other selling command points to. */
export const GUIDED_COMMAND = 'npx avow-sandbox ask-to-sell'

/**
 * What a folder sells, for guided setup: a job when it publishes one or publishes nothing, since
 * a job can be sold from no offer and a service can't.
 */
export const soldCategory = (published: readonly OfferVersion[]): SellerCategory =>
  published.length === 0 || published.some(isJobOfferVersion) ? JOB_CATEGORY : SERVICE_CATEGORY

/** What a person answers in guided setup, as typed, by the flag or tool argument that sets it. */
export interface GuidedInput {
  sells?: unknown
  lowest_price?: unknown
  per_day?: unknown
  most_per_order?: unknown
  late_cancellation_percent?: unknown
  no_show_percent?: unknown
  most_outstanding?: unknown
  horizon_hours?: unknown
  ends?: unknown
  buyers?: unknown
  decides?: unknown
  may_bargain?: unknown
  accept_at?: unknown
}
type Key = keyof GuidedInput

/** The flag each answer takes on the command line. */
export const GUIDED_FLAGS = {
  '--sells': 'sells',
  '--lowest-price': 'lowest_price',
  '--per-day': 'per_day',
  '--most-per-order': 'most_per_order',
  '--late-cancellation': 'late_cancellation_percent',
  '--no-show': 'no_show_percent',
  '--most-outstanding': 'most_outstanding',
  '--horizon-hours': 'horizon_hours',
  '--ends': 'ends',
  '--buyers': 'buyers',
  '--decides': 'decides',
  '--may-bargain': 'may_bargain',
  '--accept-at': 'accept_at',
} as const satisfies Record<string, Key>
const flagOf = (key: Key) =>
  (Object.entries(GUIDED_FLAGS).find(([, k]) => k === key) as [string, Key])[0]

/** The answers an offer gives, which are asked only for a job sold from no offer. */
const UNLISTED: readonly Key[] = [
  'per_day',
  'most_per_order',
  'late_cancellation_percent',
  'no_show_percent',
]

const AGENT_DECIDES =
  "Type agent and it sells by itself inside these limits, so the sale that's waiting goes ahead once the mandate is signed"
const NO_PERSON_FOR_A_JOB =
  "No person can approve a job's sale yet, so a mandate where a person decides would sell no job, and person is refused"
/** The choice of who decides each sale, with what each answer means for the sale that waits. */
const whoDecides = (selling: Selling) =>
  selling.category === JOB_CATEGORY
    ? `${AGENT_DECIDES}. ${NO_PERSON_FOR_A_JOB}`
    : `Type person and your administrator approves every sale, so the sale that's waiting needs a second approval after the mandate is signed, which this agent asks your administrator for, one sale at a time. ${AGENT_DECIDES}`

/** A question guided setup asks. One that's optional says what leaving it out does. */
interface Question {
  key: Key
  ask: string
  optional?: true
}

/** What each question asks, in order, with what it says of the offer the folder publishes. */
function questions(selling: Selling): Question[] {
  const { offer } = selling
  const job = selling.category === JOB_CATEGORY
  const one = job ? 'job' : 'unit'
  const kind = job ? 'job' : 'service'
  const name = offer ? (isJobOfferVersion(offer) ? offer.work.kind : offer.item.name) : null
  const listed = offer ? (isJobOfferVersion(offer) ? offer.price : offer.unitPrice) : null
  const open = openedBy(offer)
  const all: Question[] = [
    {
      key: 'sells',
      ask:
        name === null
          ? 'What may your agent sell? Type every for every job, or name the one kind of work'
          : `What may your agent sell? Type item for ${quotedText(name)} alone, or every for every ${kind}`,
    },
    {
      key: 'lowest_price',
      ask:
        listed === null
          ? `The lowest price it may accept for one ${one}, in test dollars`
          : `The lowest price it may accept for one ${one}, in test dollars. Your offer lists ${formatUsd(listed)}, and the lowest is yours to set, at that or under it`,
    },
    { key: 'per_day', ask: 'How many jobs a day it may sell' },
    { key: 'most_per_order', ask: 'The most one job may cost, in test dollars' },
    {
      key: 'late_cancellation_percent',
      ask: 'The lowest charge it may offer for a late cancellation, as a percentage of the price',
    },
    {
      key: 'no_show_percent',
      ask: 'The lowest charge it may offer for a no-show, as a percentage of the price',
    },
    {
      key: 'most_outstanding',
      ask: 'The most it may have promised and not yet delivered at once, in test dollars',
    },
    { key: 'horizon_hours', ask: 'How far ahead it may promise delivery, in hours from a sale' },
    { key: 'ends', ask: 'The last day the mandate runs, as YYYY-MM-DD' },
    { key: 'buyers', ask: 'Who it may sell to. Type any, or business ids separated by commas' },
    { key: 'decides', ask: `Who decides each sale. ${whoDecides(selling)}` },
    {
      key: 'may_bargain',
      ask: `Your offer opens ${saidTerms(open)} to bargaining. May your agent bargain over ${open.length === 1 ? 'it' : 'them'}? Type yes or no. A mandate that keeps any of them fixed stops the agent selling this offer, so no means publishing a version of the offer without them first`,
    },
    { key: 'accept_at', ask: ACCEPT_AT_DOES, optional: true },
  ]
  // Bargaining is asked only about an offer that opens a term, since there is nothing else to move.
  return all.filter(
    (q) =>
      (offer === null || !UNLISTED.includes(q.key)) &&
      (q.key !== 'may_bargain' || open.length > 0) &&
      (q.key !== 'accept_at' || open.includes('unitPrice')),
  )
}

const numberOf = (v: unknown): unknown =>
  typeof v === 'string' && /^[0-9]+(\.[0-9]+)?$/.test(v.trim()) ? Number(v.trim()) : v
const listOf = (v: unknown): string[] | null =>
  typeof v === 'string'
    ? v.split(',').map((t) => t.trim())
    : Array.isArray(v) && v.every((t) => typeof t === 'string')
      ? v.map((t) => t.trim())
      : null
const micros = (dollars: number) => BigInt(Math.round(dollars * 1_000_000))
const DOLLARS = `in dollars, above zero and up to ${MOST.dollars.toLocaleString('en-US')}`

/**
 * How an answer reads: a value, words to ask it again with, or a reason guided setup ends there,
 * for an answer that reads but leaves nothing a mandate could be asked for.
 */
type Read<T> = { value: T } | { error: string } | { stop: string }
const dollars = (v: unknown, what: string): Read<bigint> => {
  const n = amount(numberOf(v), MOST.dollars, 0.000001, null)
  return n === null || n === 0 ? { error: `Give ${what} ${DOLLARS}.` } : { value: micros(n) }
}
const share = (v: unknown): Read<number> => {
  const n = amount(numberOf(v), 100, 0.01, null)
  return n === null
    ? { error: 'Give a percentage of the price from 0 to 100, to two decimals at most.' }
    : { value: Math.round(n * 100) }
}
const nameOf = (selling: Selling) =>
  selling.offer
    ? isJobOfferVersion(selling.offer)
      ? selling.offer.work.kind
      : selling.offer.item.name
    : null

/**
 * How each answer reads, with the words it refuses one with. A question takes exactly what its
 * flag and its tool argument take, since all three read here.
 */
const READ = {
  sells: (v: unknown, selling: Selling): Read<string | null> => {
    const sells = typeof v === 'string' ? v.trim() : ''
    const named = nameOf(selling)
    if (sells === 'every') return { value: null }
    if (named === null) {
      return sells === '' || sells === 'item'
        ? { error: 'Type every, or name the one kind of work it may sell.' }
        : { value: sells }
    }
    return sells === 'item' || sells === named
      ? { value: named }
      : { error: `Type item for ${quotedText(named)} alone, or every.` }
  },
  lowest_price: (v: unknown) => dollars(v, 'the lowest price'),
  per_day: (v: unknown): Read<number> => {
    const n = amount(numberOf(v), 1_000_000, 1, null)
    return n ? { value: n } : { error: 'Jobs a day are a whole number, one or more.' }
  },
  most_per_order: (v: unknown) => dollars(v, 'the most one job may cost'),
  late_cancellation_percent: share,
  no_show_percent: share,
  most_outstanding: (v: unknown) => dollars(v, 'the most outstanding'),
  horizon_hours: (v: unknown): Read<bigint> => {
    const hours = amount(numberOf(v), MOST.hours, 1 / 3600, null)
    return hours
      ? { value: BigInt(Math.round(hours * 3600)) }
      : { error: 'Give how far ahead in hours, above zero and up to a year.' }
  },
  ends: (v: unknown, _: Selling, now: bigint): Read<bigint> => {
    const day = typeof v === 'string' ? v.trim() : ''
    const end = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T23:59:59Z`) : Number.NaN
    // A day no calendar holds, such as 31 February, parses to another day or to none.
    if (Number.isNaN(end) || !new Date(end).toISOString().startsWith(day)) {
      return { error: 'Give the last day as YYYY-MM-DD.' }
    }
    const expiry = BigInt(end / 1000)
    return expiry > now ? { value: expiry } : { error: 'The last day has to be today or later.' }
  },
  buyers: (v: unknown): Read<string[]> => {
    const who = listOf(v)
    if (!who || who.length === 0 || who.some((id) => id === '')) {
      return { error: 'Type any, or the business ids it may sell to, separated by commas.' }
    }
    return { value: who.length === 1 && who[0] === 'any' ? [] : who }
  },
  decides: (v: unknown, selling: Selling): Read<ApprovalRule> => {
    if (v === 'agent') return { value: { kind: 'never' } }
    if (selling.category === JOB_CATEGORY) {
      return { error: `${NO_PERSON_FOR_A_JOB}. ${AGENT_DECIDES}.` }
    }
    return v === 'person'
      ? { value: { kind: 'always' } }
      : { error: `Who decides each sale is person or agent. ${whoDecides(selling)}.` }
  },
  // The spec refuses an offer that opens a term its mandate keeps fixed, and a mandate may name
  // no term the offer doesn't open, so the one list that works is every term the offer opens.
  may_bargain: (v: unknown, selling: Selling): Read<OpenTerm[]> => {
    const open = openedBy(selling.offer)
    if (open.length === 0) {
      const none = readOpenTerms(v, open)
      return 'error' in none
        ? { error: 'Your offer opens no term to bargaining, so the agent may bargain over none.' }
        : none
    }
    const said = typeof v === 'string' ? v.trim().toLowerCase() : ''
    if (said === 'yes') return { value: [...open] }
    const listed = said === 'no' ? { value: [] } : readOpenTerms(v, open)
    if ('error' in listed) {
      return { error: `Type yes or no. Your offer opens ${saidTerms(open)} to bargaining.` }
    }
    return listed.value.length === open.length ? listed : { stop: keptFixed(open) }
  },
  accept_at: (v: unknown, selling: Selling): Read<bigint | null> => {
    const read = readAcceptAt(v)
    if ('error' in read || read.value === null) return read
    const { offer } = selling
    if (offer === null || isJobOfferVersion(offer) || !openedBy(offer).includes('unitPrice')) {
      return { error: 'Your offer keeps its price fixed, so it takes no accept-at price.' }
    }
    const problem = acceptAtProblem(read.value, null, offer.unitPrice)
    return problem ? { error: problem } : read
  },
} satisfies { [K in Key]: (v: unknown, selling: Selling, now: bigint) => Read<unknown> }

type Values = { [K in Key]: Extract<ReturnType<(typeof READ)[K]>, { value: unknown }>['value'] }

/** Why guided setup ends at an answer that keeps fixed a term the offer opens. */
const keptFixed = (open: readonly OpenTerm[]) =>
  `Your offer opens ${saidTerms(open)} to bargaining, and a seller's mandate that keeps any of them fixed stops the agent selling it, so nothing was asked. Publish a version of the offer without the terms it may not bargain over, then run guided setup again.`

/** Why an accept-at price is under the lowest price answered, or null. */
const underLowest = (acceptAt: bigint, lowest: bigint): string | null =>
  acceptAtProblem(acceptAt, lowest, acceptAt)

/**
 * Reads the answers given so far into what the terms take, or says which are missing, or why one
 * doesn't read. Every answer asked has to be given. Which terms the agent may bargain over is asked
 * only when the offer opens any, and otherwise it is none and an answer naming one is refused.
 */
export function readGuidedInput(
  input: GuidedInput,
  selling: Selling,
  now: bigint,
): /** `acceptAt` is null for the agent's own pick, and undefined where nothing was answered. */
  | { ok: true; answers: SellerTermsAnswers; acceptAt: bigint | null | undefined }
  | { ok: false; missing: Key[] }
  | { error: string } {
  const asked = questions(selling)
  const missing = asked.filter((q) => !q.optional && input[q.key] === undefined).map((q) => q.key)
  if (missing.length > 0) return { ok: false, missing }
  const got: Partial<Record<Key, unknown>> = {}
  const bargains = asked.some((q) => q.key === 'may_bargain')
  // An answer to a question not asked is ignored, except one that names a term to bargain over
  // when the offer opens none, since the person meant the agent to bargain and it can't.
  const unasked = (['may_bargain', 'accept_at'] as const).filter(
    (key) => !asked.some((q) => q.key === key),
  )
  const keys = [...asked.map((q) => q.key), ...unasked]
  for (const key of keys) {
    if (input[key] === undefined) continue
    const read = READ[key](input[key], selling, now)
    if ('error' in read) return read
    if ('stop' in read) return { error: read.stop }
    got[key] = read.value
  }
  const v = got as Values
  const acceptAt = v.accept_at
  const outside =
    selling.offer && typeof acceptAt === 'bigint' ? underLowest(acceptAt, v.lowest_price) : null
  if (outside) return { error: outside }
  return {
    ok: true,
    acceptAt,
    answers: {
      item: v.sells,
      minUnitPrice: v.lowest_price,
      maxOutstanding: v.most_outstanding,
      maxDeliveryHorizon: v.horizon_hours,
      expiry: v.ends,
      buyers: v.buyers,
      approvalRule: v.decides,
      negotiable: bargains ? v.may_bargain : NOT_NEGOTIABLE,
      ...(selling.offer === null
        ? {
            unlisted: {
              maxUnitsPerDay: v.per_day,
              maxOrderValue: v.most_per_order,
              minLateCancellationBps: v.late_cancellation_percent,
              minNoShowBps: v.no_show_percent,
            },
          }
        : {}),
    },
  }
}

/** The flags `ask-to-sell` was given for guided setup, or what's wrong with them. */
export function readGuidedArgs(args: readonly string[]): GuidedInput | { error: string } {
  const input: GuidedInput = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    if (!Object.hasOwn(GUIDED_FLAGS, flag)) return { error: `ask-to-sell doesn't take ${flag}` }
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    input[GUIDED_FLAGS[flag as keyof typeof GUIDED_FLAGS]] = value
  }
  return input
}

/**
 * The exact command that finishes guided setup where nobody can type: the answers given, as they
 * were given, and a placeholder for each one still missing and for an accept-at price.
 */
export function guidedCommandFor(input: GuidedInput, missing: readonly Key[]): string {
  const given = (Object.keys(input) as Key[])
    .filter((key) => input[key] !== undefined && !missing.includes(key))
    .map((key) =>
      // The accept-at price is private, and a terminal's output often goes to a log.
      key === 'accept_at'
        ? `${flagOf(key)} <accept-at>`
        : `${flagOf(key)} ${JSON.stringify(String(input[key]))}`,
    )
  const needed = missing.map((key) => `${flagOf(key)} <${key.replaceAll('_', '-')}>`)
  return [GUIDED_COMMAND, ...given, ...needed].join(' ')
}

/** What each missing answer is, in the words its question asks it with. */
export const missingAnswers = (selling: Selling, missing: readonly Key[]) =>
  questions(selling)
    .filter((q) => missing.includes(q.key))
    .map((q) => ({ key: q.key, ask: q.ask }))

/** The tool a model calls to finish guided setup, with the answers its person gave. */
export const GUIDED_TOOL = 'request_seller_mandate'

/**
 * What a tool that can't ask a person answers with: each answer still missing, in the words its
 * question asks it with, and the exact call to make once the person has given them.
 */
export function guidedNeeds(input: GuidedInput, selling: Selling, missing: readonly Key[]) {
  // Each answer arrived as JSON or as a flag's text, so JSON carries it back.
  const given = Object.fromEntries(
    (Object.keys(input) as Key[])
      .filter((key) => input[key] !== undefined && !missing.includes(key))
      .map((key) => [key, input[key] as JsonValue]),
  )
  const needed = Object.fromEntries(missing.map((key) => [key, `<${key}>`]))
  const answers = missingAnswers(selling, missing)
  const optional = questions(selling).filter((q) => q.optional && input[q.key] === undefined)
  const call = { tool: GUIDED_TOOL, arguments: { guided: { ...given, ...needed } } }
  return {
    text: [
      "Guided setup. Avow holds no seller's mandate for this agent, so it sells nothing until its business's administrator signs one. Ask your person for each of these answers, and never choose one yourself.",
      ...answers.map((a) => `${a.key}: ${a.ask}.`),
      ...optional.map((q) => `Your person may also give ${q.key}. ${q.ask}.`),
      `Then call ${GUIDED_TOOL} with ${JSON.stringify(call.arguments)}, each placeholder replaced by your person's answer. It asks the administrator and answers with the link to send them.`,
    ].join(' '),
    structured: {
      missing: answers,
      ...(optional.length > 0
        ? { optional: optional.map((q) => ({ key: q.key, ask: q.ask })) }
        : {}),
      call,
    },
  }
}

const WRITTEN_WHOLE = `write the terms whole and run ${TERMS_COMMAND}`

/** What to do in a folder that publishes no offer yet. */
export const PUBLISH_FIRST = 'Publish one first, with npx avow-sandbox offer publish or sell setup.'

/** Why the answers build no terms, in words the person who gave them can act on. */
export function problemWords(p: SellerTermsProblem): string {
  switch (p.problem) {
    case 'several_offers':
      return `Guided setup covers a folder that sells one thing, and this one publishes more. To ask for a mandate that covers them, ${WRITTEN_WHOLE}.`
    case 'no_offer':
      return `This folder publishes no offer, so there is nothing a mandate would let the agent sell. ${PUBLISH_FIRST}`
    case 'unlisted_unanswered':
      return 'A job sold from no offer needs how many a day, the most one may cost and both charge floors.'
    case 'bargain_unanswered':
      return `Your offer opens ${saidTerms(p.open)} to bargaining, so say which of them the agent may bargain over, or none.`
    case 'bargain_not_open':
      return p.open.length === 0
        ? 'Your offer opens no term to bargaining, so the agent may bargain over none.'
        : `Your offer opens only ${saidTerms(p.open)} to bargaining, so the agent may bargain over none of the others.`
    case 'outstanding_too_low':
      return `The most outstanding has to be at least ${formatUsd(p.atLeast)}, which the largest order comes to.`
    case 'terms_invalid':
      return "These answers don't make a seller's mandate's terms. Check that each buyer is a business id, that the name of what it sells is plain text and that the end date isn't too far off."
    case 'offer_refused':
      return `These limits would stop the agent selling the offer this folder publishes (${p.reason}). ${describeReason(p.reason)}. Change the answer that refuses it and ask again.`
  }
}

/**
 * The terms about to be asked for, in rows, with where each came from: the person's answers, the
 * offer, or the two values guided setup can only set one way.
 */
export function termsLines(terms: SellerMandateTerms, selling: Selling): string[] {
  return [
    'The agent asks your administrator for these limits, and nothing more.',
    ...sellerMandateWords(terms).map((row) => `  ${row.label}: ${row.value}`),
    selling.offer
      ? `What it sells, the lowest price, the most outstanding, how far ahead, the buyers, who decides${openedBy(selling.offer).length > 0 ? ', the terms it may bargain over' : ''} and the end date are your answers. The units, the most for one order, both charge floors and the free cancellation are what your offer already fixes.`
      : 'Every limit above is your answer. A job is one unit an order, and free cancellation ends when work starts.',
    ...(openedBy(selling.offer).length > 0
      ? []
      : ['Your offer opens no term to bargaining, so the agent may bargain over none.']),
    `It excludes no buyer or country and asks no business check. For those, ${WRITTEN_WHOLE}.`,
  ]
}

const until = (seconds: bigint) => new Date(Number(seconds) * 1000).toISOString()

/** The words for an ask that waits, with the link and the request id for the person who decides. */
function waitingLines(asked: AskedChange): string[] {
  const { request, link } = asked
  return [
    `Send your person this link to decide it with their passkey: ${link}`,
    `The request id is ${request.id}. It waits until ${until(request.expiresAt)}, and the link grants nothing to whoever opens it.`,
    'This agent sells nothing until its administrator signs.',
  ]
}

const ENDED: Record<Exclude<ApprovalRequest['status']['state'], 'waiting' | 'active'>, string> = {
  approved:
    "Your administrator approved it, and their passkey still has to sign the seller's mandate. This agent sells nothing until it has.",
  executing: "The seller's mandate is landing. This agent sells nothing until it has.",
  declined:
    "Your business's administrator declined it, so this agent sells nothing and asks for nothing more by itself.",
  expired: 'It lapsed before anyone decided it, so this agent sells nothing.',
  stale: "The agent's seller's mandate changed since it asked, so it can never apply.",
  failed: "The seller's mandate didn't land, so this agent sells nothing.",
  cancelled: 'It was taken back before anyone decided it, so this agent sells nothing.',
}

/**
 * Where an ask for a seller's mandate stands, in lines a person or a model can act on. `inForce`
 * is whether Avow serves the agent a mandate now, which is the only thing that says one is in
 * force. A request that reads as signed while Avow serves none is said as it is, so nobody is
 * told the agent can sell when it can't.
 */
export function askLines(asked: AskedChange, how: string, inForce: boolean): string[] {
  const { request } = asked
  const s = request.status.state
  const head = `Request ${request.id} asks your business's administrator for a seller's mandate.`
  const again = `To ask again with other limits, ${how}. Avow takes no new ask for a day after a decline.`
  if (s === 'waiting') return [head, ...waitingLines(asked)]
  if (s === 'active') {
    return inForce
      ? [head, "It is signed, and the seller's mandate is in force."]
      : [head, SIGNED_AND_UNSERVED, again]
  }
  return hasSettled(request) ? [head, ENDED[s], again] : [head, ENDED[s]]
}

/**
 * What a person is told when they ask while an ask already waits: that nothing more was asked,
 * what the waiting ask carries, since that is what a signature would grant, and how to change it.
 */
export function waitingAskLines(asked: AskedChange, terms: SellerMandateTerms): string[] {
  return [
    `An ask for a seller's mandate already waits on your business's administrator, request ${asked.request.id}, so nothing more was asked and no answer given now was sent.`,
    'The ask that waits carries these limits.',
    ...sellerMandateWords(terms).map((row) => `  ${row.label}: ${row.value}`),
    ...waitingLines(asked),
    'To change what it asks for, your administrator declines it, or it lapses, and then you ask again.',
  ]
}

type Services = Pick<
  SandboxServices,
  | 'sellerStanding'
  | 'keptSellAsk'
  | 'termsToSell'
  | 'askToSell'
  | 'published'
  | 'setAcceptAt'
  | 'keptAcceptAts'
>

/** What guided setup needs from whoever runs it. */
export interface GuidedDeps {
  services: Services
  /** What is being sold: a service, or a job. */
  category: SellerCategory
  /** The answers given up front, as flags or a tool's arguments. */
  input: GuidedInput
  /** Asks one question on a terminal, or null where nobody can type. */
  ask: ((question: string) => Promise<string | null>) | null
  log: (line: string) => void
  now: () => bigint
  /** The orders that wait on the business now, by id, which the ask is kept with. */
  orders?: readonly string[]
  /**
   * Whether a person asked for guided setup by name. Then an ask that ended is asked again with
   * their new answers. A sale attempt that leads here never asks again after one ended.
   */
  byName: boolean
}

/**
 * How guided setup ended. Only `ready` and `open` leave the agent able to sell, now or later, and
 * `ready` is said only of what Avow answers, never of an ask the folder kept.
 */
export type GuidedEnd =
  /** A mandate is in force, or the deployment holds none, so there was nothing to set up. */
  | { at: 'ready' }
  /** An ask waits on the administrator, made now or found in the folder. */
  | { at: 'open'; asked: AskedChange }
  /** The ask the folder kept ended with no mandate, so nothing more is asked. */
  | { at: 'ended'; asked: AskedChange }
  /** Nobody could answer here, so the exact command to run was named. */
  | { at: 'unanswered'; command: string }
  /** The answers build no terms, or Avow refused the ask. */
  | { at: 'refused'; why: string }

/**
 * Runs guided setup. It asks nothing where a mandate is in force or the deployment holds none.
 * An ask the folder kept is read again and never made twice, and one whose answer never came back
 * is sent once more. Otherwise it asks each missing question, shows the terms they make, asks the
 * administrator with exactly those, and hands over the link.
 */
export async function guidedSetup(deps: GuidedDeps): Promise<GuidedEnd> {
  const { services, log } = deps
  const how = `run ${GUIDED_COMMAND}`
  const standing = await services.sellerStanding()
  // The accept-at price is the folder's own, so with no mandate to ask for it's set by itself.
  const { accept_at: acceptAt, ...others } = deps.input
  if (standing.state !== 'missing' && acceptAt !== undefined) {
    const set = await setAcceptAt(services, acceptAt, { asking: others.may_bargain !== undefined })
    if ('stop' in set) return refuse(deps, set.stop)
    log(set.said)
    if (Object.values(others).every((v) => v === undefined)) return { at: 'ready' }
    return guidedSetup({ ...deps, input: others })
  }
  // A mandate in force is replaced, never set up again, and the one change guided setup asks
  // for then is to let the agent bargain over terms the person names.
  if (standing.state === 'in_force' && deps.input.may_bargain !== undefined) {
    const ignored = (Object.keys(deps.input) as Key[]).filter(
      (key) => key !== 'may_bargain' && deps.input[key] !== undefined,
    )
    const unused = ignoredWords(ignored.map(flagOf), WRITTEN_WHOLE)
    if (unused) log(unused)
    const asked = bargainAsk(
      standing.chain.current.signed.message,
      deps.input.may_bargain,
      openedByAll(await services.published()),
    )
    if ('stop' in asked) return refuse(deps, asked.stop)
    if ('said' in asked) {
      log(asked.said)
      return { at: 'ready' }
    }
    for (const line of asked.shown) log(line)
    return sendAsk(deps, asked.terms)
  }
  if (standing.state !== 'missing') return { at: 'ready' }
  const kept = await services.keptSellAsk()
  if (kept?.asked) {
    // An ask that waits is said to, with what it carries, and nothing more is asked. One that
    // ended is asked again only when a person runs this by name. A request that reads as signed
    // counts as ended only once Avow still serves this agent no mandate after it.
    if (!hasSettled(kept.asked.request)) {
      // The price is the folder's own, so it's set while the ask waits and the ask stays as it is.
      if (acceptAt !== undefined) {
        const set = await setAcceptAt(services, acceptAt)
        log('stop' in set ? set.stop : set.said)
      }
      const lines =
        kept.asked.request.status.state === 'waiting'
          ? waitingAskLines(kept.asked, kept.terms)
          : askLines(kept.asked, how, false)
      for (const line of lines) log(line)
      return { at: 'open', asked: kept.asked }
    }
    // The standing was read before the kept ask. A signature that landed between the two reads
    // leaves the standing reading as missing and the request as signed. Avow records the mandate
    // and marks the request active in one step, so the standing read after the request is the
    // one that says whether a mandate is in force.
    if (isUsable(kept.asked.request) && (await services.sellerStanding()).state === 'in_force') {
      for (const line of askLines(kept.asked, how, true)) log(line)
      return { at: 'ready' }
    }
    if (!deps.byName) {
      for (const line of askLines(kept.asked, how, false)) log(line)
      return { at: 'ended', asked: kept.asked }
    }
  }
  let terms: SellerMandateTerms
  if (kept && kept.asked === null) {
    // The folder kept terms whose ask never got an answer, so the same ask goes once more.
    terms = kept.terms
  } else {
    const selling = sellingOf(await services.published(), deps.category)
    if ('ok' in selling) return refuse(deps, problemWords(selling))
    log(
      "Guided setup. Avow holds no seller's mandate for this agent, so it sells nothing yet. Your answers become the limits it asks your administrator to sign.",
    )
    const input = { ...deps.input }
    // Each answer still missing is asked on a terminal, and one that doesn't read is asked again
    // with why. Where nobody can type, the answers given stand as they are.
    let ask = deps.ask
    for (const q of questions(selling)) {
      if (input[q.key] !== undefined) {
        const given = READ[q.key](input[q.key], selling, deps.now())
        if ('stop' in given) return refuse(deps, given.stop)
        if (!('error' in given)) continue
        if (!ask) return refuse(deps, `${flagOf(q.key)} doesn't read. ${given.error}`)
        log(`${flagOf(q.key)} ${String(input[q.key])} doesn't read. ${given.error}`)
        delete input[q.key]
      }
      while (ask) {
        const typed = (
          await ask(`${q.ask}${q.optional ? '. Press Enter to leave it out' : ''}: `)
        )?.trim()
        if (typed === undefined) ask = null
        else if (q.optional && typed === '') break
        else {
          const read = READ[q.key](typed, selling, deps.now())
          if ('stop' in read) return refuse(deps, read.stop)
          if ('error' in read) log(read.error)
          else {
            const lowest = READ.lowest_price(input.lowest_price)
            const under =
              q.key === 'accept_at' && typeof read.value === 'bigint' && 'value' in lowest
                ? underLowest(read.value, lowest.value)
                : null
            if (under) {
              log(under)
              continue
            }
            input[q.key] = typed
            break
          }
        }
      }
    }
    const read = readGuidedInput(input, selling, deps.now())
    if ('error' in read) return refuse(deps, read.error)
    if (!read.ok) {
      const command = guidedCommandFor(input, read.missing)
      log('Nobody can answer here, so nothing was asked. Run this with each answer filled in.')
      log(`  ${command}`)
      for (const q of missingAnswers(selling, read.missing)) log(`  ${flagOf(q.key)}: ${q.ask}`)
      return { at: 'unanswered', command }
    }
    const built = await services.termsToSell(read.answers, deps.category)
    if (!built.ok) return refuse(deps, problemWords(built))
    terms = built.terms
    for (const line of termsLines(terms, selling)) log(line)
    const kept = await keepAnswered(services, selling, read.acceptAt)
    if (kept) log(kept)
  }
  return sendAsk(deps, terms)
}

/**
 * Keeps the accept-at price a person answered, forgets an earlier one when they answered none, and
 * leaves it as it was when they gave no answer. It says which, or null for an offer whose price is
 * fixed. It's no part of what the administrator signs.
 */
export async function keepAnswered(
  services: Pick<SandboxServices, 'setAcceptAt' | 'keptAcceptAts'>,
  selling: Selling,
  acceptAt: bigint | null | undefined,
): Promise<string | null> {
  const { offer } = selling
  if (offer === null || isJobOfferVersion(offer) || !openedBy(offer).includes('unitPrice')) {
    return null
  }
  const { name } = offer.item
  if (acceptAt === undefined) {
    const kept = (await services.keptAcceptAts()).some((p) => p.item === name)
    return kept
      ? `The accept-at price you set earlier for ${quotedText(name)} stays. Your agent uses it while it's above the lowest price your administrator signs.`
      : acceptAtSaid(name, false)
  }
  await services.setAcceptAt(name, acceptAt)
  return acceptAtSaid(name, acceptAt !== null)
}

/** Asks the administrator for these terms, and says where the ask stands or why none was taken. */
async function sendAsk(deps: GuidedDeps, terms: SellerMandateTerms): Promise<GuidedEnd> {
  const { services, log } = deps
  const how = `run ${GUIDED_COMMAND}`
  try {
    const outcome = await services.askToSell(terms, deps.orders)
    if (!outcome.ok) return refuse(deps, outcome.notice)
    for (const line of askLines(outcome.asked, how, false)) log(line)
    return { at: 'open', asked: outcome.asked }
  } catch (error) {
    if (error instanceof SellAskWaiting) {
      for (const line of waitingAskLines(error.asked, error.terms)) log(line)
      return { at: 'open', asked: error.asked }
    }
    // Avow refused the ask, as after ten in a day or within a day of a decline. Nothing asks again.
    if (error instanceof AvowApiError && error.definite && error.reason) {
      return refuse(
        deps,
        `Avow took no ask for a seller's mandate (${error.reason}). ${describeReason(error.reason)}. This agent sells nothing, and nothing asks again by itself.`,
      )
    }
    throw error
  }
}

function refuse(deps: GuidedDeps, why: string): GuidedEnd {
  deps.log(why)
  return { at: 'refused', why }
}

/**
 * Runs guided setup and, when it leaves an ask open, waits for the administrator's decision. It
 * answers whether the agent can sell now. A command that sells one thing and stops waits this
 * way, so a first run pauses for the signature and carries on, where a listener waits beside its
 * inboxes instead.
 */
export async function guidedUntilSigned(
  deps: GuidedDeps & {
    services: Services & Pick<SandboxServices, 'awaitSellRequest'>
    signal?: AbortSignal
  },
): Promise<boolean> {
  const end = await guidedSetup(deps)
  if (end.at === 'ready') return true
  if (end.at !== 'open') return false
  deps.log('Waiting for the decision. Stop with Ctrl+C, and the request keeps waiting.')
  const settled = await deps.services.awaitSellRequest(end.asked.request.id, {
    ...(deps.signal ? { signal: deps.signal } : {}),
  })
  // A request that reads as signed is in force only once Avow serves the mandate.
  const inForce =
    isUsable(settled.request) && (await deps.services.sellerStanding()).state === 'in_force'
  for (const line of askLines(settled, `run ${GUIDED_COMMAND}`, inForce)) deps.log(line)
  return inForce
}

/**
 * `avow-sandbox ask-to-sell` with no `--terms`, which is guided setup by name. Flags answer the
 * questions up front, a terminal asks the rest, and it waits for the decision. It exits with 0
 * once the agent can sell, and 1 otherwise.
 */
export async function guidedCommand(args: readonly string[]): Promise<void> {
  const input = readGuidedArgs(args)
  if ('error' in input) {
    console.error(input.error)
    process.exit(1)
  }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  const lines = process.stdin.isTTY
    ? createInterface({ input: process.stdin, output: process.stdout })
    : null
  const services = await sandboxServices({ store: fileStore() })
  const ready = await guidedUntilSigned({
    services,
    category: soldCategory(await services.published()),
    input,
    ask: lines ? (question) => lines.question(question).catch(() => null) : null,
    log: (line) => console.log(line),
    now: () => BigInt(Math.floor(Date.now() / 1000)),
    byName: true,
    signal: stop.signal,
  }).finally(() => lines?.close())
  process.exit(ready ? 0 : 1)
}
