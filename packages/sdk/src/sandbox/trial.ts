import {
  formatUsd,
  type SandboxDeployment,
  type SellerMandateTerms,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SetupTerms,
  TRIAL_CAP_OPEN_RESERVES,
  TRIAL_CAP_PER_COMMITMENT,
  TRIAL_DAYS,
  trialProposal,
} from '@avow-finance/spec'
import { demoSupplierId } from './loop.js'
import { sandboxTestSellers } from './test-sellers.js'

/**
 * Authority an agent proposes for itself when it asks a business that exists, with a reason for
 * each limit. It has a setup's shape, and the SDK fills in the seller's signing key it makes, so a
 * seller's terms leave it out.
 */
export interface ConnectProposal {
  buyer: SetupBuyer | null
  seller: Omit<SellerMandateTerms, 'signingKey'> | null
  reasons: SetupTerms['reasons']
}

/**
 * Avow's test businesses that the trial names, as the deployment lists them: its test sellers and
 * its demo GPU supplier. Each is a labelled test business that nothing has verified.
 */
export async function trialSuppliers(o: {
  deployment: Pick<SandboxDeployment, 'supplierUrl'>
  screenUrl: string
  send: typeof fetch
}): Promise<string[]> {
  const [sellers, demo] = await Promise.all([
    sandboxTestSellers({ screenUrl: o.screenUrl, fetch: o.send }),
    demoSupplierId(o.deployment, o.send),
  ])
  return [...(sellers.listed ? sellers.sellers.map((s) => s.businessId) : []), demo]
}

/**
 * Avow's trial proposal for a buyer at `now`, naming the deployment's test businesses as
 * `trialSuppliers` reads them. A setup carries it as it is, and a connect request with
 * `trialConnectProposal`.
 */
export async function readTrialProposal(o: {
  deployment: Pick<SandboxDeployment, 'supplierUrl'>
  screenUrl: string
  send: typeof fetch
  now: bigint
}): Promise<{ buyer: SetupBuyer; reasons: SetupBuyerReasons }> {
  return trialProposal(await trialSuppliers(o), o.now)
}

/**
 * Avow's trial proposal as a connect request carries it, with no seller's mandate. The SDK writes
 * its reasons, which a card shows as Avow's trial proposal and never as the agent's words. A
 * selling agent's seller terms are always its person's, so the trial proposes none, and the
 * administrator sets them on the console card.
 */
export function trialConnectProposal(trial: {
  buyer: SetupBuyer
  reasons: SetupBuyerReasons
}): ConnectProposal {
  return { buyer: trial.buyer, seller: null, reasons: { buyer: trial.reasons, seller: null } }
}

/** What the trial proposes, in the words a terminal and a tool answer use. */
export const TRIAL_SENTENCE = `test services and GPU time from Avow's test businesses, up to ${formatUsd(TRIAL_CAP_PER_COMMITMENT)} a commitment and ${formatUsd(TRIAL_CAP_OPEN_RESERVES)} at once, for ${TRIAL_DAYS} days`
