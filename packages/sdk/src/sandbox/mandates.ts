import {
  type AvowDomain,
  digestOf,
  isSignedMandate,
  type MandateChain,
  type MandateProof,
  mandateChainProblem,
  mandateTypedData,
  parseAgentMandates,
  SANDBOX_PATHS,
  type SignatureCheck,
} from '@avow-finance/spec'
import { readAgentKey } from '@avow-finance/verifier'
import type { Address, Hex } from 'viem'
import type { AgentKey } from '../agent.js'
import { AvowApiError, agentRequestKey, avowRequests } from '../http.js'
import type { SandboxClient } from './fees.js'
import { AgentKeyRevoked, agentKeyStanding } from './key-standing.js'

/** What reading an agent's mandates from Avow takes. */
export interface HeldMandatesInput {
  apiUrl: string
  client: SandboxClient
  agentKey: AgentKey
  account: Address
  keyAuthorizedIn: Hex
  domain: AvowDomain
  send: typeof fetch
  /** Whether the account's root key signed a digest, as the chain checks it. */
  isAccountSignature: SignatureCheck
}

/**
 * Reads every mandate the agent has held from Avow, and checks they link into one chain that
 * starts at the mandate its key carries on the chain. The administrator can replace the agent's
 * mandate in the console without touching its key, so the agent reads this to act under the
 * current one and to count what its earlier mandates still hold. The current mandate has to carry
 * the business account's signature, as the chain shows it, and since it names the hash of the one
 * before it, which names the next, that one signature pins the whole chain. It answers null when
 * Avow has no such route yet, so an agent talking to an older API keeps the mandate it was
 * enrolled with. Anything else that fails throws, and a chain that doesn't link to the key, or
 * whose current mandate the account didn't sign, never comes back. Each try waits at most three
 * seconds, since the agent reads this when it starts.
 */
export async function heldMandates(m: HeldMandatesInput): Promise<MandateChain | null> {
  const ask = avowRequests({
    baseUrl: m.apiUrl,
    key: agentRequestKey(m.agentKey),
    retryFor: 5n,
    attemptTimeout: 3_000,
    fetch: m.send,
  })
  const expected = { chainId: m.domain.chainId, lock: m.domain.verifyingContract }
  // Read beside Avow's answer, since neither needs the other. Its failure is told only once Avow's
  // answer is in, as when it was read after it.
  const onAccount = readAgentKey(
    m.client,
    m.account,
    m.agentKey.accessKeyAddress,
    m.keyAuthorizedIn,
  )
  onAccount.catch(() => {})
  const served = await ask({
    domain: m.domain,
    path: SANDBOX_PATHS.agentMandates,
    body: {},
    read: (json) => parseAgentMandates(json, expected),
  }).catch((error: unknown) => {
    if (error instanceof AvowApiError && error.definite && error.status === 404) return null
    throw error
  })
  if (served === null) return null
  const key = await onAccount
  if (!key?.active || key.witness === null) {
    // The chain shows a revoked key before Avow records it, and a revoked key never comes back.
    const standing = await agentKeyStanding(m.client, m.account, m.agentKey.accessKeyAddress)
    if (standing === 'revoked') throw new AgentKeyRevoked()
    throw new Error(
      "The agent's key isn't active on the account, so it can't act under any mandate",
    )
  }
  const chain = mandateChainProblem(served, {
    domain: m.domain,
    agentKey: m.agentKey.accessKeyAddress,
    witness: key.witness,
  })
  if (!chain.ok) {
    throw new Error(`Avow served mandates that don't link to this agent's key: ${chain.reason}`)
  }
  const { proof } = chain.value.current
  // A first mandate shown by the key's own transaction is the key's witness, already checked.
  if (isSignedMandate(proof)) {
    const signed = await m.isAccountSignature({
      signer: m.account,
      digest: digestOf(mandateTypedData(proof.message, m.domain)),
      signature: proof.signature,
    })
    if (!signed) throw new Error("Avow served a mandate the business account didn't sign")
  }
  return chain.value
}

/**
 * The mandates an agent acts under now: the chain Avow serves, as `heldMandates` checks it, or the
 * mandate the agent enrolled with where Avow has no such route. A mailbox order's funding and the
 * slices the agent hands out read this, so both act under the mandate last signed for the agent.
 * A read that fails throws, so nothing is committed while the agent can't tell which mandate holds.
 */
export async function actingMandates(
  m: HeldMandatesInput & { enrolled: { mandate: MandateProof; mandateHash: Hex } },
): Promise<MandateChain> {
  const held = await heldMandates(m)
  if (held) return held
  const own = mandateChainProblem(
    { current: m.enrolled.mandate, earlier: [] },
    { domain: m.domain, agentKey: m.agentKey.accessKeyAddress, witness: m.enrolled.mandateHash },
  )
  if (!own.ok) throw new Error(`The agent's own mandate doesn't check (${own.reason})`)
  return own.value
}
