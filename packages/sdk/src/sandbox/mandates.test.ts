import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  dollars,
  keychainSignatureCheck,
  type Mandate,
  mandateHash,
  SANDBOX_PATHS,
  type Signed,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fileStore, SANDBOX_DIR } from '../node/platform.js'
import { accountSigner, signMandate } from '../sign.js'
import { noPurchaseRoute } from '../test/agent-folder.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { sandboxMandate } from './mandate.js'
import { memoryStore, type SandboxSupplier, saveAgentItem } from './store.js'

// What the lock holds under each mandate hash, the key's witness on the chain, and what Avow
// serves as the agent's mandates.
const chain = vi.hoisted(() => ({
  open: new Map<string, bigint>(),
  witness: null as Hex | null,
  served: null as unknown,
  supplierAsked: 0,
  revoked: false,
}))
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async (_client: unknown, _lock: unknown, hash: Hex) =>
    chain.open.get(hash.toLowerCase()) ?? 0n,
}))
// The account's signature as the chain checks it, with no admin keys, so only the root key signs.
vi.mock('@avow-finance/spec', async (original) => ({
  ...(await original<typeof import('@avow-finance/spec')>()),
  tempoKeychainCheck: () => keychainSignatureCheck(() => false),
}))
vi.mock('@avow-finance/verifier', async (original) => ({
  ...(await original<typeof import('@avow-finance/verifier')>()),
  readAgentKey: async () =>
    chain.revoked
      ? { active: false, expiry: null, witness: null }
      : { active: true, expiry: null, witness: chain.witness },
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) => {
      if (call.functionName === 'getKey') return { isRevoked: chain.revoked }
      if (call.functionName === 'getRemainingLimitWithPeriod') return [dollars(5000), 0n]
      throw new Error(`unexpected read ${call.functionName}`)
    },
  }),
}))

const { sandboxAgent } = await import('./agent.js')
const { mcpAgent } = await import('../node/mcp.js')

const root = Account.fromSecp256k1(generatePrivateKey())
const agentHex = generatePrivateKey()
const agent = Account.fromSecp256k1(agentHex, { access: root.address })
const signer = accountSigner(root.address, root)

/** The mandate the agent enrolled with: $500 a commitment and $1,000 held at once. */
const first = sandboxMandate({
  businessId: 'sandbox-business',
  agentId: 'agt_test',
  account: root.address,
  agentKey: agent.accessKeyAddress,
  suppliers: [supplier.id],
  token: TOKEN,
  capPerCommitment: dollars(500),
  capOpenReserves: dollars(1000),
  dailyLimit: dollars(5000),
  expiry: BigInt(Math.floor(Date.now() / 1000)) + 30n * 86_400n,
})
const firstHash = mandateHash(first, domain)
/** The administrator's replacement, which raises the open-reserves limit to $2,000. */
const replacement: Mandate = {
  ...first,
  capOpenReserves: dollars(2000),
  nonce: first.nonce + 1n,
  replaces: firstHash,
}
const replacementHash = mandateHash(replacement, domain)
const served = async (...mandates: Mandate[]) => servedBy(signer, ...mandates)
const servedBy = async (by: typeof signer, ...mandates: Mandate[]) => {
  const [current, ...earlier] = await Promise.all(
    mandates.map((m): Promise<Signed<Mandate>> => signMandate(m, domain, by)),
  )
  return JSON.parse(JSON.stringify(toWire({ current, earlier })))
}

