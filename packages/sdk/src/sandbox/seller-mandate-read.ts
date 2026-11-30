import {
  type AvowDomain,
  parseSellerMandates,
  SANDBOX_PATHS,
  type SandboxDeployment,
  type SellerMandates,
  type SignatureCheck,
  sellerMandateChainProblem,
  tempoKeychainCheck,
} from '@avow-finance/spec'
import type { Address } from 'viem'
import type { PrivateKeyAccount } from 'viem/accounts'
import { AvowApiError, avowRequests, signingRequestKey } from '../http.js'
import { moderatoClient } from '../moderato.js'
import {
  SELLER_MANDATE_MISSING,
  SELLER_MANDATES_OFF,
  SellerMandateRefusal,
  type SellerStanding,
  sellerMandateNotice,
} from './seller-mandate.js'

/**
 * How long a selling agent keeps asking Avow for its seller's mandates, in seconds, before it
 * gives up and doesn't sell. It's short, since the agent reads them before every listing, quote
 * and acceptance, and when `listen` starts.
 */
export const SELLER_STANDING_RETRY_FOR = 25n

/**
 * What a 404 says about the agent's standing, which the two answers that mean no mandate tell
 * apart. A deployment that doesn't serve the route holds no seller's mandates, so the agent sells
 * as it did before. Avow answering `seller_mandate.missing` holds them and none for this key, so
 * the agent sells nothing until one is signed. Any other 404 is a refusal the agent can't read,
 * and it doesn't sell.
 */
function withoutMandate(error: unknown): Exclude<SellerStanding, { state: 'in_force' }> | null {
  if (!(error instanceof AvowApiError) || !error.definite || error.status !== 404) return null
  if (error.reason === 'seller_mandate.missing') {
    return { state: 'missing', notice: SELLER_MANDATE_MISSING }
  }
  return error.reason === 'request.invalid' && /no such route/i.test(error.message)
    ? { state: 'off', notice: SELLER_MANDATES_OFF }
    : null
}

/**
 * Reads every seller's mandate the agent's signing key has held from Avow, signed by that key, and
 * checks they link into one chain the business account signed, with no revocation of the key. A
 * deployment that holds no seller's mandates, and one that holds none for this key, are each a
 * standing of their own. A chain that doesn't read as one, or a revoked key, throws a
 * `SellerMandateRefusal` with the spec's reason, and anything else that fails, no answer in time
 * among it, throws as it came, so the agent never sells under mandates it couldn't read.
 */
export async function readSellerStanding(r: {
  apiUrl: string
  signing: PrivateKeyAccount
  domain: AvowDomain
  agent: { businessId: string; account: Address; signingKey: Address }
  isAccountSignature: SignatureCheck
  fetch: typeof fetch
  /** How long to keep asking, `SELLER_STANDING_RETRY_FOR` unless a test shortens it. */
  retryFor?: bigint
  attemptTimeout?: number
}): Promise<SellerStanding> {
  const ask = avowRequests({
    baseUrl: r.apiUrl,
    key: signingRequestKey(r.signing),
    retryFor: r.retryFor ?? SELLER_STANDING_RETRY_FOR,
    attemptTimeout: r.attemptTimeout ?? 5_000,
    fetch: r.fetch,
  })
  const expected = { chainId: r.domain.chainId, lock: r.domain.verifyingContract }
  let served: SellerMandates
  try {
    served = await ask({
      domain: r.domain,
      path: SANDBOX_PATHS.sellerMandates,
      body: {},
      read: (json) => parseSellerMandates(json, expected),
    })
  } catch (error) {
    const none = withoutMandate(error)
    if (none) return none
    throw error
  }
  const chain = await sellerMandateChainProblem(
    served,
    { domain: r.domain, ...r.agent },
    r.isAccountSignature,
  )
  if (!chain.ok) throw new SellerMandateRefusal(chain.reason, 'chain')
  return {
    state: 'in_force',
    chain: chain.value,
    notice: sellerMandateNotice(chain.value.current.hash),
  }
}

/**
 * Reads where the folder's selling agent stands, from its business's own lock, for every way it
 * sells. The business account's signature on each mandate is checked through Tempo's keychain.
 * The signing key is asked for at each read, so an agent that only buys reads nothing.
 */
export function sellerStandingOf(r: {
  deployment: Pick<SandboxDeployment, 'apiUrl' | 'rpcUrl' | 'chainId'>
  send: typeof fetch
  business: { businessId: string; account: Address; lock: Address }
  signing: () => PrivateKeyAccount
}): () => Promise<SellerStanding> {
  const client = moderatoClient(r.deployment.rpcUrl)
  const domain = { chainId: r.deployment.chainId, verifyingContract: r.business.lock }
  return () => {
    const signing = r.signing()
    return readSellerStanding({
      apiUrl: r.deployment.apiUrl,
      signing,
      fetch: r.send,
      domain,
      agent: {
        businessId: r.business.businessId,
        account: r.business.account,
        signingKey: signing.address,
      },
      isAccountSignature: tempoKeychainCheck(client),
    })
  }
}
