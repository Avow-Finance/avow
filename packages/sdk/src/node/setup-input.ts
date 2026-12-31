import {
  COUNTRY_RULE,
  describeReason,
  type GivenLimits,
  isSuggestedReason,
  neverAsksProblem,
  SETUP_CATEGORIES,
  type SellerMandateTerms,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SuggestionContext,
  setupCategoriesJson,
  setupDraftBusinessJson,
  setupSellerJson,
  suggestedBuyer,
  suggestedReasons,
} from '@avow-finance/spec'
import { zeroAddress } from 'viem'
import type { SetupProposal } from '../sandbox/setup-request.js'
import { type ConnectProposal, TRIAL_SENTENCE } from '../sandbox/trial.js'

/**
 * A setup's proposal as a model or a person writes it, for the MCP server's `set_up_avow` and the
 * command's `set-up --proposal`. A buyer's mandate is required, with a seller's
 * beside it when the task sells too, except where the deployment takes an agent that only sells. Amounts are dollars and the end date is a day, and every reason is
 * the agent's own line for the limit beside it. Nothing here chooses a limit: each one left out is
 * named, and nothing is asked. The one exception is `try`, which the MCP server answers with Avow's
 * trial proposal in place of a buyer's mandate, with reasons the SDK writes and labels as Avow's.
 * Where the deployment suggests figures, the MCP server hands them here, and each limit left out
 * starts from Avow's figure, labelled as Avow's, while every one given stays as it was given.
 */
export const SETUP_INPUT_SHAPE = {
  type: 'object',
  properties: {
    businessName: {
      type: 'string',
      description:
        "Only when your person told you it: the business's name exactly as they said it, on one line of plain text. Otherwise leave it out, never ask for it first and never make one up, since your person can choose it on the setup page. A setup with a seller needs it",
    },
    country: {
      type: 'string',
      description:
        "Only when your person told you it: the business's country as two capital letters, such as JP, or GB for the United Kingdom. Otherwise leave it out, never ask for it first and never guess it, since the setup page reads it from their browser. A setup with a seller needs it",
    },
    name: {
      type: 'string',
      description:
        'The name your person sees for this agent. Pick one that says what it does, such as "Research agent", and never ask for it. Left out, it goes by the client it runs in',
    },
    buyer: {
      type: 'object',
      description: `The buyer's mandate to propose, for an agent that buys: suppliers (a list of at least one business id; for a test service, a test seller's businessId from test_sellers or npx avow-sandbox test-sellers), optional categories it commits to (any of ${SETUP_CATEGORIES.join(', ')}, each once in that order; compute books a GPU through Avow's GPU adapter alone, such as Avow's demo GPU supplier, compute-job runs jobs, and service orders services, which is what every test seller sells, H100 hours among them; left out, your person chooses them on the setup page), perCommitment and atOnce in dollars, an optional inPeriod in dollars over periodDays, ends as YYYY-MM-DD, and reasons with one line of your own for each of suppliers, categories when you give them, perCommitment, atOnce, inPeriod when you give it, and ends. askAbove, in dollars with its own reason, is the price above which a booking waits for your person's approval, given only when they told you one. Where this Avow deployment suggests figures, leave out every limit your person didn't give, or the whole of buyer when they gave none. The setup then starts from Avow's figures, labelled as Avow's and never as your words, and your person changes them before they approve. Elsewhere the answer names each limit it still needs. Leave it out when you set try`,
    },
    seller: {
      type: 'object',
      description:
        "The seller's mandate to propose, when the task sells, beside the buyer's, or alone for an agent that only sells, which some Avow deployments don't take yet: terms exactly as a seller's mandate's terms without signingKey, which this agent makes, with amounts as decimal strings of micros and times as decimal strings of seconds, and reason, one line of your own for the whole of it",
    },
    try: {
      type: 'boolean',
      description: `Set it in place of buyer when your person only wants to try Avow and gave you no limits. The setup then proposes Avow's trial proposal, which the SDK builds and words itself, asking for ${TRIAL_SENTENCE}. It's labelled as Avow's trial proposal, never as your words, and your person sets the limits that land when they approve`,
    },
  },
  additionalProperties: false,
} as const

const DAY = 86_400

/** Why a proposal that names no supplier is refused, and where an agent finds one. */
const NO_SUPPLIERS =
  "buyer.suppliers has to list at least one business id. For a test service, use a test seller's businessId from test_sellers, or from npx avow-sandbox test-sellers in a terminal"

/**
 * The business a call drafts from what its person said. A model fills a field it has nothing for
 * with an empty string or null, which says no more than leaving it out, so it's read as left out.
 */
export function readDraftBusiness(name: unknown, country: unknown) {
  const said = (value: unknown) =>
    value !== undefined && value !== null && !(typeof value === 'string' && value.trim() === '')
  return setupDraftBusinessJson.safeParse({
    ...(said(name) ? { legalName: name } : {}),
    ...(said(country) ? { country } : {}),
  })
}