async function started(suppliers: SandboxSupplier[] = [supplier]) {
  const store = memoryStore()
  await saveAgentItem(store, await agentItem(suppliers))
  // An API with no mandates route answers 404, as one from before replacements does, and a
  // supplier counts as reached when anything asks it.
  const fetch = (async (input: string | URL | Request) => {
    const absent = noPurchaseRoute(new URL(String(input)).pathname)
    if (absent) return absent
    if (String(input).endsWith(SANDBOX_PATHS.agentCount)) {
      return Response.json(
        { error: { reason: 'request.invalid', message: 'No such route' } },
        { status: 404 },
      )
    }
    if (!String(input).endsWith(SANDBOX_PATHS.agentMandates)) {
      chain.supplierAsked++
      return new Response('{}', { status: 500 })
    }
    return mandatesAnswer()
  }) as typeof globalThis.fetch
  return sandboxAgent({ store, deployment, session: null, fetch, log: () => {} })
}

/** What Avow answers for the agent's mandates, as the test sets them. */
function mandatesAnswer(): Response {
  if (chain.served === 'refused') {
    return Response.json({ error: { code: 'request.invalid' } }, { status: 400 })
  }
  return chain.served
    ? Response.json(chain.served)
    : Response.json(
        { error: { reason: 'request.invalid', message: 'No such route' } },
        { status: 404 },
      )
}

/** The agent's folder item, enrolled under the first mandate, reaching the suppliers given. */
async function agentItem(suppliers: SandboxSupplier[]) {
  return {
    agentKey: agentHex,
    business: {
      chainId: deployment.chainId,
      apiUrl: deployment.apiUrl,
      factory: deployment.factory,
      token: TOKEN,
      account: root.address,
      lock: LOCK,
      businessId: 'sandbox-business',
    },
    mandate: await signMandate(first, domain, signer),
    mandateHash: firstHash,
    keyAuthorizedIn: `0x${'ab'.repeat(32)}` as Hex,
    suppliers,
  }
}

const booking = (reserve: number) => ({
  supplier: supplier.id,
  resource: { gpu: 'H100', count: 8, hours: 1 },
  reserve,
})

beforeEach(async () => {
  chain.open = new Map([
    [firstHash.toLowerCase(), dollars(300)],
    [replacementHash.toLowerCase(), dollars(500)],
  ])
  chain.witness = firstHash
  chain.served = await served(replacement, first)
  chain.supplierAsked = 0
  chain.revoked = false
  vi.restoreAllMocks()
})

/** Whether the agent refuses to check or book, as it does while it can't trust its mandates. */
const stopped = async (a: Awaited<ReturnType<typeof started>>) =>
  expect(await a.check(booking(100))).toMatchObject({
    passes: false,
    code: 'service.unavailable',
    layer: 'avow',
  })

