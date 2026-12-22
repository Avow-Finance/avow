import { SETUP_CATEGORIES, type SetupCategory, setupCategoriesJson } from '@avow-finance/spec'
import type { JsonFacts, JsonValue } from '../json-facts.js'
import type { MandateChangeInput, NamedMandateChange } from '../sandbox/requests.js'
import { endOf, micros } from './setup-input.js'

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
    description: `For change: every category your mandate should commit to, each once in the order ${SETUP_CATEGORIES.join(', ')}. compute books a GPU through Avow's GPU adapter alone, compute-job runs jobs, and service orders services, which is what every test seller sells`,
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

/** Each kind of change `request_change` takes, with the fields only that kind reads. */
const KIND_FIELDS = {
  raise_limit: ['limit', 'to'],
  name_supplier: ['supplier'],
  open_mode: ['cap'],
  change: [
    'add_suppliers',
    'remove_suppliers',
    'categories',
    'per_commitment',
    'at_once',
    'in_period',
    'period_days',
    'drop_period',
    'ends',
    'reasons',
  ],
} as const
export type ChangeKind = keyof typeof KIND_FIELDS
const KINDS = Object.keys(KIND_FIELDS) as ChangeKind[]

/** What each kind takes, in the words a refusal uses to say exactly what to send. */
export const KINDS_SENTENCE =
  'Send kind change with any of add_suppliers, remove_suppliers, categories, per_commitment, at_once, in_period with period_days, drop_period and ends, and reasons with one line for each; kind raise_limit with limit and to; kind name_supplier with supplier; or kind open_mode with cap.'

/** The fields a model may send as JSON text in place of the list or object itself. */
const JSON_FIELDS = ['add_suppliers', 'remove_suppliers', 'categories', 'reasons'] as const

/** The fields a model may send as a number spelled in text, such as "400". */
const NUMBER_FIELDS = [
  'to',
  'cap',
  'per_commitment',
  'at_once',
  'in_period',
  'period_days',
] as const

/**
 * `request_change`'s arguments read as the tool's schema writes them. Some models send a list or an
 * object as JSON text, or a number as text, and each reads as the value it spells. A missing `kind`
 * is read from the fields given when only one kind takes them all, other than `open_mode`, which is
 * always named, and refused with exactly what to send when it can't be. Nothing here picks a
 * value, so every value read is one the call gave.
 */
export function readChangeArgs(given: Record<string, unknown>): Record<string, unknown> & {
  kind: ChangeKind
} {
  const args: Record<string, unknown> = { ...given }
  for (const key of JSON_FIELDS) {
    const v = args[key]
    if (typeof v !== 'string' || !/^\s*[[{]/.test(v)) continue
    try {
      args[key] = JSON.parse(v)
    } catch {
      throw new RangeError(
        `${key} reads as neither a list nor an object. Send it as ${key === 'reasons' ? 'an object, such as {"suppliers": "why"}' : 'a list, such as ["service"]'}.`,
      )
    }
  }
  for (const key of NUMBER_FIELDS) {
    const v = args[key]
    if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v)) args[key] = Number(v)
  }
  const kind = args.kind ?? undefined
  if (kind !== undefined) {
    if (typeof kind !== 'string' || !(KINDS as string[]).includes(kind)) {
      throw new RangeError(
        `kind is raise_limit, name_supplier, open_mode or change. ${KINDS_SENTENCE}`,
      )
    }
    return { ...args, kind: kind as ChangeKind }
  }
  const fits = KINDS.filter((k) =>
    (KIND_FIELDS[k] as readonly string[]).some((f) => args[f] !== undefined),
  )
  // Opening the lock to every listed supplier is the broadest change an agent can ask for, so it's
  // never read from a cap alone.
  if (fits.includes('open_mode')) {
    throw new RangeError(
      'kind is missing, and a cap alone is never read as open_mode, which opens the lock to every supplier the registry lists. Send kind open_mode with cap when that is what your person wants.',
    )
  }
  const only = fits.length === 1 ? fits[0] : undefined
  if (only === undefined) {
    throw new RangeError(
      fits.length === 0
        ? `kind is missing, and no field says which change this is. ${KINDS_SENTENCE}`
        : `kind is missing, and the fields given belong to ${fits.join(' and ')}, so send one kind at a time. ${KINDS_SENTENCE}`,
    )
  }
  return { ...args, kind: only }
}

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
export function readChangeInput(args: Record<string, unknown>): MandateChangeInput {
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
    change.capPerCommitment = micros(args.per_commitment, 'per_commitment')
    change.reasons.capPerCommitment = why('per_commitment')
  }
  if (args.at_once !== undefined) {
    change.capOpenReserves = micros(args.at_once, 'at_once')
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
      amount: micros(args.in_period, 'in_period'),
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

const dollarsOf = (amount: bigint) => Number(amount) / 1_000_000

/**
 * The arguments `request_change` takes with kind `change` for a change that names its suppliers,
 * so `readChangeInput` reads them back as the same change, where its limit over a period counts
 * whole days and its end is the last second of a UTC day, as those arguments write them. A want gives its request this way, and
 * an agent that passes them asks for every change in one request.
 */
export function changeInputArgs(c: NamedMandateChange): JsonFacts {
  const reasons: Record<string, string> = {}
  const args: Record<string, JsonValue> = { kind: 'change' }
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