/** Dollars as micros, refusing anything but a positive amount of at most six decimal places. */
export function micros(value: unknown, what: string): bigint {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${what} has to be a number of dollars above zero`)
  }
  const scaled = Math.round(value * 1_000_000)
  if (Math.abs(scaled - value * 1_000_000) > 1e-6 || !Number.isSafeInteger(scaled)) {
    throw new RangeError(`${what} has at most six decimal places`)
  }
  return BigInt(scaled)
}

/** The last second of a day given as YYYY-MM-DD, in UTC. */
export function endOf(value: unknown): bigint {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RangeError('ends has to be a day as YYYY-MM-DD')
  }
  const at = Date.parse(`${value}T23:59:59Z`)
  if (Number.isNaN(at)) throw new RangeError('ends has to be a day that exists')
  return BigInt(Math.floor(at / 1000))
}

const text = (value: unknown, what: string): string => {
  // Avow's words for a figure it suggests are only ever the SDK's to write.
  if (typeof value !== 'string' || value.trim() === '' || isSuggestedReason(value.trim())) {
    throw new RangeError(`${what} has to be a line of your own`)
  }
  return value
}

const record = (value: unknown, what: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new RangeError(`${what} has to be an object`)
  }
  return value as Record<string, unknown>
}

/** The categories a buyer's mandate names, each once in the spec's order, or none when left out. */
function categoriesOf(value: unknown): SetupBuyer['categories'] {
  if (value === undefined) return undefined
  const read = setupCategoriesJson.safeParse(value)
  if (!read.success) {
    throw new RangeError(
      `buyer.categories has to list some of ${SETUP_CATEGORIES.join(', ')}, each once and in that order`,
    )
  }
  return read.data
}

/** A buyer's mandate with a reason for each limit in it. */
interface ReasonedBuyer {
  buyer: SetupBuyer
  reasons: SetupBuyerReasons
}

/** The limits of a buyer's mandate a call can give, each with a reason of its own. */
const BUYER_LIMITS = [
  'suppliers',
  'categories',
  'perCommitment',
  'atOnce',
  'askAbove',
  'inPeriod',
  'ends',
] as const

/** Whether a call says anything in a field. A model fills one it has nothing for with these. */
const says = (value: unknown) => value !== undefined && value !== null && value !== ''

/**
 * Refuses a field this tool doesn't know, by name. Read past, a limit the person gave under another
 * name would be dropped, and Avow's figure, which may be looser, would stand in its place.
 */
function knownOnly(raw: Record<string, unknown>, known: readonly string[], where = '') {
  const other = Object.keys(raw).find((k) => says(raw[k]) && !known.includes(k))
  if (other === undefined) return
  throw new RangeError(
    `${where}${other} isn't a field set_up_avow knows, so nothing was proposed. ${where ? `Under ${where.slice(0, -1)} it takes` : 'It takes'} ${known.join(', ')}`,
  )
}

/** The limit over a period a call gives, or undefined when it gives none. */
function periodOf(raw: Record<string, unknown>): SetupBuyer['pricePeriodLimit'] | undefined {
  const days = raw.periodDays
  if (raw.inPeriod === undefined || raw.inPeriod === null) {
    if (!says(days)) return undefined
    throw new RangeError('buyer.periodDays needs buyer.inPeriod, the dollars over those days')
  }
  if (typeof days !== 'number' || !Number.isInteger(days) || days <= 0) {
    throw new RangeError('buyer.periodDays has to be a whole number of days')
  }
  return { amount: micros(raw.inPeriod, 'buyer.inPeriod'), period: BigInt(days * DAY) }
}

/** The suppliers a call names. Avow refuses a mandate that names none, so that's refused here, by name. */
function suppliersOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((s) => typeof s !== 'string')) {
    throw new RangeError('buyer.suppliers has to be a list of business ids')
  }
  if (value.length === 0) throw new RangeError(NO_SUPPLIERS)
  return value as string[]
}

/**
 * The buyer's mandate a call gives, each limit in it with its reason. Without a suggestion every
 * limit has to be there. With one, each limit left out is Avow's figure under Avow's words.
 */
