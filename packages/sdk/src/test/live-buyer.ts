import { SERVICE_CATEGORY } from '@avow-finance/spec'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { LIVE_PASSPHRASE } from '../../../../scripts/live/shared-business.mjs'
import { moderatoClient } from '../moderato.js'
import { loadBusinessItem } from '../sandbox/business-store.js'
import { loadSandboxDeployment } from '../sandbox/deployment.js'
import { enrollSandboxAgent, sandboxMandate } from '../sandbox/mandate.js'
import { loadAgentItem, type SandboxStore, saveAgentItem } from '../sandbox/store.js'
import { sandboxSupplierProfile } from '../sandbox/supplier-profile.js'
import { openKey } from '../sandbox/vault.js'

/**
 * What the live checks that buy share: a business's root key opened with the run's passphrase, and
 * a buying agent whose mandate names one seller. Only live tests, which run when AVOW_LIVE_TEMPO=1,
 * read this.
 */

const DAY = 24n * 3600n
const now = () => BigInt(Math.floor(Date.now() / 1000))

/** The business's root key, opened with the run's passphrase. */
export async function rootOf(store: SandboxStore) {
  const item = await loadBusinessItem(store)
  if (!item) throw new Error('No business is kept in this folder')
  return Account.fromSecp256k1(await openKey(item.key, LIVE_PASSPHRASE, item.account))
}

/**
 * The buyer's administrator replaces its agent's key with one whose mandate lets it buy services
 * from the seller, or from each seller of several, up to `limits`, revoking the key the setup made
 * in the same transaction. `cap` is the most for one commitment, and the most at once too unless
 * `atOnce` says more. The root key, opened with the run's passphrase, stands in for the
 * administrator.
 */
export async function letBuyFrom(
  store: SandboxStore,
  sellerId: string | readonly string[],
  limits: { cap: bigint; dailyLimit: bigint; atOnce?: bigint },
) {
  const deployment = await loadSandboxDeployment()
  const client = moderatoClient(deployment.rpcUrl)
  const root = await rootOf(store)
  const before = await loadAgentItem(store)
  if (!before) throw new Error('The buyer has no agent yet')
  const sellerIds = typeof sellerId === 'string' ? [sellerId] : [...sellerId]
  const sellers = await Promise.all(
    sellerIds.map(async (id) => {
      const seller = await sandboxSupplierProfile(deployment.apiUrl, id, fetch)
      if (!seller) throw new Error(`Avow holds no supplier ${id}`)
      return seller
    }),
  )
  const agentPrivateKey = generatePrivateKey()
  const agentKey = Account.fromSecp256k1(agentPrivateKey, { access: root.address })
  const mandate = sandboxMandate({
    businessId: before.business.businessId,
    agentId: `agt_${agentKey.accessKeyAddress.slice(2, 12).toLowerCase()}`,
    account: root.address,
    agentKey: agentKey.accessKeyAddress,
    suppliers: sellerIds,
    categories: [SERVICE_CATEGORY],
    token: deployment.token,
    capPerCommitment: limits.cap,
    capOpenReserves: limits.atOnce ?? limits.cap,
    dailyLimit: limits.dailyLimit,
    // The commitment's window runs a day past its delivery deadline, so the mandate outlasts it.
    expiry: now() + 7n * DAY,
  })
  const enrolled = await enrollSandboxAgent({
    deployment,
    client,
    root,
    agent: agentKey,
    lock: before.business.lock,
    mandate,
    suppliers: sellers,
    revoke: before.mandate.message.agentKey,
  })
  await saveAgentItem(store, {
    agentKey: agentPrivateKey,
    business: before.business,
    mandate: enrolled.mandate,
    mandateHash: enrolled.mandateHash,
    keyAuthorizedIn: enrolled.keyAuthorizedIn,
    suppliers: [],
  })
}
