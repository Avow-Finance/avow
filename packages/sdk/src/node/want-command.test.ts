import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SERVICE_CATEGORY } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import type { SetUpOptions } from '../sandbox/setup-request.js'
import { loadAgentItem } from '../sandbox/store.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { avow, BUYER, h100, TINDERBROOK } from '../test/want-setup-avow.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { readSharedOffer } from './services.js'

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
    getCode: async () => '0x6080',
  }),
}))

/** What the person's approval does in this test, run once the setup has been asked for. */
const person = vi.hoisted(() => ({ approves: async (): Promise<void> => {} }))

// The setup is asked for through the SDK's own path, and then the person's approval stands in for
// Avow carrying it out: the agent's authority lands in the folder and the setup reads as active.
vi.mock('../sandbox/setup-request.js', async (original) => {
  const real = await original<typeof import('../sandbox/setup-request.js')>()
  return {
    ...real,
    setUpAvow: async (o: SetUpOptions) => {
      const asked = new AbortController()
      await real
        .setUpAvow({
          ...o,
          signal: asked.signal,
          onEvent: (event) => {
            o.onEvent?.(event)
            if (event.type === 'asked') asked.abort(new Error('asked'))
          },
        })
        .catch((error: unknown) => {
          if (!asked.signal.aborted) throw error
        })
      await person.approves()
      o.onEvent?.({ type: 'executing' })
      o.onEvent?.({ type: 'active', businessId: BUYER })
      const item = o.store ? await loadAgentItem(o.store) : null
      if (!item) throw new Error('the approval put the agent in the folder')
      return item
    },
  }
})

const { runWant } = await import('./want-command.js')

/** Two days from now, as a person in Japan writes the time, with its offset. */
const by = () =>
  `${new Date(Date.now() + 48 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`

describe('avow-sandbox want from a folder with no agent', () => {
  it('funds exactly the one booking the setup approved, with its approval, and sends no fresh order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-command-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const fake = avow()
    const out: string[] = []
    const err: string[] = []

    person.approves = async () => {
      // Nothing is ordered while the setup waits for the person.
      expect(fake.orders).toEqual([])
      const kept = await loadPendingWant(store)
      expect(kept?.booked?.quantity).toBe(192)
      const terms = fake.asks[0]?.terms as Record<string, unknown>
      const proposed = terms.booking as Record<string, string>
      const made = await folderWithAgent(BUYER, {
        suppliers: [TINDERBROOK],
        categories: [SERVICE_CATEGORY],
      })
      const item = await loadAgentItem(made.store)
      if (!item) throw new Error('the folder holds an agent')
      fake.useMandate(item.mandateHash)
      // The page signed the booking's approval, which Avow serves once the setup is active.
      fake.useBooking({
        type: 'HumanApproval',
        schemaVersion: '1',
        chainId: deployment.chainId,
        lock: LOCK,
        message: {
          mandateHash: item.mandateHash,
          commitmentId: proposed.commitmentId,
          termsHash: proposed.termsHash,
          supplier: TINDERBROOK,
          payee: proposed.payee,
          amount: '192000000',
          nonce: BigInt(`0x${'ab'.repeat(16)}`).toString(),
          expiry: String(Math.floor(Date.now() / 1000) + 600),
        },
        signature: `0x${'00'.repeat(65)}`,
      })
      await store.write('agent', (await made.store.read('agent')) as string)
    }

    const ok = await runWant(
      [
        '--what',
        'H100 hour',
        '--quantity',
        '192',
        '--by',
        by(),
        '--max-total',
        '400',
        '--business',
        'Zushi Labs',
        '--country',
        'JP',
      ],
      {
        store,
        fetch: fake.fetch,
        pollEvery: 20,
        signal: new AbortController().signal,
        out: (text) => out.push(text),
        err: (text) => err.push(text),
      },
    )
    const said = out.join('\n')

    // The fit is fixed-price, so the person hears the same six sentences the MCP server relays, and
    // never that they can change the limits of a setup that approves one booking.
    expect(said).toContain('Send your person the next six sentences as they are')
    expect(said).toMatch(
      /One approval with a new passkey sets up "Zushi Labs" [^\n]+\n {2}Then it books 192 H100 hours for \$384 in total [^\n]+ so it makes this one booking and no other\./,
    )
    expect(said).toMatch(/Approve it by .+, since the booking lapses after that/)
    expect(said).toContain('approves the setup and this one booking with it')
    expect(said).not.toMatch(/change any limit|a day/)

    // Exactly the booking the person approved is ordered, once, under its fixed id and salt, with
    // no search for another and no fresh order.
    const terms = fake.asks[0]?.terms as Record<string, unknown>
    const proposed = terms.booking as Record<string, string>
    expect(fake.searches).toHaveLength(0)
    expect(fake.orders).toHaveLength(1)
    expect(readSharedOffer(fake.orders[0]?.offer)).toEqual(h100)
    expect(fake.orders[0]).toMatchObject({
      quantity: 192,
      commitmentId: proposed.commitmentId,
      salt: proposed.salt,
    })
    // This fake lets the order lapse, so the booking reads as not made, in the MCP server's words.
    expect(ok).toBe(false)
    expect(err.join('\n')).toMatch(/^The booking your person approved didn't go through/)
    expect(await loadPendingWant(store)).toBeNull()
  })
})
