import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, mandateHash, newPurchaseId, parseApiAuthorization } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { toHex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AvowApiError } from '../http.js'
import { fileStore, SANDBOX_DIR } from '../node/platform.js'
import { accountSigner, signMandate } from '../sign.js'
import { json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { avowPurchases } from '../test/avow-purchases.js'
import { run, sameKeyElsewhere, steppedFetch, steppedStore } from '../test/killed-process.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { AlreadyBought, PurchaseUnknown, PurchaseUnsettled } from './intents.js'
import { sandboxMandate } from './mandate.js'
import { memoryStore, type SandboxStore, saveAgentItem } from './store.js'
import { sandboxTerms } from './terms.js'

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
const { mcpAgent } = await import('../node/mcp.js')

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
/** Avow as an agent reaches it: the purchases where the test holds some, and no other route. */
const reaching = (avow?: ReturnType<typeof avowPurchases>) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    const absent = json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    if (pathname === '/config.json') return json(wire(deployment))
    if (!avow) return noPurchaseRoute(pathname) ?? absent
    const headers = init?.headers as Record<string, string> | undefined
    const signer = parseApiAuthorization(headers?.authorization ?? '')?.signer.toLowerCase() ?? ''
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    try {
      const answer = avow.answer(pathname, body, signer)
      return answer ? json(answer) : absent
    } catch (error) {
      if (!(error instanceof AvowApiError)) throw error
      return json({ error: { reason: error.reason, message: error.message } }, error.status)
    }
  }) as typeof globalThis.fetch
const agentIn = (store: SandboxStore, fetch = reaching()) =>
  sandboxAgent({ store, deployment, session: null, fetch, log: () => {} })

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
    await (await agentIn(store)).book({ ...gpus, another: (error as AlreadyBought).another ?? '' })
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

  it('is made once by two runs of one folder at once, where Avow serves no purchases', async () => {
    const kept = await folder()
    // Keeping what the receipt shows takes long enough for the other run to look.
    const store: SandboxStore = {
      ...kept,
      write: async (item, text) => {
        if (item === 'intents' && text.includes('termsHash')) {
          await new Promise((r) => setTimeout(r, 50))
        }
        await kept.write(item, text)
      },
    }
    const runs = [await agentIn(store), await agentIn(store)]
    const got = await Promise.allSettled(runs.map((r) => r.book(gpus)))
    expect(got.map((g) => g.status).sort()).toEqual(['fulfilled', 'rejected'])
    const refused = got.find((g) => g.status === 'rejected')
    expect(refused?.reason).toBeInstanceOf(AlreadyBought)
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

  it('is another booking at another start or in another region, where one was asked for', async () => {
    const store = await folder()
    const at = (change: { startsAt?: bigint; region?: string } = {}) => {
      const now = chain.time + (change.startsAt ?? 0n)
      const terms = sandboxTerms({ ...gpus, deployment, reserve: dollars(10), now })
      const resource = { ...terms.subject.resource, region: change.region ?? 'demo' }
      return {
        supplier: supplier.id,
        terms: { ...terms, subject: { ...terms.subject, resource } },
      }
    }
    await (await agentIn(store)).bookTerms(at())
    await expect((await agentIn(store)).bookTerms(at())).rejects.toBeInstanceOf(AlreadyBought)
    await (await agentIn(store)).bookTerms(at({ startsAt: 86_400n }))
    await (await agentIn(store)).bookTerms(at({ region: 'eu-west' }))
    expect(chain.lock.size).toBe(3)
    // A region the person left to the supplier tells no two quotes apart.
    const request = {
      template: 'gpu-reservation/1',
      startAt: at().terms.subject.windowStart,
      duration: 3600n,
      count: 1,
      gpus: ['H100'],
    } as const
    const elsewhere = { ...at({ region: 'us-east' }), request }
    await expect((await agentIn(store)).bookTerms(elsewhere)).rejects.toBeInstanceOf(AlreadyBought)
  })

  it('is never made under a purchase id nobody opened', async () => {
    const store = await folder()
    await (await agentIn(store)).book(gpus)
    const booked = (await agentIn(store)).book({ ...gpus, purchase: newPurchaseId() })
    await expect(booked).rejects.toBeInstanceOf(PurchaseUnknown)
    expect(chain.prepared).toBe(1)
  })
})

