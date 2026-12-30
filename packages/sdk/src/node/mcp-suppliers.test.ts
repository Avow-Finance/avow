import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEMO_SUPPLIER_NAME,
  REASON_GUIDE,
  reasonUrl,
  SANDBOX_PATHS,
  toWire,
} from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
import { SELLER, testPing, testSellersList } from '../test/test-sellers.js'
import { BUSINESS_NAME_WORDS, TEST_SELLERS_UNREAD } from './business-words.js'
import { nextStepFacts } from './next-step.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

// The lock holds nothing under the agent's mandate, and its key can still move $1,000 today.
vi.mock('../lock.js', async (original) => ({
  ...(await original<typeof import('../lock.js')>()),
  readOpenReserves: async () => 0n,
}))
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async (call: { functionName: string }) =>
      call.functionName === 'getRemainingLimitWithPeriod' ? [1_000_000_000n, 0n] : LOCK,
  }),
}))

const { mcpAgent } = await import('./mcp.js')

/** A second GPU supplier the business reaches, beside the demo one. */
const other = { id: 'b-other-gpu', url: 'https://other.example' }

/** A folder whose agent's mandate names both suppliers, and which reaches both. */
async function folder(named = [supplier.id, other.id]) {
  const made = await folderWithAgent('sandbox-buyer', { suppliers: named, categories: ['compute'] })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-suppliers-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const item = JSON.parse((await made.store.read('agent')) ?? 'null')
  // The folder reaches a third supplier that the mandate doesn't name, which no answer lists.
  // They're kept in reverse id order, so the answer's order is its own sort.
  item.suppliers = [other, supplier, { id: 'a-unnamed-gpu', url: 'https://unnamed.example' }]
  await store.write('agent', JSON.stringify(item))
  return dir
}

function avow(testSellers?: unknown) {
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    if (path === '/config.json')
      return json(
        testSellers === undefined ? wire(deployment) : { ...wire(deployment), testSellers },
      )
    return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
  }) as typeof globalThis.fetch
  return { fetch, paths }
}

