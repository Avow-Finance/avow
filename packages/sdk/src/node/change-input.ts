import { SETUP_CATEGORIES, type SetupCategory, setupCategoriesJson } from '@avow-finance/spec'
import type { MandateChangeInput, NamedMandateChange } from '../sandbox/requests.js'
import { endOf, micros } from './setup-input.js'
import { type AmountWriter, dollarsNumber } from './tool-answer.js'

/**
 * One change to the agent's mandate as a model or a person writes it, for the MCP server's
 * `request_change` with kind `change` and the command's `ask-to-change --change <file>`. Amounts
 * are dollars and the end is a day. Every change comes with one line of the agent's own saying
 * why, and nothing here chooses a value: each change is asked for only when it's given.
 */
export const CHANGE_INPUT_PROPERTIES = {
  add_suppliers: {
    description:
      'For change: business ids of suppliers to add, or the one word all_test_sellers for every test seller the sandbox lists, which the SDK expands',
  },
  remove_suppliers: {
    type: 'array',
    items: { type: 'string' },
    description:
      'For change: business ids of suppliers your mandate names that it should stop naming',
  },
  categories: {
    type: 'array',
    items: { type: 'string', enum: [...SETUP_CATEGORIES] },
    description: `For change: every category your mandate should commit to, each once in the order ${SETUP_CATEGORIES.join(', ')}. compute books GPUs, compute-job runs jobs, service orders services`,
  },
  per_commitment: {
    type: 'number',
    description: 'For change: the most in dollars for one commitment',
  },
  at_once: { type: 'number', description: 'For change: the most in dollars held at once' },
  in_period: {
    type: 'number',
    description: 'For change: the most in dollars committed over period_days, a rolling window',
  },
  period_days: {
    type: 'number',
    description: 'For change: the whole number of days in_period counts over',
  },
  drop_period: {
    type: 'boolean',
    description: 'For change: true to ask that your mandate hold no limit over a period',
  },
  ends: {
    type: 'string',
    description: 'For change: the day your mandate should end, as YYYY-MM-DD',
  },
  reasons: {
    type: 'object',
    description:
      'For change: one line of your own for each change you ask for, under suppliers, categories, per_commitment, at_once, in_period (also for drop_period) and ends',
  },
} as const

const DAY = 86_400

const ids = (value: unknown, what: string): string[] => {
  if (!Array.isArray(value) || value.some((s) => typeof s !== 'string' || s.trim() === '')) {
    throw new RangeError(`${what} has to be a list of business ids`)
  }
  return value.map((s: string) => s.trim())
}

const line = (value: unknown, what: string): string => {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new RangeError(`${what} has to be a line of your own saying why`)
  }
  return value
}

