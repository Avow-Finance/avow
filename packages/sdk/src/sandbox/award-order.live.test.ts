import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AUCTION_OPEN_MIN,
  dollars,
  offerVersionId,
  SANDBOX_PATHS,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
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
import { sandboxAuctions } from './auctions.js'
import { loadSandboxDeployment } from './deployment.js'
import { sandboxServices } from './services.js'
import { prepareSandboxBusiness } from './setup.js'
import { loadCommitments } from './store.js'
import type { ThreadSellStep } from './thread-selling.js'
import { trustedChainReader } from './trusted-readers.js'

/**
 * A tender on Moderato through Avow's testnet API, from the buyer's notice to a backed commitment
 * under the award. The buyer's agent posts a tender inviting the run's sandbox business, whose
 * selling agent bids a fixed-price offer it publishes. At the close the buyer reads the award,
 * replays it, and orders under it with `orderAward`, which opens the one thread order the award
 * lets through, funds it once the seller agrees, and waits for the seller to accept on the buyer's
 * lock, where the verifier finds the commitment.
 *
 * Each business's root key, opened with the run's passphrase, stands in for its administrator, as
 * the setup does in every live file. After that each agent acts with only its own keys.
 *
 * It runs when AVOW_LIVE_TEMPO=1 and the sandbox it reaches carries auctions, as Avow's testnet
 * does. Where one doesn't, every auction route answers that the sandbox carries none, so it's
 * skipped and says so.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

/**
 * Whether Avow's testnet mounts the auction routes. An unsigned read of the invites is refused for
 * its signature where they're mounted, and answered as a path Avow doesn't serve where they aren't.
 */
async function auctionsCarried(): Promise<boolean> {
  const { apiUrl } = await loadSandboxDeployment()
  const answer = await fetch(`${apiUrl}${SANDBOX_PATHS.auctionInvites}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  return answer.status !== 404
}

const carried = live ? await auctionsCarried() : false
const UNCARRIED =
  "Skipped: this Avow sandbox doesn't carry auctions, so no award can be ordered under there. Avow's testnet carries them, so check which deployment the run reached."
if (live && !carried) console.info(UNCARRIED)

const HOUR = 3600n
const DAY = 24n * HOUR
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}

/** A fixed-price $4 service, the version the seller bids on the tender. */
const draft = {
  item: { name: 'Live tender', summary: 'A test service for a live check. Nothing is delivered.' },
  currency: 'USD',
  unitPrice: dollars(4),
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 2n * HOUR,
    maxPerBooking: 2,
    dailyCapacity: 20,
    freeCancelWindow: HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 7n * DAY },
  },
} as const

const QUANTITY = 2
const now = () => BigInt(Math.floor(Date.now() / 1000))
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** A new folder for one agent, with its own `.avow`. */
const folder = (name: string) =>
  fileStore(join(mkdtempSync(join(tmpdir(), `avow-award-${name}-`)), '.avow'))

describe.skipIf(!live || !carried)(
  carried
    ? 'ordering under an award on Moderato'
    : `ordering under an award on Moderato. ${UNCARRIED}`,
  () => {
    it(
      "orders under a tender's award, funds it and ends with a backed commitment the verifier finds",
      async () => {
        // The seller: the run's business, with a signing key it registered as a supplier.
        const sellerStore = folder('seller')
        await useSharedBusiness(sellerStore)
        const seller = await prepareSandboxBusiness({
          config: {
            name: 'Tender Seller',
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
          floor: draft.unitPrice,
          maxUnitsPerOrder: QUANTITY,
          maxUnitsPerDay: 20,
          maxOrderValue: dollars(10),
          negotiable: [],
        })

        // The buyer: a business of its own, whose agent may buy services from the seller.
        const buyerStore = folder('buyer')
        await prepareSandboxBusiness({
          config: {
            name: 'Tender Buyer',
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
        const sellerAuctions = await sandboxAuctions({ store: sellerStore })
        const buyerAuctions = await sandboxAuctions({ store: buyerStore })
        const { version } = await selling.publish(draft)
        const offer = version as ServiceOfferVersion

        // The buyer posts the tender for the shortest time a notice takes bids, and the seller bids.
        const posted = await buyerAuctions.postTender({
          item: draft.item.name,
          quantity: QUANTITY,
          deliverBy: now() + 12n * HOUR,
          suppliers: [seller.businessId],
          openFor: AUCTION_OPEN_MIN,
        })
        const invited = await sellerAuctions.invitedTenders()
        expect(invited.map((t) => t.noticeHash)).toContain(posted.noticeHash)
        await sellerAuctions.bid({ noticeHash: posted.noticeHash, offer: offerVersionId(offer) })

        // Past the close, the buyer's read makes the award, which it replays before reporting it.
        const closes = posted.notice.notice.message.closesAt
        while (now() <= closes) await pause(5_000)
        const seen = await buyerAuctions.outcome(posted.noticeHash)
        expect(seen).toMatchObject({ state: 'awarded', role: 'poster' })
        if (!('forYou' in seen) || !seen.forYou)
          throw new Error('The award names no order for the buyer')
        expect(seen.forYou.version).toEqual(offer)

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

        // The buyer orders under the award while the seller agrees and then accepts the reserve.
        const steps: string[] = []
        const ordering = buyerAuctions.orderAward(posted.noticeHash, {
          pollEvery: 3_000,
          onStep: (s) => steps.push(s.step),
        })
        expect(await sellerStep()).toMatchObject({ step: 'agreed' })
        expect(await sellerStep()).toMatchObject({ step: 'accepted' })
        const done = await ordering
        expect(done.outcome).toMatchObject({ ok: true })
        expect(steps).toEqual(['opened', 'agreed', 'reserved', 'accepted'])

        // Ordering again carries the same order on and funds nothing more.
        const again = await buyerAuctions.orderAward(posted.noticeHash)
        expect(again.orderId).toBe(done.orderId)
        expect(again.outcome).toBeNull()

        // The verifier finds one commitment on the buyer's lock, accepted by the seller's account.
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
        expect(await buyerAuctions.outcome(posted.noticeHash)).toMatchObject({
          state: 'went_ahead',
        })
      },
      30 * 60_000,
    )
  },
)
