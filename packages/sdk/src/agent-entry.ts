/**
 * The agent's side of the SDK, `@avow-finance/sdk/agent`, which is all an agent's code needs. It
 * acts with the agent's own key under the mandate its business signed. Nothing here opens the
 * business's key, signs a mandate, enrolls a key or changes the authority, and the runner starts
 * the agent's process with only the agent's key.
 */
import { sandboxAgent } from './sandbox/agent.js'

export { newPurchaseId } from '@avow-finance/spec'
export {
  type BidPreflight,
  type CountedNow,
  Refusal,
  type SandboxAgent,
  type SandboxAgentOptions,
  type SandboxBooking,
  type SandboxCheck,
  type SandboxCommitment,
  type SandboxCommitmentRecord,
  type SandboxSession,
  type ServicePreflight,
} from './sandbox/agent.js'
export type { BusinessBookingRecord, BusinessBookingsRead } from './sandbox/business-bookings.js'
export type { SandboxCommitmentEvents } from './sandbox/commitment-events.js'
export type { LateCancellationSeen } from './sandbox/late-cancellations.js'
export type { OfferSearchInput, OfferSearchOutcome } from './sandbox/offer-search.js'
export type { SandboxStore, SandboxSupplier } from './sandbox/store.js'
export type { SandboxResource } from './sandbox/terms.js'

/** The sandbox as an agent sees it. */
export const sandbox = { agent: sandboxAgent } as const
export {
  AlreadyBought,
  type BuyingIntent,
  type EarlierPurchase,
  PurchaseUnsettled,
} from './sandbox/intents.js'