/** The change a tool call or a change file gives, or a `RangeError` naming the first thing wrong. */
export function readChangeInput(
  args: Record<string, unknown>,
  /** How an amount is read, a number of dollars unless the caller takes another form too. */
  amount: (value: unknown, what: string) => bigint = micros,
): MandateChangeInput {
  const raw = args.reasons ?? {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RangeError('reasons has to be an object')
  }
  const reasons = raw as Record<string, unknown>
  const why = (key: string) => line(reasons[key], `reasons.${key}`)
  const change: MandateChangeInput = { reasons: {} }
  const add =
    args.add_suppliers === undefined
      ? undefined
      : args.add_suppliers === 'all_test_sellers'
        ? ('test_sellers' as const)
        : ids(args.add_suppliers, 'add_suppliers')
  const remove =
    args.remove_suppliers === undefined ? undefined : ids(args.remove_suppliers, 'remove_suppliers')
  if (add !== undefined || remove !== undefined) {
    change.suppliers = { add: add ?? [], remove: remove ?? [] }
    change.reasons.suppliers = why('suppliers')
  }
  if (args.categories !== undefined) {
    const read = setupCategoriesJson.safeParse(args.categories)
    if (!read.success) {
      throw new RangeError(
        `categories has to list some of ${SETUP_CATEGORIES.join(', ')}, each once and in that order`,
      )
    }
    change.categories = read.data as SetupCategory[]
    change.reasons.categories = why('categories')
  }
  if (args.per_commitment !== undefined) {
    change.capPerCommitment = amount(args.per_commitment, 'per_commitment')
    change.reasons.capPerCommitment = why('per_commitment')
  }
  if (args.at_once !== undefined) {
    change.capOpenReserves = amount(args.at_once, 'at_once')
    change.reasons.capOpenReserves = why('at_once')
  }
  if (args.drop_period === true && args.in_period !== undefined) {
    throw new RangeError('Give in_period or drop_period, never both')
  }
  if (args.drop_period === true) {
    change.pricePeriodLimit = null
    change.reasons.pricePeriodLimit = why('in_period')
  } else if (args.in_period !== undefined) {
    const days = args.period_days
    if (typeof days !== 'number' || !Number.isInteger(days) || days <= 0) {
      throw new RangeError('period_days has to be a whole number of days')
    }
    change.pricePeriodLimit = {
      amount: amount(args.in_period, 'in_period'),
      period: BigInt(days * DAY),
    }
    change.reasons.pricePeriodLimit = why('in_period')
  }
  if (args.ends !== undefined) {
    change.expiry = endOf(args.ends)
    change.reasons.expiry = why('ends')
  }
  const known = new Set([
    'suppliers',
    'categories',
    'per_commitment',
    'at_once',
    'in_period',
    'ends',
  ])
  for (const key of Object.keys(reasons)) {
    if (!known.has(key)) throw new RangeError(`reasons.${key} isn't a change this takes`)
  }
  const given = Object.keys(change.reasons).length
  if (given === 0) throw new RangeError('Ask for at least one change, each with its reason')
  if (Object.keys(reasons).length !== given) {
    throw new RangeError('Give a reason only for a change you ask for')
  }
  return change
}

/**
 * The arguments `request_change` takes with kind `change` for a change that names its suppliers,
 * so `readChangeInput` reads them back as the same change, where its limit over a period counts
 * whole days and its end is the last second of a UTC day, as those arguments write them. A want gives its request this way, and
 * an agent that passes them asks for every change in one request. A tool's answer writes each
 * amount as a number, which is what `request_change` takes, and the command line's `--json` as a
 * decimal string, which `ask-to-change --change` reads too.
 */
export function changeInputArgs(
  c: NamedMandateChange,
  dollarsOf: AmountWriter = dollarsNumber,
): Record<string, unknown> {
  const reasons: Record<string, string> = {}
  const args: Record<string, unknown> = { kind: 'change' }
  if (c.suppliers) {
    if (c.suppliers.add.length > 0) args.add_suppliers = [...c.suppliers.add]
    if (c.suppliers.remove.length > 0) args.remove_suppliers = [...c.suppliers.remove]
    if (c.reasons.suppliers !== undefined) reasons.suppliers = c.reasons.suppliers
  }
  if (c.categories) {
    args.categories = [...c.categories]
    if (c.reasons.categories !== undefined) reasons.categories = c.reasons.categories
  }
  if (c.capPerCommitment !== undefined) {
    args.per_commitment = dollarsOf(c.capPerCommitment)
    if (c.reasons.capPerCommitment !== undefined)
      reasons.per_commitment = c.reasons.capPerCommitment
  }
  if (c.capOpenReserves !== undefined) {
    args.at_once = dollarsOf(c.capOpenReserves)
    if (c.reasons.capOpenReserves !== undefined) reasons.at_once = c.reasons.capOpenReserves
  }
  if (c.pricePeriodLimit === null) args.drop_period = true
  else if (c.pricePeriodLimit !== undefined) {
    args.in_period = dollarsOf(c.pricePeriodLimit.amount)
    args.period_days = Number(c.pricePeriodLimit.period) / DAY
  }
  if (c.pricePeriodLimit !== undefined && c.reasons.pricePeriodLimit !== undefined) {
    reasons.in_period = c.reasons.pricePeriodLimit
  }
  if (c.expiry !== undefined) {
    args.ends = new Date(Number(c.expiry) * 1000).toISOString().slice(0, 10)
    if (c.reasons.expiry !== undefined) reasons.ends = c.reasons.expiry
  }
  args.reasons = reasons
  return args
}
