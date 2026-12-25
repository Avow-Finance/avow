import { refusalNextStep } from '@avow-finance/spec'
import { type Address, isAddressEqual } from 'viem'
import { Abis, Addresses } from 'viem/tempo'
import { moderatoClient } from '../moderato.js'
import { loadSandboxDeployment } from './deployment.js'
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
  const [stored, [isScoped, scopes]] = await Promise.all([
    client.readContract({ ...keychain, functionName: 'getKey', args: [account, key] }),
    client.readContract({ ...keychain, functionName: 'getAllowedCalls', args: [account, key] }),
  ])
  return stored.enforceLimits && isScoped && scopes.length === 0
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
      o.fetch ?? ((input, init) => fetch(input, init)),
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
