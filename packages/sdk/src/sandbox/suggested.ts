import {
  formatPeriod,
  formatUsd,
  isSuggestedReason,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SetupChoices,
  type SuggestionContext,
} from '@avow-finance/spec'
import { loadSandboxDeployment } from './deployment.js'
import { readSetupCeilings, SetupChoicesUnread, sandboxSetupChoices } from './setup-request.js'
import { sandboxTestSellers, testSellerIds } from './test-sellers.js'

/** What a setup starts from where its person gave no figure, with the choices it was read from. */
export interface SetupSuggestion {
  context: SuggestionContext
  /** The deployment's setup choices, so the setup that follows reads them once. */
  choices: SetupChoices
}

/**
 * What this deployment suggests a setup starts with at `now`, or null where it suggests nothing or
 * lists no test seller to start with, so the agent asks its person for each limit there. The sellers
 * are Avow's own test sellers alone. A deployment whose choices can't be read throws
 * `SetupChoicesUnread`, since nothing says the person has to give a figure.
 */
export async function readSuggestion(o: {
  screenUrl: string
  send: typeof fetch
  now: bigint
}): Promise<SetupSuggestion | null> {
  const from = { screenUrl: o.screenUrl, fetch: o.send }
  const choices = await sandboxSetupChoices(from)
  if (choices === null) throw new SetupChoicesUnread()
  if (!choices.suggested) return null
  const [sellers, deployment] = await Promise.all([
    sandboxTestSellers(from).then(testSellerIds),
    loadSandboxDeployment(o.screenUrl, o.send),
  ])
  if (sellers.length === 0) return null
  const ceilings = await readSetupCeilings(deployment, o.send)
  return {
    choices,
    context: { suggested: choices.suggested, sellers, now: o.now, ceilings },
  }
}

/**
 * What a proposal took from Avow's suggestion, in a sentence for the agent to pass on, or null when
 * its person gave every limit. It names only the figures a person would, and none they gave.
 */
export function suggestionSentence(p: {
  buyer: SetupBuyer | null
  reasons: { buyer: SetupBuyerReasons | null }
}): string | null {
  const { buyer } = p
  const why = p.reasons.buyer
  if (!buyer || !why || !Object.values(why).some(isSuggestedReason)) return null
  const period = buyer.pricePeriodLimit
  const from = [
    isSuggestedReason(why.approvalAbovePrice) && buyer.approvalAbovePrice !== undefined
      ? `ask before a booking above ${formatUsd(buyer.approvalAbovePrice)}`
      : null,
    isSuggestedReason(why.pricePeriodLimit) && period
      ? `spend at most ${formatUsd(period.amount)} in any ${formatPeriod(period.period)}`
      : null,
    isSuggestedReason(why.expiry)
      ? `stop on ${new Date(Number(buyer.expiry) * 1000).toISOString().slice(0, 10)}`
      : null,
    isSuggestedReason(why.suppliers) ? "buy from Avow's test sellers" : null,
  ].filter((w) => w !== null)
  const last = from.pop()
  const listed = from.length === 0 ? last : `${from.join(', ')} and ${last}`
  const figures = last === undefined ? '' : ` Under it this agent would ${listed}.`
  return `Your person didn't give every limit, so the setup starts from Avow's suggestion for the rest.${figures} The page says they're Avow's, and your person can change each one before approving.`
}
