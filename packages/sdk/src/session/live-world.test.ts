import {
  type ComputeOffer,
  demoComputeOffers,
  digestOf,
  GPU_RESERVATION,
  JOB_CATEGORY,
  type JobOffer,
  SANDBOX_PATHS,
  type SellerMandate,
  type Signed,
  saleFacts,
  sellerMandateTypedData,
  testnetDemoJobTerms,
  toWire,
} from '@avow-finance/spec'
import { type Address, type Hex, keccak256, recoverAddress, stringToHex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK, supplier } from '../test/sandbox-business.js'

// Tempo's verifier is asked whether the business account signed a digest, which for a secp256k1
// root key is whether the signature recovers to the account.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck:
    () =>
    async ({ signer, digest, signature }: { signer: Address; digest: Hex; signature: Hex }) =>
      (await recoverAddress({ hash: digest, signature })).toLowerCase() === signer.toLowerCase(),
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
// Avow's test customer, which the job demo connects to, as far as booking needs it.
const CUSTOMER = 'avow-test-customer'
const orders = vi.fn()
vi.mock('../job/customer.js', async (original) => ({
  ...(await original<typeof import('../job/customer.js')>()),
  connectTestCustomer: async () => ({ profile: { businessId: CUSTOMER }, order: orders }),
}))
// Booking compute goes through the agent, which the test only watches.
const bookings = vi.fn()
const SELLER = 'sandbox-seller'
vi.mock('../sandbox/agent.js', async (original) => ({
  ...(await original<typeof import('../sandbox/agent.js')>()),
  sandboxAgent: async () => ({
    business: { businessId: SELLER, account: owner.account, lock: LOCK },
    bookTerms: bookings,
  }),
}))
const owner = { account: '0x0000000000000000000000000000000000000000' as Address }

const { liveWorld } = await import('./live-world.js')
const { SellerMandateRefusal } = await import('../sandbox/seller-mandate.js')

const id = (word: string): Hex => keccak256(stringToHex(word))
const NOW = BigInt(Math.floor(Date.now() / 1000))

const order = {
  orderId: 'f1'.repeat(16),
  commitmentId: id('commitment-f1'),
  customer: { businessId: CUSTOMER },
  supplierBusinessId: SELLER,
  terms: testnetDemoJobTerms(NOW + 1200n, deployment.arbiter),
  requirement: { template: GPU_RESERVATION, condition: 'accepted', disclosed: 'subject' },
  expiry: NOW + 600n,
} as unknown as JobOffer
const PRICE = saleFacts(order.terms)?.price ?? 0n

/** A mandate for the demo job with this price floor, for the folder's signing key. */
const mandateWith = (
  account: Address,
  signingKey: Address,
  minUnitPrice: bigint,
): SellerMandate => ({
  mandateId: id('seller-mandate-1'),
  businessId: SELLER,
  account: account.toLowerCase() as Address,
  signingKey: signingKey.toLowerCase() as Address,
  currency: 'USD',
  limits: [
    {
      category: JOB_CATEGORY,
      item: 'fine-tuning',
      minUnitPrice,
      maxUnitsPerOrder: 1,
      maxUnitsPerDay: 2,
    },
  ],
  maxOrderValue: PRICE * 10n,
  maxOutstanding: PRICE * 10n,
  maxDeliveryHorizon: 365n * 86_400n,
  minLateCancellationBps: 0,
  minNoShowBps: 0,
  maxFreeCancelWindow: 86_400n,
  buyers: [],
  excludedBuyers: [],
  excludedCountries: [],
  requiresBusinessCheck: false,
  negotiable: [],
  approvalRule: { kind: 'never' },
  expiry: 1_900_000_000n,
  nonce: 1n,
  replaces: null,
})

/**
 * The job demo's world for a selling agent, with Avow answering its read of its seller's
 * mandates: a mandate with a price floor, `off` as a deployment that holds no seller's mandates
 * does, or `missing` as one that holds them and none for this key.
 */
