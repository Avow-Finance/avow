import type { TenderDraft } from '@avow-finance/sdk'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_KEY, hash, TINDERBROOK } from '../test/offers.js'
import { quickWaits, runScript } from '../test/run.js'

const SELLER_ONE = `sandbox-${'1b'.repeat(20)}`
const NOTICE = hash('ab')

/** The auction calls this script makes, in order, and what each answers. */
const sdk = vi.hoisted(() => ({
  calls: [] as string[],
  tenders: [] as unknown[],
  outcome: null as unknown,
  earlier: [] as unknown[],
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
      // Avow's clock can run behind, so its first answers may still say bidding or awarding.
      return sdk.earlier.shift() ?? sdk.outcome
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
  sdk.earlier.length = 0
  sdk.ordered = 'accepted'
})

describe('the run a tender guide', () => {
  it('invites the test sellers, reads the award after the close and orders under it', {
    timeout: 20_000,
  }, async () => {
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
      `Posted tender ${NOTICE}, inviting Test Seller One (test business) and Tinderbrook Compute (test business).`,
      expect.stringMatching(/^Bidding closes at \d{4}-/),
      'The award went to Test Seller One (test business), 192 units for $364.80.',
      `Ordered under the award as ${'f'.repeat(32)}, which stands accepted.`,
      expect.stringMatching(/^Your person stops new commitments at https:\/\//),
    ])
    expect(ran.exitCode).toBe(0)
  })

  it("keeps reading while Avow's clock still says bidding or awarding, then orders", async () => {
    sdk.earlier.push({ state: 'bidding', bidding: 'open' }, { state: 'awarding' })
    sdk.outcome = awarded
    const waits = quickWaits()
    const ran = await runScript(() => import('./main.js')).finally(waits.restore)
    expect(sdk.calls).toEqual(['postTender', 'outcome', 'outcome', 'outcome', 'orderAward'])
    expect(ran.lines).toContain(
      'The award went to Test Seller One (test business), 192 units for $364.80.',
    )
    expect(ran.exitCode).toBe(0)
  })

  it('stops two minutes past the close with no award read, orders nothing and says how to read it', async () => {
    sdk.outcome = { state: 'bidding', bidding: 'open' }
    // Each read of the clock is half a minute on, so the bound comes after a few reads.
    const waits = quickWaits({ secondsEachRead: 30 })
    const ran = await runScript(() => import('./main.js')).finally(waits.restore)
    expect(sdk.calls).not.toContain('orderAward')
    expect(sdk.calls.filter((c) => c === 'outcome').length).toBeGreaterThan(1)
    expect(ran.lines.at(-1)).toBe(
      `Avow still read the tender as bidding two minutes after its close, so no award was read and nothing was ordered. Read it again with npx avow-sandbox tender ${NOTICE}`,
    )
    expect(ran.exitCode).toBe(1)
  })

  it('orders nothing when the tender ends with no award, and exits with 1', async () => {
    sdk.outcome = { state: 'unawarded', award: null, winner: null }
    const ran = await runScript(() => import('./main.js'))
    expect(sdk.calls).toEqual(['postTender', 'outcome'])
    expect(ran.lines.at(-1)).toBe('The tender ended unawarded with no award to order under.')
    expect(ran.exitCode).toBe(1)
  })
})
