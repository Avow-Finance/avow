import type { TenderDraft } from '@avow-finance/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_KEY, hash, TINDERBROOK } from '../test/offers.js'
import { runScript } from '../test/run.js'

const SELLER_ONE = `sandbox-${'1b'.repeat(20)}`
const NOTICE = hash('ab')

/** The auction calls this script makes, in order, and what each answers. */
const sdk = vi.hoisted(() => ({
  calls: [] as string[],
  tenders: [] as unknown[],
  outcome: null as unknown,
  ordered: 'accepted',
}))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  sandboxTestSellers: async () => ({
    listed: true,
    sellers: [
      { businessId: SELLER_ONE, name: 'Test Seller One (test business)', offers: [] },
      { businessId: TINDERBROOK, name: 'Tinderbrook Compute (test business)', offers: [] },
    ],
  }),
  sandboxAuctions: async () => ({
    postTender: async (tender: TenderDraft) => {
      sdk.calls.push('postTender')
      sdk.tenders.push(tender)
      // Bidding closed a moment ago, so the script reads the outcome at once.
      const closesAt = BigInt(Math.floor(Date.now() / 1000)) - 1n
      return { noticeHash: NOTICE, notice: { notice: { message: { closesAt } } } }
    },
    outcome: async () => {
      sdk.calls.push('outcome')
      return sdk.outcome
    },
    orderAward: async () => {
      sdk.calls.push('orderAward')
      return { orderId: 'f'.repeat(32), order: { status: sdk.ordered }, agentKey: AGENT_KEY }
    },
  }),
}))

const awarded = {
  state: 'awarded',
  award: { message: { supplier: SELLER_ONE, quantity: 192 } },
  winner: { total: 364_800_000n },
}

beforeEach(() => {
  sdk.calls.length = 0
  sdk.tenders.length = 0
  sdk.ordered = 'accepted'
})

describe('the run a tender guide', () => {
  it('invites the test sellers, reads the award after the close and orders under it', async () => {
    sdk.outcome = awarded
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.tenders).toEqual([
      {
        item: 'Test H100 tender hour',
        quantity: 192,
        deliverBy: expect.any(BigInt),
        suppliers: [SELLER_ONE, TINDERBROOK],
        openFor: 300n,
      },
    ])
    expect(sdk.calls).toEqual(['postTender', 'outcome', 'orderAward'])
    expect(ran.lines).toEqual([
      `Posted tender ${NOTICE}, inviting ${SELLER_ONE}, ${TINDERBROOK}.`,
      expect.stringMatching(/^Bidding closes at \d{4}-/),
      `The award went to ${SELLER_ONE}, 192 units for $364.80.`,
      `Ordered under the award as ${'f'.repeat(32)}, which stands accepted.`,
      expect.stringMatching(/^Your person stops new commitments at https:\/\//),
    ])
    expect(ran.exitCode).toBe(0)
  })

  it('orders nothing when the tender ends with no award, and exits with 1', async () => {
    sdk.outcome = { state: 'unawarded', award: null, winner: null }
    const ran = await runScript(() => import('./main.js'))
    expect(sdk.calls).toEqual(['postTender', 'outcome'])
    expect(ran.lines.at(-1)).toBe('The tender ended unawarded with no award to order under.')
    expect(ran.exitCode).toBe(1)
  })
})
