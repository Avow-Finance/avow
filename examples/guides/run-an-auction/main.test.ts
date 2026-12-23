import type { AuctionDraft } from '@avow-finance/sdk'
import { offerVersionId } from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { h100, hash } from '../test/offers.js'
import { quickWaits, runScript } from '../test/run.js'

const NOTICE = hash('ab')
const sdk = vi.hoisted(() => ({
  published: [] as unknown[],
  auctions: [] as unknown[],
  outcome: null as unknown,
  earlier: [] as unknown[],
}))
vi.mock('@avow-finance/sdk', async (original) => ({
  ...(await original<typeof import('@avow-finance/sdk')>()),
  sandboxServices: async () => ({ published: async () => sdk.published }),
  sandboxAuctions: async () => ({
    postAuction: async (auction: AuctionDraft) => {
      sdk.auctions.push(auction)
      const closesAt = BigInt(Math.floor(Date.now() / 1000)) - 1n
      return { noticeHash: NOTICE, notice: { notice: { message: { closesAt } } } }
    },
    // Avow's clock can run behind, so its first answers may still say bidding or awarding.
    outcome: async () => sdk.earlier.shift() ?? sdk.outcome,
  }),
}))

beforeEach(() => {
  sdk.published = [h100]
  sdk.auctions.length = 0
  sdk.earlier.length = 0
})

describe('the run an auction guide', () => {
  it('auctions three units of the offer the folder publishes and prints the award', async () => {
    sdk.outcome = {
      state: 'awarded',
      award: { message: { buyer: 'sandbox-buyer', quantity: 3, unitPrice: 2_500_000n } },
      winner: { total: 7_500_000n },
    }
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toBeNull()
    expect(sdk.auctions).toEqual([
      { offer: offerVersionId(h100), units: 3, floor: h100.unitPrice, openFor: 600n },
    ])
    expect(ran.lines).toEqual([
      `Posted auction ${NOTICE} of 3 Test H100 hour, floor $2.20.`,
      `Hand the digest to each buyer, whose agent bids with: bid ${NOTICE} --price <dollars>`,
      expect.stringMatching(/^Bidding closes at \d{4}-/),
      'The award went to sandbox-buyer, a sandbox business no check has verified, for 3 units at $2.50 each, $7.50 in all.',
      'The winner has ten minutes to order. Keep npx avow-sandbox listen running to accept it.',
    ])
    expect(ran.exitCode).toBe(0)
  })

  it('posts nothing from a folder that publishes no service, and says how to publish one', async () => {
    sdk.published = []
    const ran = await runScript(() => import('./main.js'))
    expect(ran.threw).toContain('npx avow-sandbox sell setup')
    expect(sdk.auctions).toEqual([])
    expect(ran.exitCode).toBe(1)
  })

  it("keeps reading while Avow's clock still says bidding or awarding, up to two minutes past the close", async () => {
    sdk.earlier.push({ state: 'bidding', bidding: 'open' }, { state: 'awarding' })
    sdk.outcome = {
      state: 'awarded',
      award: { message: { buyer: 'sandbox-buyer', quantity: 3, unitPrice: 2_500_000n } },
      winner: { total: 7_500_000n },
    }
    const read = quickWaits()
    const awarded = await runScript(() => import('./main.js')).finally(read.restore)
    expect(awarded.lines.at(-2)).toMatch(/^The award went to sandbox-buyer/)
    expect(awarded.exitCode).toBe(0)
    sdk.outcome = { state: 'awarding' }
    const late = quickWaits({ secondsEachRead: 30 })
    const stopped = await runScript(() => import('./main.js')).finally(late.restore)
    expect(stopped.lines.at(-1)).toBe(
      `Avow still read the auction as awarding two minutes after its close, so no award was read. Read it again with npx avow-sandbox auction ${NOTICE}`,
    )
    expect(stopped.exitCode).toBe(1)
  })

  it('exits with 1 when the auction ends with no award', async () => {
    sdk.outcome = { state: 'unawarded', award: null, winner: null }
    const ran = await runScript(() => import('./main.js'))
    expect(ran.lines.at(-1)).toBe('The auction ended unawarded with no award.')
    expect(ran.exitCode).toBe(1)
  })
})
