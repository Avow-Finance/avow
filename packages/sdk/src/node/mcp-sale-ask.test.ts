import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SERVICE_CATEGORY } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import type { SaleAskOutcome } from '../sandbox/services.js'
import { loadAgentItem, saveAgentItem } from '../sandbox/store.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { testPing } from '../test/test-sellers.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * What the selling agent's services answer, set by each test: one new order waits, and asking
 * about its sale comes back with whether the ask was sent by that call.
 */
const services = vi.hoisted(() => ({ outcome: null as SaleAskOutcome | null }))
const ORDER = 'ab'.repeat(16)
const ID = 'ef'.repeat(16)

vi.mock('../sandbox/services.js', async (original) => {
  const real = await original<typeof import('../sandbox/services.js')>()
  return {
    ...real,
    sandboxServices: async () => ({
      inbox: async () => [{ orderId: ORDER, status: 'requested' }],
      askToApproveSale: async () => services.outcome,
    }),
  }
})

const { mcpAgent } = await import('./mcp.js')
const { approvalOpener } = await import('./open-approval.js')

/** A sale request as Avow answers one, as far as the answer reads it. */
const asked = {
  request: {
    id: ID,
    kind: 'sale',
    status: { state: 'waiting' },
    requestedAt: 1_800_000_000n,
    expiresAt: 1_800_086_400n,
    terms: {
      signingKey: `0x${'11'.repeat(20)}`,
      buyer: 'sandbox-buyer',
      units: 1,
      offer: testPing,
    },
  },
  link: `https://console-testnet.avow.finance/#sign-${ID}`,
}

async function sellingFolder() {
  const made = await folderWithAgent('sandbox-seller', {
    sells: true,
    suppliers: ['sandbox-buyer'],
    categories: [SERVICE_CATEGORY],
  })
  const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-sale-ask-'))
  const store = fileStore(join(dir, SANDBOX_DIR))
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('no agent')
  await saveAgentItem(store, item)
  return dir
}

function recordingOpener() {
  const launched: (readonly string[])[] = []
  const opener = approvalOpener({
    place: () => ({ platform: 'darwin', env: {}, client: 'claude-code' }),
    launch: async (_command, args) => {
      launched.push(args)
      return true
    },
  })
  return { opener, launched }
}

describe("request_sale_approval's page", () => {
  it('opens only when the call sent the ask', async () => {
    // A sale already waiting on a person, which this call found and didn't send, opens nothing.
    services.outcome = { ok: true, asked: asked as never, askedNow: false }
    const waited = recordingOpener()
    const found = await mcpAgent(await sellingFolder(), { opener: waited.opener }).call(
      'request_sale_approval',
      { order: ORDER },
    )
    expect(found.structured).toMatchObject({ asked: true, opened: false })
    expect(found.text.split('\n\n')[0]).toContain('Send your person this link')
    expect(waited.launched).toEqual([])

    // An ask this call sent opens its page once.
    services.outcome = { ok: true, asked: asked as never, askedNow: true }
    const fresh = recordingOpener()
    const sent = await mcpAgent(await sellingFolder(), { opener: fresh.opener }).call(
      'request_sale_approval',
      { order: ORDER },
    )
    expect(sent.structured).toMatchObject({ asked: true, opened: true })
    expect(fresh.launched).toEqual([[asked.link]])
  })
})
