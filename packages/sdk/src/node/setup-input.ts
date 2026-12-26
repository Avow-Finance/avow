import {
  describeReason,
  SETUP_CATEGORIES,
  type SellerMandateTerms,
  type SetupBuyer,
  type SetupBuyerReasons,
  setupCategoriesJson,
  setupDraftBusinessJson,
  setupSellerJson,
} from '@avow-finance/spec'
import { zeroAddress } from 'viem'
import type { SetupProposal } from '../sandbox/setup-request.js'
import { TRIAL_SENTENCE } from '../sandbox/trial.js'

/**
 * A setup's proposal as a model or a person writes it, for the MCP server's `set_up_avow` and the
 * command's `set-up --proposal`. A buyer's mandate is required for now, and a seller's may come
 * beside it. Amounts are dollars and the end date is a day, and every reason is
 * the agent's own line for the limit beside it. Nothing here chooses a limit: each one left out is
 * named, and nothing is asked. The one exception is `try`, which the MCP server answers with Avow's
 * trial proposal in place of a buyer's mandate, with reasons the SDK writes and labels as Avow's.
 */
export const SETUP_INPUT_SHAPE = {
  type: 'object',
  properties: {
    businessName: {
      type: 'string',
      description:
        "Only when your person told you it: the business's name exactly as they said it, on one line of plain text. Otherwise leave it out, never ask for it first and never make one up, since the setup page offers a name. A setup with a seller needs it",
    },
    country: {
      type: 'string',
      description:
        "Only when your person told you it: the business's country as two capital letters, such as JP or US. Otherwise leave it out, never ask for it first and never guess it, since the setup page reads it from their browser. A setup with a seller needs it",
    },
    name: {
      type: 'string',
      description:
        'The name your person sees for this agent. Pick one that says what it does, such as "Research agent", and never ask for it',
    },
    buyer: {
      type: 'object',
      description: `The buyer's mandate to propose, which a setup needs for now: suppliers (a list of at least one business id; for a test service, a test seller's businessId from test_sellers or npx avow-sandbox test-sellers), optional categories it commits to (any of ${SETUP_CATEGORIES.join(', ')}, each once in that order; compute books a GPU through Avow's GPU adapter alone, such as Avow's demo GPU supplier, compute-job runs jobs, and service orders services, which is what every test seller sells, H100 hours among them; left out, your person chooses them on the setup page), perCommitment and atOnce in dollars, which count what the business's lock holds and never the price, an optional pricePerBooking in dollars for the most one booking's price may come to, an optional inPeriod in dollars over periodDays, ends as YYYY-MM-DD, and reasons with one line of your own for each of suppliers, categories when you give them, perCommitment, atOnce, pricePerBooking when you give it, inPeriod when you give it, and ends. Leave it out when you set try`,
    },
    seller: {
      type: 'object',
      description:
        "The seller's mandate to propose beside the buyer's, when the task sells: terms exactly as a seller's mandate's terms without signingKey, which this agent makes, with amounts as decimal strings of micros and times as decimal strings of seconds, and reason, one line of your own for the whole of it",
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
  if (typeof value !== 'string' || value.trim() === '') {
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

function buyerOf(raw: Record<string, unknown>) {
  const reasons = record(raw.reasons, 'buyer.reasons')
  if (!Array.isArray(raw.suppliers) || raw.suppliers.some((s) => typeof s !== 'string')) {
    throw new RangeError('buyer.suppliers has to be a list of business ids')
  }
  // Avow refuses a buyer's mandate that names no supplier, so it's refused here first, by name.
  if (raw.suppliers.length === 0) throw new RangeError(NO_SUPPLIERS)
  const period =
    raw.inPeriod === undefined
      ? null
      : {
          amount: micros(raw.inPeriod, 'buyer.inPeriod'),
          period: (() => {
            const days = raw.periodDays
            if (typeof days !== 'number' || !Number.isInteger(days) || days <= 0) {
              throw new RangeError('buyer.periodDays has to be a whole number of days')
            }
            return BigInt(days * DAY)
          })(),
        }
  const categories = categoriesOf(raw.categories)
  const price =
    raw.pricePerBooking === undefined
      ? undefined
      : micros(raw.pricePerBooking, 'buyer.pricePerBooking')
  const buyer: SetupBuyer = {
    suppliers: raw.suppliers as string[],
    ...(categories ? { categories } : {}),
    capPerCommitment: micros(raw.perCommitment, 'buyer.perCommitment'),
    capOpenReserves: micros(raw.atOnce, 'buyer.atOnce'),
    ...(price === undefined ? {} : { priceLimit: price }),
    pricePeriodLimit: period,
    expiry: endOf(raw.ends),
  }
  return {
    buyer,
    reasons: {
      suppliers: text(reasons.suppliers, 'buyer.reasons.suppliers'),
      ...(categories ? { categories: text(reasons.categories, 'buyer.reasons.categories') } : {}),
      capPerCommitment: text(reasons.perCommitment, 'buyer.reasons.perCommitment'),
      capOpenReserves: text(reasons.atOnce, 'buyer.reasons.atOnce'),
      ...(price === undefined
        ? {}
        : { priceLimit: text(reasons.pricePerBooking, 'buyer.reasons.pricePerBooking') }),
      ...(period ? { pricePeriodLimit: text(reasons.inPeriod, 'buyer.reasons.inPeriod') } : {}),
      expiry: text(reasons.ends, 'buyer.reasons.ends'),
    },
  }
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
 */
export function readSetupInput(
  args: Record<string, unknown>,
  trial?: { buyer: SetupBuyer; reasons: SetupBuyerReasons },
): SetupProposal {
  const business = readDraftBusiness(args.businessName, args.country)
  if (!business.success) {
    throw new RangeError(
      'businessName has to be the business name on one line of plain text, and country two capital letters such as JP',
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
  // Avow takes a setup only with a buyer's mandate for now, so one without is refused here first.
  if (args.buyer === undefined && !(args.try === true && trial)) {
    throw new RangeError(
      `${describeReason('setup.buyer_required')}. A buyer's mandate is required for now, with a seller's beside it when the task sells.`,
    )
  }
  const buyer = args.try === true && trial ? trial : buyerOf(record(args.buyer, 'buyer'))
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