function buyerOf(raw: Record<string, unknown>, suggestion?: SuggestionContext): ReasonedBuyer {
  knownOnly(raw, [...BUYER_LIMITS, 'periodDays', 'reasons'], 'buyer.')
  const left = (v: unknown) => suggestion !== undefined && (v === undefined || v === null)
  const said = raw.reasons === undefined && suggestion ? {} : raw.reasons
  const reasons = record(said, 'buyer.reasons')
  knownOnly(reasons, BUYER_LIMITS, 'buyer.reasons.')
  const why = (field: string) => text(reasons[field], `buyer.reasons.${field}`)
  const given: { -readonly [K in keyof GivenLimits]: GivenLimits[K] } = {}
  const own: Partial<SetupBuyerReasons> = {}
  if (!left(raw.suppliers)) {
    given.suppliers = suppliersOf(raw.suppliers)
    own.suppliers = why('suppliers')
  }
  const categories = categoriesOf(raw.categories)
  if (categories) {
    given.categories = categories
    own.categories = why('categories')
  }
  if (!left(raw.perCommitment)) {
    given.capPerCommitment = micros(raw.perCommitment, 'buyer.perCommitment')
    own.capPerCommitment = why('perCommitment')
  }
  if (!left(raw.atOnce)) {
    given.capOpenReserves = micros(raw.atOnce, 'buyer.atOnce')
    own.capOpenReserves = why('atOnce')
  }
  if (raw.askAbove !== undefined && raw.askAbove !== null) {
    given.approvalAbovePrice = micros(raw.askAbove, 'buyer.askAbove')
    own.approvalAbovePrice = why('askAbove')
  }
  const period = periodOf(raw)
  if (period) {
    given.pricePeriodLimit = period
    own.pricePeriodLimit = why('inPeriod')
  }
  if (!left(raw.ends)) {
    given.expiry = endOf(raw.ends)
    own.expiry = why('ends')
  }
  if (!suggestion) {
    // Every required limit was read above, or a RangeError named the first one missing.
    const buyer = { ...given, pricePeriodLimit: period ?? null } as SetupBuyer
    return { buyer, reasons: own as SetupBuyerReasons }
  }
  const buyer = suggestedBuyer(given, suggestion)
  const never = neverAsksProblem(buyer)
  if (never) {
    throw new RangeError(
      given.pricePeriodLimit
        ? `${never}. Ask your person which of the two to change.`
        : `${never}. That limit is Avow's suggestion, so ask your person for theirs and give it as buyer.inPeriod with buyer.periodDays.`,
    )
  }
  return { buyer, reasons: suggestedReasons(buyer, own) }
}

/**
 * What an agent that only sells proposes when it connects, from the tool's `seller`, read exactly as
 * a setup's seller is.
 */
export function sellingProposal(raw: unknown): ConnectProposal {
  const { seller, reason } = sellerOf(record(raw, 'seller'))
  return { buyer: null, seller, reasons: { buyer: null, seller: { terms: reason } } }
}

function sellerOf(raw: Record<string, unknown>) {
  const terms = record(raw.terms, 'seller.terms')
  if ('signingKey' in terms) {
    throw new RangeError('Leave signingKey out of seller.terms: this agent makes its own')
  }
  // The terms are read with a stand-in key, which the SDK replaces with the key it makes.
  const read = setupSellerJson.safeParse({ ...terms, signingKey: zeroAddress })
  if (!read.success) {
    throw new RangeError(
      "seller.terms aren't a seller's mandate's terms the spec reads, with amounts as decimal strings of micros",
    )
  }
  const { signingKey: _stand, ...seller } = read.data as SellerMandateTerms
  return { seller, reason: text(raw.reason, 'seller.reason') }
}

/**
 * The proposal a tool call or a proposal file gives, or a `RangeError` naming the first thing that
 * can't be read. Avow checks the proposal again in full when it takes it. Given `trial`, the
 * buyer's part of Avow's trial proposal, a call that sets `try` proposes it in place of a buyer.
 * Given `suggestion`, what the deployment suggests, a call may leave out any limit or all of them.
 * With `sellerOnly`, where the deployment takes an agent that only sells, a call that gives a seller
 * and no buyer proposes selling alone, and nothing is suggested in the buyer's place.
 */
export function readSetupInput(
  args: Record<string, unknown>,
  trial?: ReasonedBuyer,
  suggestion?: SuggestionContext,
  sellerOnly = false,
): SetupProposal {
  knownOnly(args, Object.keys(SETUP_INPUT_SHAPE.properties))
  const business = readDraftBusiness(args.businessName, args.country)
  if (!business.success) {
    throw new RangeError(
      `businessName has to be the business name on one line of plain text, and country ${COUNTRY_RULE}`,
    )
  }
  if (typeof args.name !== 'string' || args.name.trim() === '') {
    throw new RangeError('name has to be the name your person sees for this agent')
  }
  if (args.try !== undefined && typeof args.try !== 'boolean') {
    throw new RangeError('try has to be true or false')
  }
  if (args.try === true) {
    if (args.buyer !== undefined) {
      throw new RangeError(
        "Give buyer or set try, not both. try proposes Avow's trial in place of a buyer",
      )
    }
    if (!trial) throw new RangeError('try is for the set_up_avow tool, which builds the trial')
  }
  if (sellerOnly && args.buyer == null && args.seller != null && args.try !== true) {
    const { seller, reason } = sellerOf(record(args.seller, 'seller'))
    return {
      business: business.data,
      label: args.name,
      buyer: null,
      seller,
      reasons: { buyer: null, seller: { terms: reason } },
    }
  }
  if (args.buyer === undefined && !suggestion && !(args.try === true && trial)) {
    throw new RangeError(
      `${describeReason('setup.buyer_required')}. A buyer's mandate is required for now, with a seller's beside it when the task sells.`,
    )
  }
  const buyer =
    args.try === true && trial ? trial : buyerOf(record(args.buyer ?? {}, 'buyer'), suggestion)
  const seller = args.seller === undefined ? null : sellerOf(record(args.seller, 'seller'))
  return {
    business: business.data,
    label: args.name,
    buyer: buyer.buyer,
    seller: seller?.seller ?? null,
    reasons: {
      buyer: buyer.reasons,
      seller: seller ? { terms: seller.reason } : null,
    },
  }
}
