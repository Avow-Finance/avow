import { type AvowDomain, type Mandate, mandateHash } from '@avow-finance/spec'
import type { AgentKeyTerms } from './agent-key.js'

/** Raised when a mandate can't be the one a sign-only key acts under. Nothing was signed. */
export class SignOnlyKeyRefused extends Error {
  constructor() {
    super(
      'A key that only signs can order and bargain and never reserve, so its mandate has to hand every booking to a person. Set the approval rule to always.',
    )
    this.name = 'SignOnlyKeyRefused'
  }
}

/**
 * The terms of a key that signs for an agent and spends nothing, for an agent whose person's
 * passkey funds every booking, such as one a hosted connector holds for a person whose AI app can
 * keep no key. The key orders, bargains and signs its side of an agreement. The keychain lets it
 * make no call and spend nothing, so it can't fund a reserve, pay a fee from the account or change
 * a key, whoever holds it.
 *
 * Its limits are an empty list that `authorizeKeyCall` enforces. Leaving them out would mean no
 * limit, and any amount at all could be burned as fees, so the mandate's payment limits never reach
 * this key as they do an agent's under `agentKeyTerms`. In the mandate they stay as the most a
 * person can approve. The mandate has to hand every booking to a person, so Avow approves no
 * reserve on the key's word alone.
 */
export function signOnlyKeyTerms(mandate: Mandate, d: AvowDomain): AgentKeyTerms {
  if (mandate.approvalRule.kind !== 'always') throw new SignOnlyKeyRefused()
  if (mandate.expiry > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Expiry out of range')
  return {
    expiry: Number(mandate.expiry),
    limits: [],
    scopes: [],
    witness: mandateHash(mandate, d),
  }
}
