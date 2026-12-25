import {
  dollars,
  keychainSignatureCheck,
  type Mandate,
  mandateHash,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type Signed,
  serviceOfferTerms,
  termsHash,
  toWire,
} from '@avow-finance/spec'
import { type Hex, toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { json, wire } from '../test/agent-folder.js'
import { deployment, domain, LOCK, TOKEN } from '../test/sandbox-business.js'
import { sandboxMandate } from './mandate.js'
import { memoryStore, saveAgentItem } from './store.js'

// The key's witness on the chain, and what Avow serves as the agent's mandates.
const chain = vi.hoisted(() => ({
  witness: null as Hex | null,
  served: null as unknown,
  /** How many times Avow was asked for the agent's mandates. */
  reads: 0,
}))
// The account's signature as the chain checks it, with no admin keys, so only the root key signs.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => keychainSignatureCheck(() => false),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () => ({ active: true, expiry: null, witness: chain.witness }),
}))

const { mailboxContext } = await import('./mailbox-context.js')

const BUYER = 'sandbox-business'
const SELLER = 'sandbox-seller'
const HOUR = 3600n

const root = Account.fromSecp256k1(generatePrivateKey())
const agentHex = generatePrivateKey()
const agent = Account.fromSecp256k1(agentHex, { access: root.address })
const signer = accountSigner(root.address, root)

/** The mandate the agent enrolled with, which names only the seller it first bought from. */
const first = sandboxMandate({
  businessId: BUYER,
  agentId: 'agt_test',
  account: root.address,
  agentKey: agent.accessKeyAddress,
  suppliers: ['sandbox-first-seller'],
  categories: [SERVICE_CATEGORY],
  token: TOKEN,
  capPerCommitment: dollars(500),
  capOpenReserves: dollars(1000),
  expiry: BigInt(Math.floor(Date.now() / 1000)) + 30n * 86_400n,
})
const firstHash = mandateHash(first, domain)
/** The administrator's replacement, which adds the seller this order goes to. */
const replacement: Mandate = {
  ...first,
  suppliers: [...first.suppliers, SELLER],
  nonce: first.nonce + 1n,
  replaces: firstHash,
}
const replacementHash = mandateHash(replacement, domain)
const served = async (...mandates: Mandate[]) => {
  const [current, ...earlier] = await Promise.all(
    mandates.map((m): Promise<Signed<Mandate>> => signMandate(m, domain, signer)),
  )
  return JSON.parse(JSON.stringify(toWire({ current, earlier })))
}

const offer: ServiceOfferVersion = {
  supplier: SELLER,
  item: { name: 'Dataset extract', summary: 'One extract of the dataset, as CSV' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The extract is delivered to the buyer as a file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
}

/**
 * A seller's quote for one unit, whose agreement names the buyer's mandate given. Its expiry has
 * passed, so the agent refuses it at the first check after the parties, and nothing is signed or
 * sent, which shows whether the parties check let it through.
 */
function quoteNaming(buyerMandate: Hex) {
  const seller = privateKeyToAccount(generatePrivateKey())
  const terms = serviceOfferTerms(offer, 1, BigInt(Math.floor(Date.now() / 1000)), {
    arbiter: deployment.arbiter,
    day90SupplierShareBps: deployment.day90SupplierShareBps,
  })
  const salt = toHex(crypto.getRandomValues(new Uint8Array(32)))
  return {
    supplier: {
      businessId: SELLER,
      account: seller.address,
      payee: seller.address,
      signingKey: seller.address,
    },
    terms,
    salt,
    agreement: {
      commitmentId: toHex(crypto.getRandomValues(new Uint8Array(32))),
      termsHash: termsHash(terms, salt),
      category: SERVICE_CATEGORY,
      buyerBusinessId: BUYER,
      supplierBusinessId: SELLER,
      mandateHash: buyerMandate,
      nonce: 0n,
      expiry: 1n,
    },
    supplierSignature: '0x' as Hex,
  }
}

/** The mailbox context of an agent whose folder holds the mandate it enrolled with. */
async function context() {
  const store = memoryStore()
  await saveAgentItem(store, {
    agentKey: agentHex,
    business: { ...deployment, account: root.address, lock: LOCK, businessId: BUYER },
    mandate: await signMandate(first, domain, signer),
    mandateHash: firstHash,
    keyAuthorizedIn: `0x${'ab'.repeat(32)}`,
    suppliers: [],
  })
  const fetch = (async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (url.pathname === '/config.json') return json(wire(deployment))
    if (url.pathname === SANDBOX_PATHS.agentMandates) {
      chain.reads += 1
      if (chain.served === 'revoked') {
        return json({ error: { reason: 'agent.revoked', message: 'The key is revoked' } }, 403)
      }
      if (chain.served === 'refused') return json({ error: { code: 'request.invalid' } }, 400)
      return chain.served ? json(chain.served) : json({ error: { code: 'request.invalid' } }, 404)
    }
    throw new Error(`unexpected request to ${url.pathname}`)
  }) as typeof globalThis.fetch
  return mailboxContext({ store, fetch })
}

beforeEach(async () => {
  chain.witness = firstHash
  chain.served = await served(replacement, first)
})

describe('funding an order after the administrator replaced the mandate', () => {
  it('commits under the replacement Avow names in the quote', async () => {
    const c = await context()
    expect(c.item.mandateHash).toBe(firstHash)
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      ok: false,
      reason: 'message.expired',
    })
  })

  it('refuses a quote that names the mandate the replacement ended', async () => {
    const c = await context()
    expect(await c.commit(quoteNaming(firstHash))).toMatchObject({
      ok: false,
      reason: 'agreement.parties_mismatch',
      layer: 'sdk',
    })
  })

  it('says the agent was revoked, never that Avow is away, once its business stopped it', async () => {
    const c = await context()
    chain.served = 'revoked'
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      ok: false,
      reason: 'agent.revoked',
      layer: 'avow',
    })
  })

  it("commits nothing when Avow's mandates don't link to the key or can't be read", async () => {
    const c = await context()
    chain.witness = replacementHash
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      ok: false,
      reason: 'service.unavailable',
    })
    chain.witness = firstHash
    chain.served = 'refused'
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      ok: false,
      reason: 'service.unavailable',
    })
  })

  it('reads the mandates again for every quote, and never keeps one', async () => {
    const c = await context()
    const before = chain.reads
    // A quote past its time stops after the mandate is read, so nothing is funded here.
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      reason: 'message.expired',
    })
    // The administrator lowers a limit between two quotes, and the second is held to it.
    chain.served = await served(first)
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      reason: 'agreement.parties_mismatch',
    })
    expect(chain.reads).toBe(before + 2)
    // One started beside the other reads for a quote is that quote's own.
    chain.served = 'refused'
    expect(await c.commit(quoteNaming(firstHash), c.acting())).toMatchObject({
      reason: 'service.unavailable',
    })
    expect(chain.reads).toBe(before + 3)
  })

  it('keeps the mandate it enrolled with where Avow has no mandates route', async () => {
    chain.served = null
    const c = await context()
    expect(await c.commit(quoteNaming(firstHash))).toMatchObject({ reason: 'message.expired' })
    expect(await c.commit(quoteNaming(replacementHash))).toMatchObject({
      reason: 'agreement.parties_mismatch',
    })
  })
})
