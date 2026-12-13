import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, type ServiceOfferVersion, termsPrice } from '@avow-finance/spec'
import { findCommitment } from '@avow-finance/verifier'
import { isAddressEqual } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { moderatoClient } from '../moderato.js'
import { fileStore } from '../node/platform.js'
import { letBuyFrom, rootOf } from '../test/live-buyer.js'
import { signSellerMandate } from '../test/live-seller.js'
import { loadSandboxDeployment } from './deployment.js'
import { sandboxServices } from './services.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadCommitments } from './store.js'
import { threadAgreement } from './thread-agreement.js'
import type { ThreadSellStep } from './thread-selling.js'
import { trustedChainReader } from './trusted-readers.js'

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

/** The seller's floor, under the $10 list. */
const FLOOR = dollars(6)

/** The price the seller's agent accepts at, which this test sets so its moves are known. */
const ACCEPT_AT = dollars(8)

const now = () => BigInt(Math.floor(Date.now() / 1000))
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A new folder for one agent, with its own `.avow`. */
const folder = (name: string) =>
  fileStore(join(mkdtempSync(join(tmpdir(), `avow-negotiate-${name}-`)), '.avow'))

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
        item: draft.item.name,
        minUnitPrice: FLOOR,
        maxUnitsPerOrder: 1,
        maxOrderValue: dollars(10),
        negotiable: ['unitPrice'],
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
      await letBuyFrom(buyerStore, seller.businessId, {
        cap: dollars(50),
        dailyLimit: dollars(100),
      })

      const selling = await sandboxServices({ store: sellerStore })
      const buying = await sandboxServices({ store: buyerStore })

      /** The seller's next step on what waits in its thread inbox, waiting up to two minutes. */
      const sellerStep = async (): Promise<ThreadSellStep> => {
        const until = Date.now() + 120_000
        while (Date.now() < until) {
          for (const waiting of await selling.threadInbox()) {
            let taken: ThreadSellStep | null = null
            await selling.sellThread(
              waiting,
              (step) => {
                taken = step
              },
              { acceptAt: ACCEPT_AT },
            )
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