describe('an agent whose administrator replaced its mandate', () => {
  it('acts under the replacement Avow serves, and counts what the first mandate still holds', async () => {
    const a = await started()
    expect(a.mandateHash).toBe(replacementHash)
    expect(a.authority).toBe(2000)
    expect(await a.left()).toBe(1200)
    // $900 open under the first mandate and $700 under the replacement leaves $400 of $2,000.
    chain.open.set(firstHash.toLowerCase(), dollars(900))
    chain.open.set(replacementHash.toLowerCase(), dollars(700))
    expect(await a.check(booking(400))).toMatchObject({ passes: true })
    expect(await a.check(booking(450))).toMatchObject({
      passes: false,
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
      amounts: { left: dollars(400), authority: dollars(2000) },
    })
  })

  it("stops when the chain doesn't start at its key's witness, or skips a link", async () => {
    chain.witness = replacementHash
    const a = await started()
    expect(a.mandateHash).toBe(firstHash)
    await stopped(a)
    chain.witness = firstHash
    const middle = { ...replacement, capOpenReserves: dollars(1500) }
    chain.served = await served(
      { ...replacement, nonce: 9n, replaces: mandateHash(middle, domain) },
      first,
    )
    await stopped(await started())
  })

  it("stops when the current mandate isn't the business account's", async () => {
    const stranger = Account.fromSecp256k1(generatePrivateKey())
    chain.served = await servedBy(accountSigner(root.address, stranger), replacement, first)
    const a = await started()
    expect(a.mandateHash).toBe(firstHash)
    await stopped(a)
  })

  it('says its key is revoked once the chain shows it, before Avow records it', async () => {
    chain.revoked = true
    const a = await started()
    expect(await a.check(booking(100))).toMatchObject({ passes: false, code: 'agent.revoked' })
  })

  it('stops when Avow refuses the read, and carries on once a later read succeeds', async () => {
    chain.served = 'refused'
    const a = await started()
    await stopped(a)
    chain.served = await served(replacement, first)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
    expect(await a.check(booking(100))).toMatchObject({ passes: true })
    expect(a.mandateHash).toBe(replacementHash)
  })

  it('keeps the mandate it enrolled with when Avow has no mandates route yet', async () => {
    chain.served = null
    const a = await started()
    expect(a.mandateHash).toBe(firstHash)
    expect(await a.left()).toBe(700)
    expect(await a.check(booking(100))).toMatchObject({ passes: true })
  })

  it('never goes back to a mandate the administrator replaced, within one run', async () => {
    const third: Mandate = {
      ...replacement,
      nonce: replacement.nonce + 1n,
      replaces: replacementHash,
    }
    chain.served = await served(third, replacement, first)
    const a = await started()
    expect(a.mandateHash).toBe(mandateHash(third, domain))
    chain.served = await served(replacement, first)
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
    await stopped(a)
    expect(a.mandateHash).toBe(mandateHash(third, domain))
  })

  it('refuses a booking over the total across its mandates before it asks the supplier', async () => {
    chain.open.set(firstHash.toLowerCase(), dollars(900))
    chain.open.set(replacementHash.toLowerCase(), dollars(700))
    const a = await started()
    await expect(a.book(booking(450))).rejects.toMatchObject({
      code: 'mandate.over_open_reserves_cap',
      layer: 'avow',
    })
    expect(chain.supplierAsked).toBe(0)
  })
})

describe('the suppliers an agent can book after its mandate is replaced', () => {
  const other: SandboxSupplier = { id: 'other-gpu', url: 'https://other.example' }
  /** The administrator's replacement, which names a second supplier beside the first. */
  const widened: Mandate = {
    ...first,
    suppliers: [supplier.id, other.id],
    nonce: first.nonce + 1n,
    replaces: firstHash,
  }

  it('lists a supplier the replacement names once the agent has read it', async () => {
    chain.served = await served(first)
    const a = await started([supplier, other])
    expect((await a.bookable()).map((s) => s.id)).toEqual([supplier.id])
    chain.served = await served(widened, first)
    // The agent reads its mandates again at most every half minute.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000)
    expect((await a.bookable()).map((s) => s.id)).toEqual([supplier.id, other.id])
  })

  it('asks which supplier, over MCP, once the replacement names a second', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mandates-mcp-'))
    await saveAgentItem(fileStore(join(dir, SANDBOX_DIR)), await agentItem([supplier, other]))
    const fetch = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      const absent = noPurchaseRoute(path)
      if (absent) return absent
      if (path === '/config.json')
        return Response.json(JSON.parse(JSON.stringify(toWire(deployment))))
      if (path === SANDBOX_PATHS.agentMandates) return mandatesAnswer()
      return Response.json(
        { error: { reason: 'request.invalid', message: 'No such route' } },
        { status: 404 },
      )
    }) as typeof globalThis.fetch
    const server = mcpAgent(dir, { fetch })
    chain.served = await served(first)
    const one = await server.call('check', { reserve: 100 })
    expect(one.structured).toMatchObject({ status: 'would_pass', supplier: supplier.id })
    chain.served = await served(widened, first)
    const two = await server.call('check', { reserve: 100 })
    expect(two.structured).toMatchObject({
      status: 'needs_supplier',
      code: 'booking.supplier_required',
      suppliers: [
        { id: supplier.id, name: null },
        { id: other.id, name: null },
      ],
    })
  })
})
