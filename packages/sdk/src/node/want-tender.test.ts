import { dollars } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { describe, expect, it, vi } from 'vitest'
import type { AuctionOutcome } from '../sandbox/auction-reading.js'
import type { AwardOrdered } from '../sandbox/auctions.js'
import type { SandboxServices, WantTenderStarted } from '../sandbox/services.js'
import { memoryStore } from '../sandbox/store.js'
import type { Want } from '../sandbox/want.js'
import { type KeptWantTender, loadWantTender, saveWantTender } from '../sandbox/want-tender.js'
import { AWARD_APPROVES_NOTHING, AWARD_COMMANDS } from './auction-words.js'
import { sandboxBusiness } from './business-words.js'
import type { ToolAnswer } from './tool-answer.js'
import {
  TENDER_AFTER_SETUP,
  TENDER_NEEDS_MANDATE,
  tenderEndLines,
  tenderPostedLines,
  wantTenderTool,
  withTenderDeferred,
} from './want-tender.js'

const NOW = BigInt(Math.floor(Date.now() / 1000))
const DELIVER_BY = NOW + 2n * 86_400n
const NOTICE = `0x${'ab'.repeat(32)}` as Hex
const ONE = `sandbox-${'a1'.repeat(20)}`
const TWO = `sandbox-${'b2'.repeat(20)}`

const args = {
  what: 'H100 hour',
  quantity: 192,
  deliver_by: new Date(Number(DELIVER_BY) * 1000).toISOString().replace('.000Z', 'Z'),
  max_total: 400,
  seller: 'nobody named',
  asked_in_words: '192 H100 hours',
}

const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: DELIVER_BY,
  maxTotal: dollars(400),
  offsetMinutes: 0,
  words: '192 H100 hours',
}

const tender: KeptWantTender = {
  want,
  noticeHash: NOTICE,
  item: 'Test H100 tender hour',
  startedAt: NOW,
  closesAt: NOW + 300n,
  invited: [
    { businessId: ONE, name: 'Test Seller One (test business)', testBusiness: true },
    { businessId: TWO, name: 'Tinderbrook Compute (test business)', testBusiness: true },
  ],
}

const answer = (text: string, structured: ToolAnswer['structured'] = {}): ToolAnswer => ({
  text,
  structured,
  isError: false,
})

/** The tool over a memory folder, posting `posted` and reading `reads` in turn. */
function tool(o: {
  posted?: WantTenderStarted | null
  reads?: AuctionOutcome[]
  order?: ToolAnswer
  pendingSetup?: boolean
}) {
  const store = memoryStore()
  const tenderForWant = vi.fn(async (_w: Want) => o.posted ?? null)
  const book = vi.fn(async () => answer('Booked at the listed price.', { status: 'booked' }))
  const orderAward = vi.fn(
    async () => o.order ?? answer('Ordered.', { status: 'booked', orderStatus: 'accepted' }),
  )
  const reads = [...(o.reads ?? [])]
  const raw = wantTenderTool({
    store,
    clock: () => NOW,
    services: async () => ({ tenderForWant }) as unknown as SandboxServices,
    outcome: async () => {
      const next = reads.shift()
      if (!next) throw new Error('read too often')
      return next
    },
    orderAward,
    pendingSetup: async () => o.pendingSetup ?? false,
    book,
    testBusinesses: async () =>
      new Map([
        [ONE, 'Test Seller One (test business)'],
        [TWO, 'Tinderbrook Compute (test business)'],
      ]),
    pollEvery: 1,
  })
  // Every call here but the one beside a setup answers itself, so the tests read it as an answer.
  const t = {
    call: async (a: Record<string, unknown>, connected: boolean) =>
      (await raw.call(a, connected)) as ToolAnswer | null,
  }
  return { t, store, tenderForWant, book, orderAward }
}

