import { join } from 'node:path'
import { dollars, mandateVersion, type SupplierProfile } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import { loadAgentItem, memoryStore, type SandboxStore } from '../sandbox/store.js'
import { deployment, LOCK, TOKEN } from '../test/sandbox-business.js'
import { TEST_BUYER_FOLDER } from './platform.js'
import {
  fundTestBuyer,
  readyTestBuyer,
  TestBuyerLimit,
  TestBuyerShort,
  type TestBuyerSteps,
} from './sell-loop-buyer.js'

const AVOW = '/work/folder/.avow'
const DAY = 86_400n
const NOW = 1_800_000_000n
const SELLER = 'sandbox-seller'
const needs = { seller: SELLER, price: dollars(10), reserve: dollars(5), leadTime: 2n * 3600n }

/** Stores by folder, which records every folder opened. */
function folders() {
  const kept = new Map<string, SandboxStore>()
  const opened: string[] = []
  return {
    opened,
    storeAt: (dir: string) => {
      opened.push(dir)
      let store = kept.get(dir)
      if (!store) {
        store = memoryStore()
        kept.set(dir, store)
      }
      return store
    },
  }
}

/** The steps on Avow and the chain, standing in for Moderato, with every call they took. */
function fakeSteps(o: { balance?: bigint[]; register?: () => never; topUp?: () => never } = {}) {
  const calls = {
    register: 0,
    enrol: [] as { suppliers: string[]; revoke: string | undefined; cap: bigint; price?: bigint }[],
    topUp: 0,
  }
  const balances = [...(o.balance ?? [dollars(100)])]
  const steps: TestBuyerSteps = {
    deployment: async () => deployment,
    async register(root) {
      calls.register++
      if (o.register) o.register()
      return {
        chainId: deployment.chainId,
        apiUrl: deployment.apiUrl,
        factory: deployment.factory,
        token: TOKEN,
        account: root.address,
        lock: LOCK,
        businessId: `buyer-${calls.register}`,
      }
    },
    seller: async (businessId) =>
      ({
        businessId,
        account: '0x00000000000000000000000000000000000000aa',
      }) as unknown as SupplierProfile,
    async enrol(e) {
      calls.enrol.push({
        suppliers: [...e.mandate.suppliers],
        revoke: e.revoke,
        cap: e.mandate.capPerCommitment,
        ...(e.mandate.priceCapPerCommitment === undefined
          ? {}
          : { price: e.mandate.priceCapPerCommitment }),
      })
      return {
        mandate: {
          type: 'Mandate',
          schemaVersion: mandateVersion(e.mandate),
          chainId: deployment.chainId,
          lock: e.business.lock,
          message: e.mandate,
          authorizedIn: `0x${'11'.repeat(32)}` as Hex,
        },
        mandateHash: `0x${'22'.repeat(32)}` as Hex,
        keyAuthorizedIn: `0x${'11'.repeat(32)}` as Hex,
        enrollment: {} as never,
      }
    },
    balance: async () =>
      balances.length > 1 ? (balances.shift() as bigint) : (balances[0] as bigint),
    async topUp() {
      calls.topUp++
      if (o.topUp) o.topUp()
    },
  }
  return { steps, calls }
}

