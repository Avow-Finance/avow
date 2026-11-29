import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK, supplier } from '../test/sandbox-business.js'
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

function avow() {
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request) => {
    const path = new URL(String(input)).pathname
    paths.push(path)
    if (path === '/config.json') return json(wire(deployment))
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
      })
      expect(answer.text).toMatch(/Choose one of these suppliers and ask again/)
      expect(answer.text).toMatch(/Nothing was booked/)
      expect(answer.text).not.toMatch(/your person/)
    }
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
    expect(answer.text).toMatch(`It may book with ${supplier.id}, ${other.id} only.`)
    expect(answer.text).not.toMatch(/a-unnamed-gpu/)
    expect(answer.structured.suppliers).toEqual([
      expect.objectContaining({ id: supplier.id }),
      expect.objectContaining({ id: other.id }),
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