describe("want's tender", () => {
  it('runs no tender and starts no setup for an agent with no business', async () => {
    const { t, tenderForWant, book } = tool({})
    await expect(t.call({ ...args, tender: true }, false)).rejects.toThrow(TENDER_NEEDS_MANDATE)
    expect(tenderForWant).not.toHaveBeenCalled()
    expect(book).not.toHaveBeenCalled()
  })

  it('leaves every want that asks for no tender to book as it always has', async () => {
    const { t, tenderForWant } = tool({})
    expect(await t.call(args, true)).toBeNull()
    expect(await t.call(args, false)).toBeNull()
    expect(tenderForWant).not.toHaveBeenCalled()
  })

  it('holds the quantity to the words before anything is posted', async () => {
    const { t, tenderForWant } = tool({})
    const told = await t.call(
      { ...args, tender: true, seller: 'nobody named', asked_in_words: '8 H100s' },
      true,
    )
    expect(told?.structured.status).toBe('restate')
    expect(tenderForWant).not.toHaveBeenCalled()
  })

  it('posts and answers at once, naming each seller a test business and who reads a bid', async () => {
    const { t } = tool({ posted: { tender, carried: false } })
    const told = await t.call({ ...args, tender: true }, true)
    expect(told?.structured).toMatchObject({
      status: 'tendering',
      tender: { notice: NOTICE, ceiling: 400, item: 'Test H100 tender hour' },
    })
    expect(told?.text).toContain('"Test Seller One" (test business')
    expect(told?.text).toContain('"Tinderbrook Compute" (test business')
    expect(told?.text).toContain('Avow holds every sealed bid itself and can read it')
    expect(told?.text).toContain('Nothing is reserved yet.')
    expect(told?.text).toContain('Call want with wait_seconds and no other arguments')
    expect(told?.text).not.toMatch(/verified (seller|supplier)|guarantee|bond/)
  })

  it('books or bargains for the best fit as it would when fewer than two sellers pass', async () => {
    const { t, book } = tool({ posted: null })
    const told = await t.call({ ...args, tender: true }, true)
    expect(book).toHaveBeenCalledOnce()
    expect(told?.text).toMatch(
      /^Fewer than two sellers' tender offers for this item passed your mandate check.*books or bargains for the best fit as it would without a tender/,
    )
    expect(told?.structured).toMatchObject({ status: 'booked', tender: null })
  })

  it('says the tender still takes bids while the wait runs out before the close', async () => {
    const { t, store, orderAward } = tool({ reads: [{ state: 'bidding', bidding: 'open' }] })
    await saveWantTender(store, tender)
    const told = await t.call({}, true)
    expect(told?.structured.status).toBe('tendering')
    expect(told?.text).toContain('nothing is shown or reserved before then')
    expect(orderAward).not.toHaveBeenCalled()
  })

  it('orders under the award, through order_award, and forgets the tender once booked', async () => {
    const reads = [{ state: 'awarded', forYou: {} } as unknown as AuctionOutcome]
    const { t, store, orderAward } = tool({ reads })
    await saveWantTender(store, tender)
    const told = await t.call({ wait_seconds: 1 }, true)
    expect(orderAward).toHaveBeenCalledWith(NOTICE)
    expect(told?.structured).toMatchObject({ status: 'booked', tender: NOTICE })
    expect(await loadWantTender(store)).toBeNull()
  })

  it('keeps the tender while the order under the award funded nothing, for the fallback', async () => {
    const reads = [{ state: 'awarded', forYou: {} } as unknown as AuctionOutcome]
    const { t, store } = tool({
      reads,
      order: answer('Ended.', { status: 'ended', orderStatus: 'closed' }),
    })
    await saveWantTender(store, tender)
    // The same want carries the kept tender on, and posts nothing new.
    await t.call({ ...args, tender: true }, true)
    expect(await loadWantTender(store)).toEqual(tender)
  })

  it('says nothing was reserved when no bid could be awarded, and forgets the tender', async () => {
    const { t, store, orderAward } = tool({ reads: [{ state: 'unawarded' } as AuctionOutcome] })
    await saveWantTender(store, tender)
    const told = await t.call({}, true)
    expect(told?.structured.status).toBe('tender_unawarded')
    expect(told?.text).toContain('each bid was over your person')
    expect(told?.text).toContain('Nothing was ordered or reserved.')
    expect(told?.text).toContain('An award approves nothing')
    expect(orderAward).not.toHaveBeenCalled()
    expect(await loadWantTender(store)).toBeNull()
  })

  it('says a tender carried on from an earlier call was posted already', () => {
    expect(tenderPostedLines({ tender, carried: true })[0]).toMatch(
      /^This folder already posted a tender for this want/,
    )
  })
})

