import type { ReasonCode } from './reasons.js'

/**
 * What a seller hears when the buyer's business stopped the agent that funded a reserve. A
 * business stops its agent by revoking its key with the administrator's passkey, which ends the
 * agent's authority for good and undoes nothing it already did. So a seller's verifier and Avow
 * refuse to accept a reserve that agent funded and the supplier hasn't accepted yet, and every
 * commitment the seller already accepted stands on its terms.
 */

/**
 * The reasons that mean the agent behind a reserve no longer holds authority: Avow recorded its
 * key or its mandate revoked, or the chain shows its key revoked or ending before the release date.
 */
export const BUYER_AGENT_STOPPED = [
  'agent.revoked',
  'mandate.revoked',
  'chain.agent_key_inactive',
] as const satisfies readonly ReasonCode[]

export const isBuyerAgentStopped = (code: ReasonCode): boolean =>
  (BUYER_AGENT_STOPPED as readonly ReasonCode[]).includes(code)

/**
 * The seller's sentence for a reserve it won't accept because the buyer's agent was stopped, or
 * null for any other refusal. It says what the refusal leaves standing, since an owner who stops
 * their agent stops what comes next and nothing already agreed.
 */
export function buyerStoppedSentence(code: ReasonCode): string | null {
  if (!isBuyerAgentStopped(code)) return null
  const why =
    code === 'chain.agent_key_inactive'
      ? "The buyer's agent key is revoked on chain, or ends before this commitment's release date"
      : "The buyer's business revoked the agent that funded this reserve"
  return `${why}, so this reserve isn't accepted and nothing binds you to it. The reserve goes back to the buyer unaccepted, by its acceptance deadline at the latest. Every commitment you already accepted from that agent still stands on its terms, so deliver it and charge as those terms allow.`
}
