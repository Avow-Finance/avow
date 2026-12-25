import { BUSINESS_BUDGET_LABEL } from '@avow-finance/spec'
import type { Counted, SandboxAgent } from '../sandbox/agent.js'
import type { BusinessBudgetNow } from '../sandbox/business-budget.js'
import { budgetLink } from '../sandbox/connect.js'

/** What the agent can still reserve, or why nothing says so. */
export type Allowance =
  /** The business revoked the agent's key, for good. */
  | { at: 'stopped' }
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
      /** What all the business's agents have left of its weekly budget together, or null for none. */
      business: BusinessBudgetNow | null
      /** Whether a person approves some or all of its bookings first. */
      asksFirst: boolean
    }

type OpenAllowance = Extract<Allowance, { at: 'open' }>

/** Reads what the agent can still reserve. A read that fails answers `unread`, never a figure. */
export async function readAllowance(
  agent: SandboxAgent,
  stopped: boolean,
  now: bigint,
): Promise<Allowance> {
  if (stopped) return { at: 'stopped' }
  try {
    if ((await agent.limitsProblem()) !== null) return { at: 'unread' }
    const { until } = await agent.limits()
    if (now >= until) return { at: 'ended', until }
    const [left, counted, business] = await Promise.all([
      agent.left(),
      agent.counted(),
      agent.businessBudget(),
    ])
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
      business,
      asksFirst: agent.mandate.message.approvalRule.kind !== 'never',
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
 * on prices, its own or the business's weekly budget, holds no reserve to its figure, but every
 * booking has a price, so one that's used up leaves nothing to reserve.
 */
export const reservable = (
  a: Pick<OpenAllowance, 'left' | 'dailyLeft' | 'oneTimeLeft' | 'business'> & {
    period: Parameters<typeof pricesLeft>[0]
  },
): number =>
  pricesLeft(a.period) === 0 || a.business?.left === 0
    ? 0
    : Math.min(a.left, a.dailyLeft ?? a.left, a.oneTimeLeft ?? a.left)

/** The business's weekly budget as a structured answer gives it, with who enforces it. */
export const businessBudgetFacts = (b: BusinessBudgetNow | null) =>
  b && {
    limit: b.limit,
    left: b.left,
    roomFrom: b.roomFrom === null ? null : Number(b.roomFrom),
    enforcedBy: BUSINESS_BUDGET_LABEL,
    page: budgetLink(),
  }

/** The allowance as the structured answer gives it. */
export function allowanceFacts(a: Allowance) {
  switch (a.at) {
    case 'stopped':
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
        businessBudget: businessBudgetFacts(a.business),
        asksFirst: a.asksFirst,
      }
  }
}
