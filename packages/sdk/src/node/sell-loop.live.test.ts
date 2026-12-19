import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, formatUsd, offerVersionId, type ServiceOfferVersion } from '@avow-finance/spec'
import { findCommitment } from '@avow-finance/verifier'
import { isAddressEqual } from 'viem'
import { afterAll, describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  SHARED_BUSINESS,
} from '../../../../scripts/live/shared-business.mjs'
import { moderatoClient } from '../moderato.js'
import { loadSandboxDeployment } from '../sandbox/deployment.js'
import { sandboxServices } from '../sandbox/services.js'
import { prepareSandboxBusiness } from '../sandbox/setup.js'
import { loadCommitments } from '../sandbox/store.js'
import { trustedChainReader } from '../sandbox/trusted-readers.js'
import { rootOf } from '../test/live-buyer.js'
import { signSellerMandate } from '../test/live-seller.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { sellLoop } from './sell-loop.js'
import { TEST_BUYER_FOLDER } from './sell-loop-buyer.js'

/**
 * `avow-sandbox sell-loop` end to end on Moderato through Avow's testnet API. The test registers a
 * seller, a sandbox business whose root key, opened with the run's passphrase, stands in for its
 * administrator and signs its agent a seller's mandate with a floor. Then sell-loop runs from the
 * seller's folder as the command does: it sets up its own test buyer, a second business, whose key
 * names the seller on its own lock, opens a thread under the listing, and the seller's agent
 * answers by its usual rule and accepts on the test buyer's lock. A second run reuses the test
 * buyer. Runs when AVOW_LIVE_TEMPO=1.
 *
 * It registers two businesses of its own, which with the nightly run's shared business and the
 * negotiation's buyer is more than the sandbox's daily test dollars for one client hold. So it
 * skips itself when the runner names a shared business, and runs when started by hand.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1' && process.env[SHARED_BUSINESS] === undefined

const HOUR = 3600n
const DAY = 24n * HOUR
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}

/** A $10 service whose unit price the offer opens to bargaining. */
const draft = {
  item: {
    name: 'Live sell-loop',
    summary: 'A test service for a live check. Nothing is delivered.',
  },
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

/** The seller's floor, over the test buyer's $6 opening and under the $10 listing. */
const FLOOR = 6_500_000n

const folder = mkdtempSync(join(tmpdir(), 'avow-sell-loop-'))
afterAll(() => rmSync(folder, { recursive: true, force: true }))

/** Every private key a file in the folder holds, so the output can be held to holding none. */
function keysIn(dir: string): string[] {
  const keys: string[] = []
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const text = readFileSync(join(entry.parentPath, entry.name), 'utf8')
    for (const [, key] of text.matchAll(
      /"(?:agentKey|signingKey|rootKey)":\s*"(0x[0-9a-fA-F]{64})"/g,
    )) {
      keys.push((key as string).toLowerCase())
    }
  }
  return keys
}

describe.skipIf(!live)('avow-sandbox sell-loop on Moderato', () => {
  it(
    "sells to its own test buyer under the seller's mandate, twice, with one test buyer",
    async () => {
      const timings: string[] = []
      let started = Date.now()
      const lap = (what: string) => {
        timings.push(`${what}: ${((Date.now() - started) / 1000).toFixed(1)}s`)
        started = Date.now()
      }

      // The seller: a business with a signing key, an offer that opens its price and a mandate.
      const sellerStore = fileStore(join(folder, SANDBOX_DIR))
      const seller = await prepareSandboxBusiness({
        config: {
          name: 'Sell-loop Seller',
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
      const selling = await sandboxServices({ store: sellerStore })
      const { version } = await selling.publish(draft)
      const offerId = offerVersionId(version as ServiceOfferVersion)
      await signSellerMandate({
        store: sellerStore,
        apiUrl: deployment.apiUrl,
        domain: { chainId: deployment.chainId, verifyingContract: seller.lock },
        businessId: seller.businessId,
        signingKey: seller.supplier.signingKey,
        item: draft.item.name,
        floor: FLOOR,
        maxUnitsPerOrder: 1,
        maxUnitsPerDay: 20,
        maxOrderValue: dollars(10),
      })
      expect((await selling.sellerStanding()).state).toBe('in_force')
      lap('seller set up with its mandate')

      // The first run sets the test buyer up and sells.
      const first: string[] = []
      expect(
        await sellLoop({ avowDir: join(folder, '.avow'), offer: null, log: (l) => first.push(l) }),
      ).toEqual({
        ok: true,
      })
      lap('first sell-loop, test buyer set up')
      const firstText = first.join('\n')
      console.log(firstText)
      expect(firstText).toContain('The test buyer is set up, as ')
      expect(firstText).toContain(`at $6, 60% of your listed $10`)
      expect(firstText).toContain("accepted on the buyer's lock")
      expect(firstText).toContain('1 sale was accepted')
      // Nothing it prints gives the floor or any key the folder holds.
      expect(firstText).not.toContain(formatUsd(FLOOR))
      const keys = keysIn(folder)
      // The seller's agent and signing key, and the test buyer's root key and its agent's.
      expect(keys.length).toBeGreaterThanOrEqual(4)
      for (const key of keys) expect(firstText.toLowerCase()).not.toContain(key.slice(2))

      // The commitment is on the test buyer's lock, accepted by the seller's account.
      const buyerStore = fileStore(join(folder, SANDBOX_DIR, TEST_BUYER_FOLDER))
      const [kept] = await loadCommitments(buyerStore)
      if (!kept) throw new Error('The test buyer kept no commitment')
      expect(kept.supplier).toBe(seller.businessId)
      const chain = trustedChainReader(moderatoClient(deployment.rpcUrl), kept.reference.chainId)
      if (!chain) throw new Error('No factory the SDK trusts is on this chain')
      const found = await findCommitment(kept.reference, chain)
      if (!found.ok) throw new Error(`The verifier didn't find the commitment: ${found.reason}`)
      expect(found.held.state).toBe('accepted')
      expect(isAddressEqual(found.held.supplier, (await rootOf(sellerStore)).address)).toBe(true)
      // The developer's own business is as it was, its key sealed and its folder holding no buyer.
      expect(await sellerStore.read('test-buyer')).toBeNull()
      expect(await buyerStore.read('business')).toBeNull()

      // A second run the same day reuses the test buyer, registering and signing nothing new.
      const second: string[] = []
      expect(
        await sellLoop({
          avowDir: join(folder, '.avow'),
          offer: offerId,
          log: (l) => second.push(l),
        }),
      ).toEqual({
        ok: true,
      })
      lap('second sell-loop, test buyer reused')
      const secondText = second.join('\n')
      console.log(secondText)
      expect(secondText).toContain('The test buyer an earlier run set up today is ready')
      expect(secondText).not.toContain('Setting up the test buyer')
      expect(secondText).not.toContain('gives its buying agent a mandate')
      expect(secondText).toContain('2 sales were accepted')
      expect(await loadCommitments(buyerStore)).toHaveLength(2)
      console.log(timings.join('\n'))
    },
    20 * 60_000,
  )
})