async function worldWhere(avow: { floor: bigint } | 'off' | 'missing') {
  const { store, root } = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER, supplier.id],
    categories: [JOB_CATEGORY, 'compute'],
  })
  owner.account = root.address
  const { profile } = JSON.parse((await store.read('supplier')) ?? '{}') as {
    profile: { signingKey: Address }
  }
  const mandate =
    typeof avow === 'object' ? mandateWith(root.address, profile.signingKey, avow.floor) : null
  const served = mandate
    ? toWire({
        current: {
          type: 'SellerMandate',
          schemaVersion: '1',
          chainId: deployment.chainId,
          lock: LOCK.toLowerCase(),
          message: mandate,
          signature: await root.sign({ hash: digestOf(sellerMandateTypedData(mandate, domain)) }),
        } as Signed<SellerMandate>,
        earlier: [],
        revocation: null,
      })
    : null
  const noRoute = () =>
    json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path !== SANDBOX_PATHS.sellerMandates) return noRoute()
    if (served) return json(JSON.parse(JSON.stringify(served)))
    return avow === 'missing'
      ? json({ error: { reason: 'seller_mandate.missing', message: 'No mandate' } }, 404)
      : noRoute()
  }) as typeof globalThis.fetch
  bookings.mockReset()
  orders.mockReset().mockResolvedValue(order)
  return liveWorld({
    store,
    deployment: { ...deployment, customerUrl: 'https://customer.test' } as never,
    cancelFree: async () => null,
    fetch,
  })
}

/** A compute offer that holds the demo job for its whole run. */
const computeOffer = (): ComputeOffer => {
  const { startsAt, deliverBy } = order.terms.subject
  const [firm] = demoComputeOffers({ startsAt, deliverBy, listedAt: NOW }).offers
  if (!firm) throw new Error('the demo lists a firm offer')
  return firm
}

describe('the job demo under a seller’s mandate', () => {
  it('refuses a job the mandate doesn’t allow before it books any compute for it', async () => {
    // A mandate whose price floor is a micro above the demo job's price.
    const world = await worldWhere({ floor: PRICE + 1n })
    const booked = world.book({} as ComputeOffer, 8, order)
    await expect(booked).rejects.toBeInstanceOf(SellerMandateRefusal)
    await expect(booked).rejects.toMatchObject({ reason: 'seller_mandate.under_price_floor' })
    expect(bookings).not.toHaveBeenCalled()
  })

  it('goes on to book compute for a job the mandate allows', async () => {
    const world = await worldWhere({ floor: PRICE })
    bookings.mockRejectedValue(new Error('the booking went out'))
    await expect(world.book(computeOffer(), 1, order)).rejects.toThrow('the booking went out')
    expect(bookings).toHaveBeenCalledOnce()
  })
})

describe('the job demo with no seller’s mandate', () => {
  it('books compute as before where the deployment holds no seller’s mandates', async () => {
    const world = await worldWhere('off')
    await expect(world.pullOrder()).resolves.toBe(order)
    bookings.mockRejectedValue(new Error('the booking went out'))
    await expect(world.book(computeOffer(), 1, order)).rejects.toThrow('the booking went out')
    expect(bookings).toHaveBeenCalledOnce()
  })

  it('books no compute and quotes nothing where Avow holds seller’s mandates and none for its key', async () => {
    const world = await worldWhere('missing')
    // The standing is read before the test customer is asked, so no order is pulled to lapse.
    await expect(world.pullOrder()).rejects.toMatchObject({ reason: 'seller_mandate.missing' })
    expect(orders).not.toHaveBeenCalled()
    const booked = world.book(computeOffer(), 1, order)
    await expect(booked).rejects.toBeInstanceOf(SellerMandateRefusal)
    await expect(booked).rejects.toMatchObject({ reason: 'seller_mandate.missing', of: 'missing' })
    expect(bookings).not.toHaveBeenCalled()
    // A quote for compute booked earlier is refused the same way, before it's signed.
    await expect(world.quote(order, null)).rejects.toMatchObject({
      reason: 'seller_mandate.missing',
    })
  })
})
