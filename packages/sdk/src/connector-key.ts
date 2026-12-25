import { type AvowDomain, type Mandate, mandateHash } from '@avow-finance/spec'
import type { AgentKeyTerms } from './agent-key.js'

/** Raised when a mandate can't be the one a connector's key acts under. Nothing was signed. */
export class ConnectorKeyRefused extends Error {
  constructor() {
    super(
      "A connector's key can order and bargain and never reserve, so its mandate has to hand every booking to a person. Set the approval rule to always.",
    )
    this.name = 'ConnectorKeyRefused'
  }
}

/**
 * The terms of a key a hosted connector signs with, which orders and bargains for a person whose
 * AI app holds no key. The keychain lets it make no call and spend nothing, so it can't fund a
 * reserve, pay a fee from the account or change a key, whoever holds it. A person's passkey funds
 * what it agrees.
 *
 * Its limits are an empty list that `authorizeKeyCall` enforces. Leaving them out would mean no
 * limit, and any amount at all could be burned as fees, so the mandate's payment limits never reach
 * this key as they do an agent's under `agentKeyTerms`. Its mandate has to hand every booking to a
 * person, so Avow approves no reserve on the key's word alone.
 */
export function connectorKeyTerms(mandate: Mandate, d: AvowDomain): AgentKeyTerms {
  if (mandate.approvalRule.kind !== 'always') throw new ConnectorKeyRefused()
  if (mandate.expiry > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Expiry out of range')
  return { expiry: Number(mandate.expiry), limits: [], scopes: [], witness: mandateHash(mandate, d) }
}