describe('the tools a model books with', () => {
  /** The MCP server on a folder that holds the agent. */
  async function server() {
    const dir = mkdtempSync(join(tmpdir(), 'avow-books-once-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    await store.write('agent', (await (await folder()).read('agent')) ?? '')
    return { store, mcp: mcpAgent(dir, { fetch: reaching() }) }
  }
  const booking = { supplier: supplier.id, gpu: 'H100', count: 1, hours: 1, reserve: 10 }

  it('book nothing under an invented purchase id, and one more only with the code', async () => {
    const { mcp } = await server()
    await mcp.call('book', booking)
    const again = await mcp.call('book', booking)
    expect(again.structured).toMatchObject({
      status: 'already_bought',
      alreadyBought: { askYourPerson: true },
    })
    const { purchase, another } = again.structured.alreadyBought as Record<string, string>
    for (const invented of [{ purchase: newPurchaseId() }, { another: purchase ?? '' }]) {
      const answer = await mcp.call('book', { ...booking, ...invented })
      expect(answer.isError).toBe(true)
      expect(chain.lock.size).toBe(1)
    }
    await mcp.call('book', { ...booking, another: another ?? '' })
    expect(chain.lock.size).toBe(2)
  })
})

describe('a run killed at every step of a GPU booking', () => {
  const real = Date.now.bind(Date)
  let offset = 0
  afterEach(() => vi.restoreAllMocks())

  for (const who of ['same folder', 'same key elsewhere', 'another agent'] as const) {
    for (const when of ['before', 'after'] as const) {
      it(`leaves one commitment, asked again from ${who}, killed ${when} the step`, async () => {
        vi.spyOn(Date, 'now').mockImplementation(() => real() + offset)
        const clock = () => BigInt(Math.floor(Date.now() / 1000))
        for (let at = 1; ; at++) {
          offset = 0
          chain.lock.clear()
          chain.time = clock()
          const avow = avowPurchases(clock)
          const inFlight = new Map<string, bigint>()
          const pass = (seconds: number) => {
            offset += seconds * 1000
            chain.time = clock()
            for (const [id, lands] of inFlight) {
              if (lands > clock()) continue
              inFlight.delete(id)
              chain.lock.set(id, { state: 'accepted', acceptBy: clock() + 900n })
            }
          }
          const book = async (store: SandboxStore, r: ReturnType<typeof run>) => {
            chain.fund = async (id) => {
              const refused = await r.step('approve', async () => {
                if (!avow.approve(id as Hex)) return 'purchase.superseded'
                return null
              })
              if (refused) return { ok: false, reason: refused }
              // It lands as late as its approval lets it.
              await r.step('send', async () => void inFlight.set(id, clock() + 115n))
              await r.step('receipt', async () => pass(116))
              const salt = `0x${'5a'.repeat(32)}`
              const { terms } = chain
              const commitment = { commitmentId: id, termsHash: id, reservedIn: null, terms, salt }
              return { ok: true, commitment }
            }
            const [folder, fetch] = [steppedStore(store, r), steppedFetch(reaching(avow), r)]
            await r.live(async () => (await agentIn(folder, fetch)).book(gpus))
          }
          const store = await folder()
          const r = run(at, when)
          const whole = await book(store, r).then(
            () => true,
            () => false,
          )
          if (whole) {
            expect(at, 'the steps of a whole booking').toBeGreaterThan(8)
            break
          }
          const retrying =
            who === 'same folder'
              ? store
              : who === 'same key elsewhere'
                ? await sameKeyElsewhere(store)
                : await folder()
          const heard: string[] = []
          for (let n = 0; n < 45 && !/^(ok|booked)$/.test(heard.at(-1) ?? ''); n++) {
            heard.push(
              await book(retrying, run()).then(
                () => 'ok',
                (e: unknown) => (e instanceof AlreadyBought ? e.earlier.state : String(e)),
              ),
            )
            pass(60)
          }
          const story = `killed at ${r.steps.at(-1)}, step ${at}: ${heard.join(', ')}`
          expect(chain.lock.size, story).toBe(1)
          expect(heard.at(-1), story).toMatch(/^(ok|booked)$/)
        }
      }, 240_000)
    }
  }
})
