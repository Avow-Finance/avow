import { formatUsd } from './sandbox.js'
import type { ApprovalRule } from './types.js'

/**
 * A buyer's mandate's approval rule in words, as the console, the SDK, the MCP tools and the docs
 * all say it: "Never", "Reserve above $X" or "Every booking". The amount is the reserve a booking
 * takes, never its price, so nothing here calls it a price or a spending limit. The rule hands a
 * booking to the administrator only once every limit has passed, so it widens nothing.
 */
export function buyerApprovalWords(rule: ApprovalRule): string {
  if (rule.kind === 'never') return 'Never'
  if (rule.kind === 'always') return 'Every booking'
  return `Reserve above ${formatUsd(rule.amount)}`
}
