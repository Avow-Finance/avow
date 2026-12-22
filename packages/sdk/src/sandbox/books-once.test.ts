import { dollars, mandateHash } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { accountSigner, signMandate } from '../sign.js'
import { json, noPurchaseRoute } from '../test/agent-folder.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { AlreadyBought, PurchaseUnsettled } from './intents.js'
import { sandboxMandate } from './mandate.js'
import { memoryStore, type SandboxStore, saveAgentItem } from './store.js'

/** The business's lock, and what funding a prepared booking does in the test at hand. */
const chain = vi.hoisted(() => ({
  lock: new Map<string, { state: string; acceptBy: bigint }>(),
  time: 0n,
  prepared: 0,
  /** The terms of the booking prepared last. */
  terms: null as unknown,
  fund: async (_id: string): Promise<unknown> => ({}),
}))

vi.mock('../agent.js', async (original) => {
  const real = await original<typeof import('../agent.js')>()
  return {
    ...real,
    createAgent: () => ({
      prepare: async ({ terms }: { terms: unknown }) => {
        chain.prepared++
        chain.terms = terms
        const commitmentId = toHex(crypto.getRandomValues(new Uint8Array(32)))
        const message = {
          commitmentId,
          termsHash: `0x${'7e'.repeat(32)}`,
          expiry: chain.time + 600n,
        }
        const prepared = { salt: `0x${'5a'.repeat(32)}`, agreement: { message } }
        return { ok: true, prepared, needsPerson: false }
      },
      commitPrepared: (p: { agreement: { message: { commitmentId: string } } }) =>
        chain.fund(p.agreement.message.commitmentId),
    }),
  }
})
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readBacking: async (_c: unknown, _l: unknown, id: string) => chain.lock.get(id) ?? null,
}))
vi.mock('./suppliers.js', async (original) => ({
  ...(await original<typeof import('./suppliers.js')>()),
  connectSupplier: async () => ({}),
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async () => [dollars(1000), 0n],
    getBlock: async () => ({ timestamp: chain.time }),
  }),
}))

const { sandboxAgent } = await import('./agent.js')

async function folder(): Promise<SandboxStore> {
  const store = memoryStore()
  const root = privateKeyToAccount(generatePrivateKey())
  const agentKey = generatePrivateKey()
  const agent = Account.fromSecp256k1(agentKey, { access: root.address })
  const message = sandboxMandate({
    businessId: 'sandbox-business',
    agentId: 'agt_test',
    account: root.address,
    agentKey: agent.accessKeyAddress,
    suppliers: [supplier.id],
    token: TOKEN,
    capPerCommitment: dollars(500),
    capOpenReserves: dollars(1000),
    dailyLimit: dollars(1000),
    expiry: chain.time + 300n * 86_400n,
  })
  await saveAgentItem(store, {
    agentKey,
    business: {
      chainId: deployment.chainId,
      apiUrl: deployment.apiUrl,
      factory: deployment.factory,
      token: TOKEN,
      account: root.address,
      lock: LOCK,
      businessId: 'sandbox-business',
    },
    mandate: await signMandate(message, domain, accountSigner(root.address, root)),
    mandateHash: mandateHash(message, domain),
    keyAuthorizedIn: `0x${'ab'.repeat(32)}`,
    suppliers: [supplier],
  })
  return store
}
const agentIn = (store: SandboxStore) => {
  const absent = json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  const fetch = (async (input: string | URL | Request) =>
    noPurchaseRoute(new URL(String(input)).pathname) ?? absent.clone()) as typeof globalThis.fetch
  return sandboxAgent({ store, deployment, session: null, fetch, log: () => {} })
}

const gpus = {
  supplier: supplier.id,
  resource: { gpu: 'H100', count: 1, hours: 1 },
  reserve: 10,
}
const lands = async (id: string) => {
  chain.lock.set(id, { state: 'accepted', acceptBy: chain.time + 900n })
  const salt = `0x${'5a'.repeat(32)}`
  const { terms } = chain
  return {
    ok: true,
    commitment: { commitmentId: id, termsHash: id, reservedIn: null, terms, salt },
  }
}

beforeEach(() => {
  chain.lock.clear()
  chain.time = BigInt(Math.floor(Date.now() / 1000))
  chain.prepared = 0
  chain.fund = lands
})

describe('a GPU booking', () => {
  it('is made once, however often it is asked for, and again at a word', async () => {
    const store = await folder()
    await (await agentIn(store)).book(gpus)
    // The answer was lost, and a new process books the same thing.
    const error = await (await agentIn(store)).book(gpus).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AlreadyBought)
    const { earlier } = error as AlreadyBought
    expect(earlier).toMatchObject({
      state: 'booked',
      receipt: expect.stringContaining('#receipt='),
    })
    // Nothing was signed to find that out.
    expect(chain.prepared).toBe(1)
    await (await agentIn(store)).book({ ...gpus, another: earlier.purchaseId })
    expect(chain.lock.size).toBe(2)
    const other = { ...gpus, resource: { ...gpus.resource, hours: 2 } }
    await (await agentIn(store)).book(other)
    expect(chain.lock.size).toBe(3)
  })

  it('that stopped as its reserve was sent is never made beside it', async () => {
    const store = await folder()
    let sent = ''
    chain.fund = async (id) => {
      sent = id
      throw new Error('the process stopped')
    }
    await expect((await agentIn(store)).book(gpus)).rejects.toThrow('the process stopped')
    chain.fund = lands
    const next = (await agentIn(store)).book(gpus)
    await expect(next).rejects.toMatchObject({ earlier: { state: 'unsettled' } })
    await lands(sent)
    const found = (await agentIn(store)).book(gpus)
    await expect(found).rejects.toMatchObject({
      earlier: { state: 'booked', commitmentId: sent as Hex },
    })
    expect(chain.lock.size).toBe(1)
  })

  it('refused as a replay with nothing on the lock is unsettled, and refused outright is over', async () => {
    const store = await folder()
    chain.fund = async () => ({ ok: false, reason: 'message.replayed' })
    await expect((await agentIn(store)).book(gpus)).rejects.toBeInstanceOf(PurchaseUnsettled)
    const second = await folder()
    chain.fund = async () => ({ ok: false, reason: 'supplier.unknown' })
    await expect((await agentIn(second)).book(gpus)).rejects.toMatchObject({
      code: 'supplier.unknown',
    })
    chain.fund = lands
    await (await agentIn(second)).book(gpus)
    expect(chain.lock.size).toBe(1)
  })
})
