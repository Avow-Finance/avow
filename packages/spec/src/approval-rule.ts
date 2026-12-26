import { formatUsd } from './sandbox.js'
import type { ApprovalRule } from './types.js'

/**
 * A buyer's mandate's approval rule in words, as the console, the SDK, the MCP tools and the docs
 * all say it: "Never", "Reserve above $X" or "Every booking". The amount is the reserve a booking
 * takes, never its price, so nothing here calls it a price or a spending limit. A mandate that also
 * asks above a price names both, since either asks: "Price or reserve above $X" where they're the
 * same amount.
 * The rule hands a booking to the administrator only once every limit has passed, so it widens
 * nothing.
 */
export function buyerApprovalWords(rule: ApprovalRule, abovePrice?: bigint): string {
  if (rule.kind === 'always') return 'Every booking'
  const price = abovePrice === undefined ? null : `rice above ${formatUsd(abovePrice)}`
  if (rule.kind === 'never') return price === null ? 'Never' : `P${price}`
  if (rule.amount === abovePrice) return `Price or reserve above ${formatUsd(rule.amount)}`
  const reserve = `Reserve above ${formatUsd(rule.amount)}`
  return price === null ? reserve : `${reserve} or p${price}`
}