describe("sell-loop's test buyer", () => {
  it("opens only its own folder inside .avow, and never the developer's business", async () => {
    const f = folders()
    const { steps, calls } = fakeSteps()
    const ready = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW,
      steps,
      storeAt: f.storeAt,
    })
    expect(f.opened).toEqual([join(AVOW, TEST_BUYER_FOLDER)])
    expect(ready).toMatchObject({ businessId: 'buyer-1', made: true, signed: true })
    // Its key gives its agent a mandate to buy from the seller alone, at most the listed price.
    expect(calls.enrol).toEqual([
      { suppliers: [SELLER], revoke: undefined, cap: dollars(10), price: dollars(10) },
    ])
    expect(await ready.store.read('business')).toBeNull()
    expect(await ready.store.read('test-buyer')).not.toBeNull()
  })

  it('reuses the test buyer within a day, signing nothing while its mandate fits', async () => {
    const f = folders()
    const { steps, calls } = fakeSteps()
    const first = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW,
      steps,
      storeAt: f.storeAt,
    })
    const again = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW + DAY - 1n,
      steps,
      storeAt: f.storeAt,
    })
    expect(again).toMatchObject({ businessId: first.businessId, made: false, signed: false })
    expect(calls.register).toBe(1)
    expect(calls.enrol).toHaveLength(1)
  })

  it('signs a new mandate, revoking the old key, for another seller or a dearer offer', async () => {
    const f = folders()
    const { steps, calls } = fakeSteps()
    await readyTestBuyer({ avowDir: AVOW, needs, now: NOW, steps, storeAt: f.storeAt })
    const before = await loadAgentItem(f.storeAt(join(AVOW, TEST_BUYER_FOLDER)))
    const other = await readyTestBuyer({
      avowDir: AVOW,
      needs: { ...needs, seller: 'another-seller' },
      now: NOW + 60n,
      steps,
      storeAt: f.storeAt,
    })
    expect(other).toMatchObject({ made: false, signed: true })
    expect(calls.register).toBe(1)
    expect(calls.enrol[1]).toMatchObject({
      suppliers: ['another-seller'],
      revoke: before?.mandate.message.agentKey,
    })
    await readyTestBuyer({
      avowDir: AVOW,
      needs: { ...needs, seller: 'another-seller', price: dollars(20) },
      now: NOW + 120n,
      steps,
      storeAt: f.storeAt,
    })
    expect(calls.enrol[2]).toMatchObject({ cap: dollars(20), price: dollars(20) })
  })

  it('makes a new test buyer once a day has passed', async () => {
    const f = folders()
    const { steps, calls } = fakeSteps()
    const first = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW,
      steps,
      storeAt: f.storeAt,
    })
    const next = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW + DAY,
      steps,
      storeAt: f.storeAt,
    })
    expect(next).toMatchObject({ made: true, signed: true })
    expect(next.businessId).not.toBe(first.businessId)
    expect(calls.register).toBe(2)
  })

  it("says plainly when Avow's sandbox has set up all the businesses it will today", async () => {
    const f = folders()
    const limit = new AvowApiError(
      "One network address can set up a limited number of businesses a day, and the one you're on has reached it.",
      {
        status: 429,
        reason: 'sandbox.limit_reached',
        requestId: `0x${'00'.repeat(32)}`,
        definite: true,
        sandboxLimit: {
          reason: 'sandbox.limit_reached',
          limit: 'client_registrations',
          retryAt: NOW + DAY,
        },
      },
    )
    const { steps, calls } = fakeSteps({
      register: () => {
        throw new Error("Avow's sandbox didn't register the business.", { cause: limit })
      },
    })
    const refused = readyTestBuyer({ avowDir: AVOW, needs, now: NOW, steps, storeAt: f.storeAt })
    await expect(refused).rejects.toBeInstanceOf(TestBuyerLimit)
    await expect(refused).rejects.toThrow(/limited number of businesses a day/)
    await expect(refused).rejects.toThrow(/every run that day reuses it/)
    expect(calls.enrol).toEqual([])
  })

  it('tops the test buyer up once when it holds too little, and says so when it still does', async () => {
    const f = folders()
    const { steps } = fakeSteps()
    const ready = await readyTestBuyer({
      avowDir: AVOW,
      needs,
      now: NOW,
      steps,
      storeAt: f.storeAt,
    })
    const wait = { tries: 2, ms: 0 }

    const enough = fakeSteps({ balance: [dollars(100)] })
    await fundTestBuyer({ store: ready.store, reserve: dollars(5), steps: enough.steps, wait })
    expect(enough.calls.topUp).toBe(0)

    const topped = fakeSteps({ balance: [dollars(1), dollars(1), dollars(50)] })
    await fundTestBuyer({ store: ready.store, reserve: dollars(5), steps: topped.steps, wait })
    expect(topped.calls.topUp).toBe(1)

    const short = fakeSteps({
      balance: [dollars(1)],
      topUp: () => {
        throw new Error("Each business gets one top-up a day, and yours has had today's.")
      },
    })
    const refused = fundTestBuyer({
      store: ready.store,
      reserve: dollars(5),
      steps: short.steps,
      wait,
    })
    await expect(refused).rejects.toBeInstanceOf(TestBuyerShort)
    await expect(refused).rejects.toMatchObject({
      has: dollars(1),
      needs: dollars(5),
      topUp: expect.stringContaining('one top-up a day'),
    })
  })
})