describe('a GPU booking that names no supplier when the mandate allows several', () => {
  it('books nothing and lists every supplier the mandate allows, for the agent to choose', async () => {
    const { fetch } = avow()
    const agent = mcpAgent(await folder(), { fetch })
    for (const tool of ['book', 'check']) {
      const answer = await agent.call(tool, { reserve: 100 })
      expect(answer.isError, tool).toBe(false)
      expect(answer.structured).toEqual({
        status: 'needs_supplier',
        code: 'booking.supplier_required',
        sentence: expect.stringMatching(/the agent chooses one of them and asks again/),
        // Sorted by id, with no supplier the mandate leaves out, and no name the sandbox lacks.
        suppliers: [
          { id: supplier.id, name: null },
          { id: other.id, name: null },
        ],
        nextStep: nextStepFacts('booking.supplier_required'),
      })
      expect(answer.text).toMatch(/Choose one of these suppliers and ask again/)
      expect(answer.text).toMatch(/Nothing was booked/)
      expect(answer.text).not.toMatch(/your person/)
    }
  })

  it('ends a refusal Avow threw with what to do next, and adds nothing to any other error', async () => {
    const paths: string[] = []
    const fetch = (async (input: string | URL | Request) => {
      const path = new URL(String(input)).pathname
      paths.push(path)
      if (path === '/config.json') return json(wire(deployment))
      if (path === SANDBOX_PATHS.topUps) {
        return json({ error: { reason: 'sandbox.pool_empty', message: 'The pool is empty' } }, 409)
      }
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }) as typeof globalThis.fetch
    const agent = mcpAgent(await folder(), { fetch })
    const refused = await agent.call('top_up', {})
    expect(paths).toContain(SANDBOX_PATHS.topUps)
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain(REASON_GUIDE['sandbox.pool_empty'].next)
    expect(refused.text).toContain(
      `More on sandbox.pool_empty at ${reasonUrl('sandbox.pool_empty')}`,
    )
    expect(refused.structured).toEqual({ nextStep: nextStepFacts('sandbox.pool_empty') })
    // An error that carries no reason code says only what it said before.
    const unread = await agent.call('check', {})
    expect(unread.isError).toBe(true)
    expect(unread.text).toBe('The check needs a reserve in dollars, or an offer to order from')
    expect(unread.structured).toEqual({})
  })

  it('goes ahead with a supplier it names, and the mandate refuses one it leaves out', async () => {
    const { fetch } = avow()
    const agent = mcpAgent(await folder(), { fetch })
    const named = await agent.call('check', { reserve: 100, supplier: supplier.id })
    expect(named.structured.status).toBe('would_pass')
    const outside = await agent.call('check', { reserve: 100, supplier: 'a-unnamed-gpu' })
    expect(outside.structured).toMatchObject({
      status: 'would_be_refused',
      code: 'mandate.supplier_not_allowed',
    })
  })

  it('uses the one supplier without asking when the mandate allows one', async () => {
    const { fetch } = avow()
    const agent = mcpAgent(await folder([supplier.id]), { fetch })
    const answer = await agent.call('check', { reserve: 100 })
    expect(answer.structured).toMatchObject({ status: 'would_pass', supplier: supplier.id })
  })

  it('reports only the suppliers the mandate allows in authority, and refuses a named one it leaves out', async () => {
    const { fetch } = avow()
    const agent = mcpAgent(await folder(), { fetch })
    const answer = await agent.call('authority', {})
    expect(answer.text).toContain(
      `Its mandate lets it commit only with "Avow's demo GPU supplier" (test business, ${supplier.id}) and sandbox business ${other.id}.`,
    )
    expect(answer.text).toContain(BUSINESS_NAME_WORDS)
    expect(answer.text).not.toMatch(/a-unnamed-gpu/)
    expect(answer.structured.suppliers).toEqual([
      {
        id: supplier.id,
        name: DEMO_SUPPLIER_NAME,
        testBusiness: true,
        label: 'test business',
        url: supplier.url,
      },
      {
        id: other.id,
        name: null,
        testBusiness: false,
        label: 'sandbox business, not verified',
        url: other.url,
      },
    ])
    const startAt = new Date(Date.now() + 86_400_000).toISOString().replace('Z', '+00:00')
    const outside = await agent.call('book', {
      startAt,
      gpus: ['H100'],
      count: 1,
      hours: 1,
      supplier: 'a-unnamed-gpu',
    })
    expect(outside.isError).toBe(true)
    expect(outside.text).toMatch(/doesn't let your agent book with a-unnamed-gpu/)
  })
})

describe('authority for a buyer whose mandate names sandbox businesses by id', () => {
  /** A second test seller the sandbox lists beside Test Seller One. */
  const tinderbrook = {
    businessId: `sandbox-${'c0'.repeat(20)}`,
    name: 'Tinderbrook Compute (test business)',
    offers: [toWire({ ...testPing, supplier: `sandbox-${'c0'.repeat(20)}` })],
  }
  const sellers = [...testSellersList, tinderbrook]

  it('lists every supplier the mandate in force names, though the folder reaches none of them', async () => {
    const named = [SELLER, tinderbrook.businessId, 'sandbox-elsewhere']
    const made = await folderWithAgent('sandbox-buyer', {
      suppliers: named,
      categories: ['service'],
    })
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-suppliers-'))
    const text = await made.store.read('agent')
    if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
    const answer = await mcpAgent(dir, { fetch: avow(sellers).fetch }).call('authority', {})
    expect(answer.isError).toBe(false)
    expect(answer.text).not.toContain('names no supplier')
    expect(answer.text).toContain(
      `Its mandate lets it commit only with "Test Seller One" (test business, ${SELLER}), "Tinderbrook Compute" (test business, ${tinderbrook.businessId}) and sandbox business sandbox-elsewhere.`,
    )
    expect(answer.text).toContain(BUSINESS_NAME_WORDS)
    expect(answer.text).not.toMatch(/\bverified\b/)
    expect(answer.structured.suppliers).toEqual([
      {
        id: SELLER,
        name: 'Test Seller One (test business)',
        testBusiness: true,
        label: 'test business',
        url: null,
      },
      {
        id: tinderbrook.businessId,
        name: 'Tinderbrook Compute (test business)',
        testBusiness: true,
        label: 'test business',
        url: null,
      },
      {
        id: 'sandbox-elsewhere',
        name: null,
        testBusiness: false,
        label: 'sandbox business, not verified',
        url: null,
      },
    ])
  })

  it('names a supplier that is no test seller by the name Avow serves, as not verified', async () => {
    const named = [SELLER, 'sandbox-hillside', 'sandbox-nameless', 'sandbox-swapped']
    const made = await folderWithAgent('sandbox-buyer', {
      suppliers: named,
      categories: ['service'],
    })
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-suppliers-'))
    const text = await made.store.read('agent')
    if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
    const base = avow(sellers)
    const asked: string[] = []
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      if (path.startsWith('/v1/sandbox/suppliers/')) asked.push(path)
      const profile = { account: LOCK, payee: LOCK, signingKey: LOCK }
      if (path === SANDBOX_PATHS.supplier('sandbox-hillside')) {
        const name = 'Hillside GPU (test business)'
        return json({ businessId: 'sandbox-hillside', ...profile, name })
      }
      if (path === SANDBOX_PATHS.supplier('sandbox-nameless')) {
        return json({ businessId: 'sandbox-nameless', ...profile, nameHeldBack: true })
      }
      // An answer about another business names nobody here.
      if (path === SANDBOX_PATHS.supplier('sandbox-swapped')) {
        return json({ businessId: 'sandbox-hillside', ...profile, name: 'Someone else' })
      }
      return base.fetch(input, init)
    }) as typeof globalThis.fetch
    const answer = await mcpAgent(dir, { fetch }).call('authority', {})
    // The name is the business's own words, so the label after the quotes is what says what it is.
    expect(answer.text).toContain(
      `"Test Seller One" (test business, ${SELLER}), "Hillside GPU (test business)" (sandbox business, not verified, sandbox-hillside), sandbox business sandbox-nameless and sandbox business sandbox-swapped.`,
    )
    expect(answer.text.split(BUSINESS_NAME_WORDS)).toHaveLength(2)
    expect(answer.structured.suppliers).toEqual([
      {
        id: SELLER,
        name: 'Test Seller One (test business)',
        testBusiness: true,
        label: 'test business',
        url: null,
      },
      {
        id: 'sandbox-hillside',
        name: 'Hillside GPU (test business)',
        testBusiness: false,
        label: 'sandbox business, not verified',
        url: null,
      },
      {
        id: 'sandbox-nameless',
        name: null,
        testBusiness: false,
        label: 'sandbox business, not verified',
        url: null,
      },
      {
        id: 'sandbox-swapped',
        name: null,
        testBusiness: false,
        label: 'sandbox business, not verified',
        url: null,
      },
    ])
    // A test seller goes by the sandbox's own list, so nothing asks for its name.
    expect(asked).not.toContain(SANDBOX_PATHS.supplier(SELLER))
  })

  it('names them by id, and says so, when the list of test sellers can not be read', async () => {
    const made = await folderWithAgent('sandbox-buyer', {
      suppliers: [SELLER],
      categories: ['service'],
    })
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-suppliers-'))
    const text = await made.store.read('agent')
    if (text !== null) await fileStore(join(dir, SANDBOX_DIR)).write('agent', text)
    const answer = await mcpAgent(dir, { fetch: avow([{ businessId: 1 }]).fetch }).call(
      'authority',
      {},
    )
    expect(answer.text).toContain(
      `Its mandate lets it commit only with sandbox business ${SELLER}.`,
    )
    expect(answer.text).toContain(TEST_SELLERS_UNREAD)
    expect(answer.structured.suppliers).toEqual([
      {
        id: SELLER,
        name: null,
        testBusiness: false,
        label: 'sandbox business, not verified, and it may be a test business',
        url: null,
      },
    ])
  })
})
