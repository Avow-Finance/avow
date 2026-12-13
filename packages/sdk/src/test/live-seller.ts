import {
  type AvowDomain,
  type OpenTerm,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type Signed,
  sellerMandateTypedData,
  sellerMandateVersion,
  toWire,
} from '@avow-finance/spec'
import { type Address, toHex } from 'viem'
import type { SandboxStore } from '../sandbox/store.js'
import { accountSigner } from '../sign.js'
import { rootOf } from './live-buyer.js'

/**
 * What the live checks that sell share: a seller's mandate the business's administrator signs for
 * the selling agent's signing key. The root key, opened with the run's passphrase, stands in for
 * the administrator. Only live tests, which run when AVOW_LIVE_TEMPO=1, read this.
 */

const DAY = 24n * 3600n
const now = () => BigInt(Math.floor(Date.now() / 1000))

/**
 * Signs a seller's mandate for one service item and posts it to Avow, which checks the account's
 * signature. The agent may sell one unit an order at `minUnitPrice` or more, and bargain over the
 * terms `negotiable` names.
 */
export async function signSellerMandate(o: {
  store: SandboxStore
  apiUrl: string
  domain: AvowDomain
  businessId: string
  signingKey: Address
  item: string
  minUnitPrice: bigint
  maxUnitsPerOrder: number
  maxOrderValue: bigint
  negotiable: readonly OpenTerm[]
}) {
  const root = await rootOf(o.store)
  const message: SellerMandate = {
    mandateId: toHex(crypto.getRandomValues(new Uint8Array(32))),
    businessId: o.businessId,
    account: root.address.toLowerCase() as Address,
    signingKey: o.signingKey.toLowerCase() as Address,
    currency: 'USD',
    limits: [
      {
        category: SERVICE_CATEGORY,
        item: o.item,
        minUnitPrice: o.minUnitPrice,
        maxUnitsPerOrder: o.maxUnitsPerOrder,
        maxUnitsPerDay: 20,
      },
    ],
    maxOrderValue: o.maxOrderValue,
    maxOutstanding: o.maxOrderValue * 10n,
    maxDeliveryHorizon: 7n * DAY,
    minLateCancellationBps: 0,
    minNoShowBps: 0,
    maxFreeCancelWindow: DAY,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: [...o.negotiable],
    approvalRule: { kind: 'never' },
    expiry: now() + 7n * DAY,
    nonce: 1n,
    replaces: null,
  }
  const signature = await accountSigner(root.address, root).signTypedData(
    sellerMandateTypedData(message, o.domain),
  )
  const mandate: Signed<SellerMandate> = {
    type: 'SellerMandate',
    schemaVersion: sellerMandateVersion(message),
    chainId: o.domain.chainId,
    lock: o.domain.verifyingContract,
    message,
    signature,
  }
  const answer = await fetch(`${o.apiUrl}${SANDBOX_PATHS.sellerMandate(o.signingKey)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(toWire({ mandate })),
  })
  if (!answer.ok) {
    throw new Error(`Avow refused the seller's mandate (${answer.status}): ${await answer.text()}`)
  }
}
