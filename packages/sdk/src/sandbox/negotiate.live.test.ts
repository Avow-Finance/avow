import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  type AvowDomain,
  dollars,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type SellerMandate,
  type ServiceOfferVersion,
  type Signed,
  sellerMandateTypedData,
  sellerMandateVersion,
  termsPrice,
  toWire,
} from '@avow-finance/spec'
import { findCommitment } from '@avow-finance/verifier'
import { type Address, isAddressEqual, toHex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { moderatoClient } from '../moderato.js'
import { fileStore } from '../node/platform.js'
import { accountSigner } from '../sign.js'
import { loadBusinessItem } from './business-store.js'
import { loadSandboxDeployment } from './deployment.js'
import { enrollSandboxAgent, sandboxMandate } from './mandate.js'
import { sandboxServices } from './services.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadAgentItem, loadCommitments, type SandboxStore, saveAgentItem } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { threadAgreement } from './thread-agreement.js'
import type { ThreadSellStep } from './thread-selling.js'
import { trustedChainReader } from './trusted-readers.js'
import { openKey } from './vault.js'

/**
 * Two SDK agents bargain over a price on Moderato through Avow's testnet API and end with a
 * backed commitment on the buyer's lock, which the verifier finds on the chain. The seller is the
 * run's sandbox business, registered as a supplier with a signing key of its own. The buyer is a
 * second business this file registers, since a business doesn't buy from itself.
 *
 * Each business's root key, opened here with the run's passphrase, stands in for its
 * administrator, as the setup does in every live file: it signs the seller's mandate that lets the
 * selling agent bargain the price down to a floor, and the buyer's mandate that lets its agent buy
 * a service from the seller. After that each agent acts with only its own keys. Runs when
 * AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

const HOUR = 3600n
const DAY = 24n * HOUR
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}

/** A $10 service whose unit price the offer opens to bargaining. */
const draft = {
  item: { name: 'Live bargain', summary: 'A test service for a live check. Nothing is delivered.' },
  currency: 'USD',
  unitPrice: dollars(10),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 2n * HOUR,
    maxPerBooking: 1,
    dailyCapacity: 20,
    freeCancelWindow: HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
} as const

/** The seller's floor, so its agent accepts at $8 or more, halfway between it and the $10 list. */
const FLOOR = dollars(6)

const now = () => BigInt(Math.floor(Date.now() / 1000))
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A new folder for one agent, with its own `.avow`. */
const folder = (name: string) =>
  fileStore(join(mkdtempSync(join(tmpdir(), `avow-negotiate-${name}-`)), '.avow'))

/** The business's root key, opened with the run's passphrase. */
async function rootOf(store: SandboxStore) {
  const item = await loadBusinessItem(store)
  if (!item) throw new Error('No business is kept in this folder')
  return Account.fromSecp256k1(await openKey(item.key, LIVE_PASSPHRASE, item.account))
}

/**
 * The seller's administrator signs a seller's mandate for the selling agent's signing key, and
 * anyone holding it posts it to Avow, which checks the account's signature.
 */
async function signSellerMandate(o: {
  store: SandboxStore
  apiUrl: string
  domain: AvowDomain
  businessId: string
  signingKey: Address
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
        item: draft.item.name,
        minUnitPrice: FLOOR,
        maxUnitsPerOrder: 1,
        maxUnitsPerDay: 20,
      },
    ],
    maxOrderValue: dollars(10),
    maxOutstanding: dollars(100),
    maxDeliveryHorizon: 7n * DAY,
    minLateCancellationBps: 0,
    minNoShowBps: 0,
    maxFreeCancelWindow: DAY,
    buyers: [],
    excludedBuyers: [],
    excludedCountries: [],
    requiresBusinessCheck: false,
    negotiable: ['unitPrice'],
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

/**
 * The buyer's administrator replaces its agent's key with one whose mandate lets it buy services
 * from the seller, revoking the key the setup made in the same transaction.
 */
async function letBuyFrom(store: SandboxStore, sellerId: string) {
  const deployment = await loadSandboxDeployment()
  const client = moderatoClient(deployment.rpcUrl)
  const root = await rootOf(store)
  const before = await loadAgentItem(store)
  if (!before) throw new Error('The buyer has no agent yet')
  const seller = await sandboxSupplierProfile(deployment.apiUrl, sellerId, fetch)
  if (!seller) throw new Error(`Avow holds no supplier ${sellerId}`)
  const agentPrivateKey = generatePrivateKey()
  const agentKey = Account.fromSecp256k1(agentPrivateKey, { access: root.address })
  const mandate = sandboxMandate({
    businessId: before.business.businessId,
    agentId: `agt_${agentKey.accessKeyAddress.slice(2, 12).toLowerCase()}`,
    account: root.address,
    agentKey: agentKey.accessKeyAddress,
    suppliers: [sellerId],
    categories: [SERVICE_CATEGORY],
    token: deployment.token,
    capPerCommitment: dollars(50),
    capOpenReserves: dollars(50),
    dailyLimit: dollars(100),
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
    suppliers: [seller],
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

describe.skipIf(!live)('a negotiation on Moderato', () => {
  it(
    'bargains $10 down to $8 between two agents and ends with a backed commitment the verifier finds',
    async () => {
      // The seller: the run's business, with a signing key it registered as a supplier.
      const sellerStore = folder('seller')
      await useSharedBusiness(sellerStore)
      const seller = await prepareSandboxBusiness({
        config: {
          name: 'Negotiation Seller',
          authority: 50,
          dailyLimit: 100,
          suppliers: [LIVE_SUPPLIER],
        },
        prompts,
        store: sellerStore,
        session: null,
        supplier: true,
        log: () => {},
      })
      if (!seller.supplier?.ok) {
        throw new Error(`The seller couldn't register as a supplier: ${seller.supplier?.why}`)
      }
      const deployment = await loadSandboxDeployment()
      await signSellerMandate({
        store: sellerStore,
        apiUrl: deployment.apiUrl,
        domain: { chainId: deployment.chainId, verifyingContract: seller.lock },
        businessId: seller.businessId,
        signingKey: seller.supplier.signingKey,
      })

      // The buyer: a business of its own, whose agent may buy services from the seller.
      const buyerStore = folder('buyer')
      await prepareSandboxBusiness({
        config: {
          name: 'Negotiation Buyer',
          authority: 50,
          dailyLimit: 100,
          suppliers: [LIVE_SUPPLIER],
        },
        prompts,
        store: buyerStore,
        session: null,
        log: () => {},
      })
      await letBuyFrom(buyerStore, seller.businessId)

      const selling = await sandboxServices({ store: sellerStore })
      const buying = await sandboxServices({ store: buyerStore })

      /** The seller's next step on what waits in its thread inbox, waiting up to two minutes. */
      const sellerStep = async (): Promise<ThreadSellStep> => {
        const until = Date.now() + 120_000
        while (Date.now() < until) {
          for (const waiting of await selling.threadInbox()) {
            let taken: ThreadSellStep | null = null
            await selling.sellThread(waiting, (step) => {
              taken = step
            })
            if (taken) return taken
          }
          await pause(3_000)
        }
        throw new Error('Nothing waited in the seller’s thread inbox for two minutes')
      }

      const { version } = await selling.publish(draft)
      const offer = version as ServiceOfferVersion

      // The buyer opens at $7, under the $8 the seller accepts at, so the seller counters halfway
      // between $7 and its own $10.
      const opened = await buying.openThread({
        offer,
        quantity: 1,
        terms: { unitPrice: dollars(7) },
      })
      expect(await sellerStep()).toMatchObject({
        step: 'countered',
        change: { unitPrice: 8_500_000n },
        standing: { state: 'in_force' },
      })
      const paused = await buying.negotiate({ resume: opened.orderId, pollEvery: 3_000 })
      expect(paused).toMatchObject({ ok: false, turn: 'buyer' })

      // The buyer counters at $8, which the seller accepts.
      await buying.counterOffer(opened.orderId, { unitPrice: dollars(8) })
      expect(await sellerStep()).toMatchObject({ step: 'agreed' })

      // The buyer funds the agreed terms on its lock, and the seller accepts the funded thread.
      const steps: string[] = []
      const funding = buying.negotiate({
        resume: opened.orderId,
        pollEvery: 3_000,
        onStep: (s) => steps.push(s.step),
      })
      const accepted = await sellerStep()
      expect(accepted).toMatchObject({ step: 'accepted', standing: { state: 'in_force' } })
      const outcome = await funding
      expect(outcome).toMatchObject({ ok: true })
      expect(steps).toEqual(['agreed', 'reserved', 'accepted'])
      const agreed = threadAgreement(outcome.order.thread, now())
      expect(agreed && termsPrice(agreed.quote.terms)).toBe(dollars(8))

      // The verifier finds the commitment on the buyer's lock, accepted by the seller's account.
      const [kept, ...more] = await loadCommitments(buyerStore)
      expect(more).toEqual([])
      expect(kept?.supplier).toBe(seller.businessId)
      const reference = kept?.reference
      if (!reference) throw new Error('The buyer kept no commitment')
      const chain = trustedChainReader(moderatoClient(deployment.rpcUrl), reference.chainId)
      if (!chain) throw new Error('No factory the SDK trusts is on this chain')
      const found = await findCommitment(reference, chain)
      if (!found.ok) throw new Error(`The verifier didn't find the commitment: ${found.reason}`)
      expect(found.held.state).toBe('accepted')
      expect(isAddressEqual(found.info.account, (await rootOf(buyerStore)).address)).toBe(true)
      expect(isAddressEqual(found.held.supplier, (await rootOf(sellerStore)).address)).toBe(true)
    },
    20 * 60_000,
  )
})
