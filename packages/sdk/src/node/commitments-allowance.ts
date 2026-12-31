import { formatUsd, type Mandate } from '@avow-finance/spec'
import type { Counted, SandboxAgent } from '../sandbox/agent.js'

/** What the agent can still reserve, or why nothing says so. */
export type Allowance =
  /** The business revoked the agent's key, for good. */
  | { at: 'stopped' }
  /** It was connected to sell and to buy nothing. */
  | { at: 'only_sells' }
  | { at: 'ended'; until: bigint }
  /** The mandate, the lock, the keychain or Avow's count couldn't be read. */
  | { at: 'unread' }
  | {
      at: 'open'
      until: bigint
      /** The most the mandate lets it hold at once, and what's free of that, in dollars. */
      atOnce: number
      left: number
      /** What its key can still move, in dollars, today and under a one-time limit, or null for none. */
      dailyLeft: number | null
      oneTimeLeft: number | null
      /** The mandate's limit on prices over a period, with what counts against it and whose count it is. */
      period: {
        limit: number
        periodSeconds: bigint
        committed: number | null
        from: Counted['by']
      } | null
      /** When the mandate in force has a person approve a booking first. */
      asks: AsksPerson
    }

/** The two terms of a mandate that say when its agent asks a person before a booking. */
type AsksPerson = Pick<Mandate, 'approvalRule' | 'approvalAbovePrice'>

type OpenAllowance = Extract<Allowance, { at: 'open' }>

/** Reads what the agent can still reserve. A read that fails answers `unread`, never a figure. */
export async function readAllowance(
  agent: SandboxAgent,
  /** Why it can reserve nothing, where the caller knows already, so nothing is read for it. */
  known: 'stopped' | 'only_sells' | null,
  now: bigint,
): Promise<Allowance> {
  if (known) return { at: known }
  try {
    if ((await agent.limitsProblem()) !== null) return { at: 'unread' }
    const { until } = await agent.limits()
    if (now >= until) return { at: 'ended', until }
    const [left, counted] = await Promise.all([agent.left(), agent.counted()])
    if (counted.by === 'unread') return { at: 'unread' }
    const { by, committedInPeriod, dailyLeft, oneTimeLeft } = counted
    const period = agent.pricePeriodLimit
    return {
      at: 'open',
      until,
      atOnce: agent.authority,
      left,
      dailyLeft,
      oneTimeLeft,
      period: period && { ...period, committed: committedInPeriod, from: by },
      asks: agent.mandate.message,
    }
  } catch {
    return { at: 'unread' }
  }
}

/** What's left of the limit on prices over a period, or null with no limit or no count of it. */
export const pricesLeft = (
  period: Pick<NonNullable<OpenAllowance['period']>, 'limit' | 'committed'> | null,
): number | null =>
  period === null || period.committed === null ? null : Math.max(0, period.limit - period.committed)

/**
 * The most the agent can reserve now, in dollars, under whichever limit leaves the least. A limit
 * on prices holds no reserve to its figure, but every booking has a price, so one that's used up
 * leaves nothing to reserve.
 */
export const reservable = (
  a: Pick<OpenAllowance, 'left' | 'dailyLeft' | 'oneTimeLeft'> & {
    period: Parameters<typeof pricesLeft>[0]
  },
): number =>
  pricesLeft(a.period) === 0 ? 0 : Math.min(a.left, a.dailyLeft ?? a.left, a.oneTimeLeft ?? a.left)

/** When the agent asks its person before a booking, said to that person, or null for never. */
export function asksWords({ approvalRule: rule, approvalAbovePrice: price }: AsksPerson) {
  if (rule.kind === 'always') return 'It asks you before every booking.'
  const reserve = rule.kind === 'above' ? rule.amount : null
  if (price === undefined) {
    return reserve === null
      ? null
      : `It asks you before a booking that holds more than ${formatUsd(reserve)}.`
  }
  // A price asked above brings a rule on the reserve, said only where it asks sooner.
  return reserve === null || reserve >= price
    ? `It asks you above ${formatUsd(price)}.`
    : `It asks you above ${formatUsd(price)}, or when a booking holds more than ${formatUsd(reserve)}.`
}

/** The same for a tool's structured answer, with the amounts in dollars. */
function asksFacts({ approvalRule: rule, approvalAbovePrice: price }: AsksPerson) {
  const dollars = (micros: bigint) => Number(micros) / 1_000_000
  return {
    asksFirst: rule.kind !== 'never' || price !== undefined,
    asksAbove: {
      price: price === undefined ? null : dollars(price),
      reserve: rule.kind === 'above' ? dollars(rule.amount) : null,
    },
  }
}

/** The allowance as the structured answer gives it. */
export function allowanceFacts(a: Allowance) {
  switch (a.at) {
    case 'stopped':
    case 'only_sells':
    case 'unread':
      return { at: a.at }
    case 'ended':
      return { at: a.at, until: Number(a.until) }
    case 'open':
      return {
        at: a.at,
        until: Number(a.until),
        canReserveNow: reservable(a),
        heldAtOnce: { limit: a.atOnce, left: a.left },
        keyLeftToday: a.dailyLeft,
        keyLeftOnce: a.oneTimeLeft,
        pricePerPeriod: a.period && {
          limit: a.period.limit,
          periodSeconds: Number(a.period.periodSeconds),
          committed: a.period.committed,
          left: pricesLeft(a.period),
          from: a.period.from,
        },
        ...asksFacts(a.asks),
      }
  }
}
