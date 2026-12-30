import { type Mandate, refusalNextStep } from '@avow-finance/spec'
import { type Address, isAddressEqual } from 'viem'
import { Abis, Addresses } from 'viem/tempo'
import { AvowApiError } from '../http.js'
import { moderatoClient } from '../moderato.js'
import { loadSandboxDeployment, processFetch } from './deployment.js'
import type { SandboxClient } from './fees.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import type { AgentItem } from './store.js'

/**
 * Where the chain says an agent's key stands. `revoked` is for good, since Tempo's keychain never
 * authorizes a revoked key again. `unread` means the read failed, which says nothing either way.
 */
export type KeyStanding = 'live' | 'revoked' | 'unread'

/**
 * What an agent and its person hear first when the folder's key was revoked, said the same way by
 * `connect`, `status` and `want` in the MCP server, the SDK's `connectToBusiness` and the command,
 * each followed by the next step the reason guide gives for `agent.revoked`.
 */
export const REVOKED_KEY_LEAD =
  "This folder's agent key was revoked by its business, which stopped it for good."

/**
 * What a stopped agent hears first when it tries to check, book or ask for anything, whichever call
 * it made. It says who stopped it and what booking again takes. An order it reads may hold money, so it
 * says what stands and never that nothing was booked.
 */
export const STOPPED_AGENT =
  "Your person stopped this agent, so it can't book anything new, and booking again takes a new agent connected to the business. What it already reserved or booked keeps its terms."

/** The lead and the guide's next step, as one refusal reads them. */
export const revokedKeyText = (): string =>
  `${REVOKED_KEY_LEAD}\n\n${refusalNextStep('agent.revoked') ?? ''}`.trimEnd()

/**
 * Reads the agent's key from the account's keychain on the chain. A business revokes an agent by
 * removing its key with the administrator's passkey before Avow records it, so the chain is the
 * first to show it, and the read sends nothing about the agent that the chain doesn't already show.
 */
export async function agentKeyStanding(
  client: SandboxClient,
  account: Address,
  key: Address,
): Promise<KeyStanding> {
  try {
    const stored = await client.readContract({
      address: Addresses.accountKeychain,
      abi: Abis.accountKeychain,
      functionName: 'getKey',
      args: [account, key],
    })
    return stored.isRevoked ? 'revoked' : 'live'
  } catch {
    return 'unread'
  }
}

/**
 * Whether the keychain lets a key only sign, as `signOnlyKeyTerms` puts one on: its limits are
 * enforced and it may make no call at all. A read that fails throws, since taking such a key for
 * one that spends, or the reverse, would send a person's booking down the wrong path.
 */
export async function keySignsOnly(
  client: Pick<SandboxClient, 'readContract'>,
  account: Address,
  key: Address,
): Promise<boolean> {
  const keychain = { address: Addresses.accountKeychain, abi: Abis.accountKeychain } as const
  const stored = await client.readContract({
    ...keychain,
    functionName: 'getKey',
    args: [account, key],
  })
  if (!stored.enforceLimits) return false
  const [scoped, calls] = await client.readContract({
    ...keychain,
    functionName: 'getAllowedCalls',
    args: [account, key],
  })
  return scoped && calls.length === 0
}

/**
 * The same for the key of one agent, read under a mandate that hands every booking to a person
 * alone, since a key that only signs acts under no other. The chain is asked until it answers and
 * then no more, since only the account's root key could ever change what the key may call.
 */
export function signsOnlyReader(client: SandboxClient, account: Address, key: Address) {
  let read: Promise<boolean> | null = null
  return (mandate: Pick<Mandate, 'approvalRule'>): Promise<boolean> => {
    if (mandate.approvalRule.kind !== 'always') return Promise.resolve(false)
    read ??= keySignsOnly(client, account, key).catch((error: unknown) => {
      read = null
      throw error
    })
    return read
  }
}

/** Reads where the key of the agent a folder holds stands, on the chain its business is on. */
export async function folderKeyStanding(
  item: AgentItem,
  o: { fetch?: typeof fetch; screenUrl?: string; client?: SandboxClient } = {},
): Promise<KeyStanding> {
  const m = item.mandate.message
  let client = o.client
  if (!client) {
    const deployment = await loadSandboxDeployment(
      o.screenUrl ?? SANDBOX_SCREEN_URL,
      o.fetch ?? processFetch,
    ).catch(() => null)
    if (!deployment || deployment.chainId !== item.business.chainId) return 'unread'
    // One try, since a read that fails leaves the folder's standing as it was.
    client = moderatoClient(deployment.rpcUrl, { retryCount: 0 })
  }
  if (!isAddressEqual(m.account, item.business.account)) return 'unread'
  return agentKeyStanding(client, m.account, m.agentKey)
}

/** Raised where a folder's agent key was revoked, so nothing can connect or act with it again. */
export class AgentKeyRevoked extends Error {
  readonly code = 'agent.revoked'
  constructor() {
    super(revokedKeyText())
    this.name = 'AgentKeyRevoked'
  }
}

/**
 * Whether a read failed because the business revoked the agent's key, by Avow's answer or by the
 * chain's. Any other failure says nothing of the key, and may pass when it's tried again.
 */
export const saysRevoked = (error: unknown): boolean =>
  error instanceof AgentKeyRevoked ||
  (error instanceof AvowApiError && error.definite && error.reason === 'agent.revoked')