const SEALED = /Avow holds every sealed bid itself and can read it/

describe("what a want's tender says", () => {
  it('says an award approves nothing and who can read a bid, in every kind of answer', async () => {
    const posted = tool({ posted: { tender, carried: false } })
    const waiting = tool({ reads: [{ state: 'bidding', bidding: 'open' }] })
    await saveWantTender(waiting.store, tender)
    const answers = [
      await posted.t.call({ ...args, tender: true }, true),
      await waiting.t.call({}, true),
    ]
    for (const state of ['unawarded', 'lapsed'] as const) {
      const ended = tool({ reads: [{ state } as AuctionOutcome] })
      await saveWantTender(ended.store, tender)
      answers.push(await ended.t.call({}, true))
    }
    const ordered = tool({ reads: [{ state: 'awarded', forYou: {} } as unknown as AuctionOutcome] })
    await saveWantTender(ordered.store, tender)
    answers.push(await ordered.t.call({}, true))
    expect(answers.map((a) => a?.structured.status)).toEqual([
      'tendering',
      'tendering',
      'tender_unawarded',
      'tender_lapsed',
      'booked',
    ])
    for (const a of answers) {
      expect(a?.text).toMatch(SEALED)
      // The order's own answer, from order_award, says it of the award already.
      if (a?.structured.status !== 'booked') expect(a?.text).toContain(AWARD_APPROVES_NOTHING)
    }
  })

  it('says both of an order under the award, as the command prints it', () => {
    const ordered = {
      noticeHash: NOTICE,
      orderId: 'order-1',
      outcome: null,
      order: { status: 'closed' },
      version: { item: { name: 'Test H100 tender hour' } },
      award: { message: { round: 0, quantity: 192, unitPrice: dollars(2), supplier: ONE } },
    } as unknown as AwardOrdered
    const lines = tenderEndLines(
      tender,
      { kind: 'ordered', ordered },
      NOW,
      sandboxBusiness,
      AWARD_COMMANDS,
      '',
    ).join(' ')
    expect(lines).toContain(AWARD_APPROVES_NOTHING)
    expect(lines).toMatch(SEALED)
  })
})

describe("want's tender beside a setup", () => {
  it("leaves a want kept for an approved setup to book that setup's own booking", async () => {
    const { t, store, tenderForWant, orderAward } = tool({ pendingSetup: true })
    await saveWantTender(store, tender)
    expect(await t.call({ ...args, tender: true }, true)).toEqual({ deferred: TENDER_AFTER_SETUP })
    expect(await t.call({}, true)).toBeNull()
    expect(await t.call(args, true)).toBeNull()
    // The setup's answer then leads with why no tender ran.
    const told = withTenderDeferred({
      text: 'Booked.',
      structured: { status: 'booked' },
      isError: false,
    })
    expect(told.text).toBe(`${TENDER_AFTER_SETUP} Booked.`)
    expect(told.structured).toEqual({ status: 'booked', tender: 'deferred' })
    expect(tenderForWant).not.toHaveBeenCalled()
    expect(orderAward).not.toHaveBeenCalled()
  })
})

describe('a tender still posting when the agent last stopped', () => {
  it('asks for the same want to finish it, and finishes it through tenderForWant', async () => {
    const { t, store, tenderForWant } = tool({ posted: { tender, carried: true } })
    const { noticeHash: _, closesAt: __, ...posting } = tender
    await saveWantTender(store, posting)
    await expect(t.call({}, true)).rejects.toThrow('was being posted when this agent last stopped')
    const told = await t.call(args, true)
    expect(tenderForWant).toHaveBeenCalledOnce()
    expect(told?.text).toContain('This folder already posted a tender for this want')
  })
})
