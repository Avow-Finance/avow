import {
  type AvowDomain,
  type Mandate,
  mandateHash,
  signOnlyMandateProblem,
} from '@avow-finance/spec'
import type { AgentKeyTerms } from './agent-key.js'

/** Raised when a mandate can't be the one a sign-only key acts under. Nothing was signed. */
export class SignOnlyKeyRefused extends Error {
  constructor(problem: string) {
    super(`A key that only signs can't act under this mandate. ${problem}.`)
    this.name = 'SignOnlyKeyRefused'
  }
}

/**
 * The terms of a key that signs for an agent and spends nothing. The key orders, bargains and signs
 * its side of an agreement. The keychain lets it make no call and spend nothing, so it can't fund a
 * reserve, pay a fee from the account or change a key, whoever holds it. `signOnlyMandateProblem` in
 * the spec says which mandate such a key acts under.
 *
 * Its limits are an empty list that `authorizeKeyCall` enforces. Leaving them out would mean no
 * limit, and any amount at all could be burned as fees, so the mandate's payment limits never reach
 * this key as they do an agent's under `agentKeyTerms`. In the mandate they stay as the most a
 * person can approve. The mandate has to hand every booking to a person, so Avow approves no
 * reserve on the key's word alone.
 */
export function signOnlyKeyTerms(mandate: Mandate, d: AvowDomain): AgentKeyTerms {
  const problem = signOnlyMandateProblem(mandate)
  if (problem) throw new SignOnlyKeyRefused(problem)
  if (mandate.expiry > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Expiry out of range')
  return {
    expiry: Number(mandate.expiry),
    limits: [],
    scopes: [],
    witness: mandateHash(mandate, d),
  }
}
