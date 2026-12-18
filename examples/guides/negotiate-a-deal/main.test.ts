import type { Want, WantOutcome } from '@avow-finance/sdk'
import { dollars, serviceOfferQuote } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_KEY, h100 } from '../test/offers.js'
import { runScript } from '../test/run.js'

const sdk = vi.hoisted(() => ({ wants: [] as unknown[], outcome: null as unknown }))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  sandboxServices: async () => ({
    want: async (want: Want) => {
      sdk.wants.push(want)
      return sdk.outcome
    },
  }),
}))

const move = (side: 'buyer' | 'supplier', kind: string, unitPrice: bigint) => ({
  move: { side, kind, unitPrice, quantity: 192, leadTime: h100.rules.leadTime },
})
/** The thread as the guide tells it: an opening at $1.76, a counter at $2.00, and an acceptance. */
const thread = {
  base: h100,
  moves: [
    move('buyer', 'propose', 1_760_000n),
    move('supplier', 'counter', 2_000_000n),
    move('buyer', 'accept', 2_000_000n),
  ],
}
const bargained = (outcome: object) =>
  ({
    kind: 'bargained',
    choice: {
      kind: 'bargain',
      agentKey: AGENT_KEY,
      candidate: {
        version: h100,
        supplier: { name: 'Tinderbrook Compute (test business)' },
        quote: serviceOfferQuote(h100, 192),
      },
    },
    outcome,
  }) as unknown as WantOutcome

beforeEach(() => {
  sdk.wants.length = 0
})

describe('the negotiate a price guide', () => {
  it("bargains within the guide's budget and prints the ask, every move and the acceptance", async () => {
    sdk.outcome = bargained({ ok: true, order: { status: 'accepted', thread } })
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.wants).toEqual([
      { what: 'H100 hour', quantity: 192, deliverBy: expect.any(BigInt), maxTotal: dollars(400) },
    ])
    expect(ran.lines).toEqual([
      'Tinderbrook Compute (test business) asked $422.40.',
      'The buyer made a propose move, $337.92 in all.',
      'The supplier made a counter move, $384 in all.',
      'The buyer made a accept move, $384 in all.',
      'The seller accepted on your lock, so the commitment stands.',
      expect.stringMatching(/^Your person stops new commitments at https:\/\//),
    ])
    expect(ran.exitCode).toBe(0)
  })

  it('exits with 1 when the thread ends with nothing committed, or nothing was bargained', async () => {
    sdk.outcome = bargained({
      ok: false,
      turn: null,
      reason: 'order.expired',
      order: { status: 'closed', thread: { base: h100, moves: thread.moves.slice(0, 1) } },
    })
    const ended = await runScript(() => import('./main.js'))
    expect(ended.lines.at(-1)).toBe(
      'The thread stands closed with nothing committed (order.expired).',
    )
    expect(ended.exitCode).toBe(1)
    sdk.outcome = { kind: 'no_fit', listed: true, testSellers: true }
    const none = await runScript(() => import('./main.js'))
    expect(none.lines).toEqual(['No bargain was made (no_fit).'])
    expect(none.exitCode).toBe(1)
  })
})
