import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, SETUP_BUDGET_CATEGORIES, SETUP_BUDGET_WEEK } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { Want } from '../sandbox/want.js'
import {
  loadWantPreference,
  pickWordsProblem,
  saveWantPreference,
  saysForget,
  saysOnlyNow,
} from '../sandbox/want-pick.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { avow, h100 } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
import { wantSetupTool } from './want-setup.js'
import { withTenderPick } from './want-tender.js'
import { readWantWords } from './want-words.js'

const NOW = 1_800_000_000n
const want: Want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: NOW + 2n * 86_400n,
  maxTotal: dollars(400),
}
const by = () =>
  `${new Date(Date.now() + 48 * 3600_000 + 9 * 3600_000).toISOString().slice(0, 19)}+09:00`

describe("a way to pick, held to the person's words", () => {
  it('passes only words that say it', () => {
    for (const words of [
      '192 H100 hours by Friday, just get the cheapest',
      '192 H100 hours, whatever is cheaper, under $400',
      '192 H100 hours at the lowest price',
    ]) {
      expect(pickWordsProblem('cheapest', words)).toBeNull()
    }
    for (const words of [
      '192 H100 hours, whichever is soonest',
      '192 H100 hours as fast as possible, the fastest you can find',
      '192 H100 hours, earliest delivery please',
    ]) {
      expect(pickWordsProblem('soonest', words)).toBeNull()
    }
    expect(
      pickWordsProblem('cheapest', '192 H100 hours by Friday, no more than $400'),
    ).not.toBeNull()
    expect(pickWordsProblem('soonest', '192 H100 hours, just get the cheapest')).not.toBeNull()
    expect(pickWordsProblem('cheapest', undefined)).not.toBeNull()
  })

  it('refuses words that bound, negate, hedge or only mention it, so the person chooses', () => {
    for (const words of [
      '192 H100 hours, not the cheapest',
      '192 H100 hours, I don\u2019t want the cheapest',
      '192 H100 hours, anything but the cheapest',
      '192 H100 hours, cheaper than $400',
      '192 H100 hours, cheap ones',
      '192 H100 hours with the lowest latency',
      '192 H100 hours, show me the cheapest first',
      '192 H100 hours, one of the cheapest',
      '192 H100 hours, the second cheapest',
      '192 H100 hours, the cheapest unless it is late',
      '192 H100 hours, the cheapest or the soonest',
    ]) {
      expect(pickWordsProblem('cheapest', words), words).not.toBeNull()
    }
    for (const words of [
      '192 H100 hours, earlier than Friday',
      '192 H100 hours by Friday at the earliest',
      '192 hours of the fastest GPUs',
      '192 H100 hours sooner than last time',
      '192 H100 hours as soon as Friday',
      '192 H100 hours, no need for the soonest',
    ]) {
      expect(pickWordsProblem('soonest', words), words).not.toBeNull()
    }
    // A limit stated with a no or a not says nothing of the pick beside it.
    expect(
      pickWordsProblem(
        'cheapest',
        "8 H100s for 24 hours, no more than $400, don't spend over $400, the cheapest",
      ),
    ).toBeNull()
    expect(pickWordsProblem('soonest', '192 H100 hours, not later than Friday, asap')).toBeNull()
    expect(pickWordsProblem('soonest', '192 H100 hours, whichever delivers fastest')).toBeNull()
  })

  it('takes the ordinary ways a person says it', () => {
    for (const words of [
      '192 H100 hours, can you get me the cheapest?',
      '192 H100 hours, no rush, just the cheapest',
      '192 H100 hours, whoever is cheaper',
      '192 H100 hours as cheap as you can',
    ]) {
      expect(pickWordsProblem('cheapest', words), words).toBeNull()
    }
    for (const words of [
      '192 H100 hours, whoever can do it fastest',
      '192 H100 hours, whoever is quickest',
      '192 H100 hours as soon as you can',
      '192 H100 hours, could you get it fastest?',
    ]) {
      expect(pickWordsProblem('soonest', words), words).toBeNull()
    }
    expect(pickWordsProblem('soonest', '192 hours, whoever gets the fastest GPUs')).not.toBeNull()
    expect(pickWordsProblem('soonest', '192 H100 hours, no rush, the soonest')).not.toBeNull()
  })

  it('leaves a pick its words never said out of the want, and names it with its refusal', () => {
    const words = '192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400'
    const read = readWantWords({ ...want, pick: 'cheapest' }, words, true)
    if (!read.ok) throw new Error('read')
    expect(read.want).toEqual({ ...want, words })
    expect(read.unsaid).toMatchObject({ pick: 'cheapest' })
    // Even where a want's words are optional, a pick needs them.
    const bare = readWantWords({ ...want, pick: 'soonest' }, undefined, false)
    expect(bare.ok && [bare.want.pick, bare.unsaid?.pick]).toEqual([undefined, 'soonest'])
    // Words that say it carry the pick on.
    const said = readWantWords(
      { ...want, pick: 'cheapest' },
      '192 H100 hours (8 H100s for 24 hours) by Friday, just get the cheapest',
      true,
    )
    expect(said.ok && [said.want.pick, said.unsaid]).toEqual(['cheapest', null])
  })
})

describe('words that forget a way to pick', () => {
  it('say to stop picking that way, and nothing less does', () => {
    for (const words of [
      '192 H100 hours, stop always getting the soonest',
      '192 H100 hours, don\u2019t always get the soonest',
      '192 H100 hours, forget what I said about the soonest',
      "192 H100 hours, I'll choose the seller from now on",
      "192 H100 hours, don't pick the soonest any more",
      '192 H100 hours, I no longer need the soonest',
      '192 H100 hours, forget the cheapest',
      '192 H100 hours, stop picking for me',
      '192 H100 hours, drop my preference',
    ]) {
      expect(saysForget(words), words).toBe(true)
    }
    for (const words of [
      '192 H100 hours by Friday, no more than $400',
      "192 H100 hours, don't forget I want the soonest",
      "192 H100 hours, I don't want to pay any more than $400",
      '192 H100 hours, let me pick',
      // Words that forget or stop something else than the picking.
      '192 H100 hours, forget the $300 limit',
      '192 H100 hours, forget the $300 limit and get the cheapest',
      '192 H100 hours, forget the earliest date I gave',
      '192 H100 hours, no longer by Friday, the soonest',
      "192 H100 hours, they're not always free",
      '192 H100 hours, stop at $400',
      '192 H100 hours, drop the preference for Tokyo',
      "192 H100 hours, I don't need Friday any more",
      undefined,
    ]) {
      expect(saysForget(words), words).toBe(false)
    }
  })
})

describe('words that limit a way to pick to this time', () => {
  it('say it plainly, and a deadline or a standing pick does not', () => {
    for (const words of [
      '192 H100 hours, just this once, the cheapest',
      '192 H100 hours, the cheapest this time',
      '192 H100 hours, this time only the cheapest',
      '192 H100 hours, the cheapest for now',
      '192 H100 hours, today only, the cheapest',
      '192 H100 hours, only for today the cheapest',
      '192 H100 hours, the cheapest, only once',
      '192 H100 hours, the cheapest for this booking',
      '192 H100 hours, the cheapest as a one-off',
      '192 H100 hours, the cheapest for the time being',
    ]) {
      expect(saysOnlyNow(words), words).toBe(true)
      expect(pickWordsProblem('cheapest', words), words).toBeNull()
    }
    for (const words of [
      '192 H100 hours, from now on the cheapest',
      '192 H100 hours, always the cheapest',
      '192 H100 hours by this time tomorrow, always the cheapest',
      '192 H100 hours this time next week, always the cheapest',
      '192 H100 hours delivered today, always the cheapest',
      undefined,
    ]) {
      expect(saysOnlyNow(words), String(words)).toBe(false)
    }
  })
})

describe('keeping a way to pick', () => {
  const business = { business_name: 'Zushi Labs', country: 'JP' }
  const sentence = (words: string) => ({
    what: 'H100 hour',
    quantity: 192,
    deliver_by: by(),
    max_total: 400,
    seller: 'nobody named',
    asked_in_words: words,
    pick: 'cheapest',
    keep_pick: true,
  })

  it('keeps nothing when the words never said it, and keeps it once the want passes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const agent = mcpAgent(dir, { fetch: avow().fetch, pollEvery: 20 })
    const refused = await agent.call(
      'want',
      sentence('192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400'),
    )
    expect(refused.structured).toMatchObject({ status: 'restate', keepPick: 'unsaid' })
    expect(await loadWantPreference(store)).toBeNull()
    const said = sentence(
      '192 H100 hours (8 H100s for 24 hours) by Friday, from now on the cheapest',
    )
    // The words pass, and the want still waits on the person's business name.
    const unnamed = await agent.call('want', said)
    expect(unnamed.structured).toMatchObject({ status: 'needs_business', keepPick: 'not_kept' })
    expect(await loadWantPreference(store)).toBeNull()
    const proposed = await agent.call('want', { ...said, ...business })
    expect(proposed.structured).toMatchObject({ status: 'waiting_for_approval', keepPick: 'kept' })
    expect(proposed.text).toContain('This folder keeps that way to pick')
    expect(await loadWantPreference(store)).toBe('cheapest')
    // The same want again, as a poll gives it, uses nothing new and says nothing of it.
    const again = await agent.call('want', { ...said, ...business })
    expect(again.structured).not.toHaveProperty('unused')
    // Another pick for the same want changes nothing in the setup that waits, and the answer says so.
    const other = await agent.call('want', {
      ...said,
      ...business,
      pick: 'soonest',
      seller: 'nobody named',
      asked_in_words: '192 H100 hours (8 H100s for 24 hours), always the soonest',
    })
    expect(other.structured).toMatchObject({
      status: 'waiting_for_approval',
      unused: ['pick', 'keep_pick'],
    })
    expect(other.text).toContain(
      'neither was used and nothing was kept. To use it, call cancel_setup',
    )
    expect(await loadWantPreference(store)).toBe('cheapest')
  })

  it('keeps nothing when the words limit the pick to this time, and says so', async () => {
    for (const limit of ['just this once', 'this time', 'for now', 'today only']) {
      const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
      const store = fileStore(join(dir, SANDBOX_DIR))
      const fake = avow()
      const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
      const said = {
        ...sentence(`192 H100 hours (8 H100s for 24 hours), ${limit}, the cheapest`),
        ...business,
      }
      const told = await agent.call('want', said)
      expect(told.structured, limit).toMatchObject({
        status: 'waiting_for_approval',
        keepPick: 'this_want_only',
      })
      expect(told.text).toContain('it applies to this want alone')
      expect(await loadWantPreference(store)).toBeNull()
      // Giving the same want again asks for nothing to be kept either.
      expect((await agent.call('want', said)).structured).not.toHaveProperty('unused')
      fake.end()
    }
  })

  it('keeps nothing for a want refused by the unit its offer is sold by', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    const agent = mcpAgent(dir, { fetch: avow().fetch, pollEvery: 20 })
    const refused = await agent.call('want', {
      ...sentence('8 H100s, from now on the cheapest'),
      ...business,
      what: 'H100',
      quantity: 8,
    })
    expect(refused.structured).toMatchObject({
      status: 'restate',
      reason: 'want.unit_missing',
      keepPick: 'not_kept',
    })
    expect(await loadWantPreference(store)).toBeNull()
  })

  it('forgets a kept way to pick only on the person\u2019s word, once the want goes through', async () => {
    const forget = async (words: string, more: Record<string, unknown> = {}) => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
      const store = fileStore(join(dir, SANDBOX_DIR))
      await saveWantPreference(store, 'soonest')
      const agent = mcpAgent(dir, { fetch: avow().fetch, pollEvery: 20 })
      const { pick: _, ...plain } = sentence(words)
      const told = await agent.call('want', { ...plain, ...business, ...more, keep_pick: false })
      return [told.structured.status, told.structured.keepPick, await loadWantPreference(store)]
    }
    // The words say it, and the want is refused, so it stays.
    expect(
      await forget('8 H100s, stop always getting the soonest', { what: 'H100', quantity: 8 }),
    ).toEqual(['restate', 'still_kept', 'soonest'])
    // Nobody asked to forget it.
    expect(await forget('192 H100 hours (8 H100s for 24 hours)')).toEqual([
      'waiting_for_approval',
      'not_forgotten',
      'soonest',
    ])
    expect(
      await forget('192 H100 hours (8 H100s for 24 hours), stop always getting the soonest'),
    ).toEqual(['waiting_for_approval', 'forgotten', null])
    // Words that forget it for this want alone leave it kept for the next.
    expect(
      await forget('192 H100 hours (8 H100s for 24 hours), forget the soonest, just this once'),
    ).toEqual(['waiting_for_approval', 'still_kept_after', 'soonest'])
  })

  it('refuses keep_pick with no pick, and no_upfront until payment terms exist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const agent = mcpAgent(dir, { fetch: avow().fetch, pollEvery: 20 })
    const { pick: _, ...noPick } = sentence('192 H100 hours (8 H100s for 24 hours), the cheapest')
    const unpicked = await agent.call('want', noPick)
    expect(unpicked).toMatchObject({
      isError: true,
      text: expect.stringMatching(/keep_pick needs pick/),
    })
    const upfront = await agent.call('want', {
      ...sentence('192 H100 hours, the cheapest'),
      pick: 'no_upfront',
    })
    expect(upfront).toMatchObject({
      isError: true,
      text: expect.stringMatching(/pick is one of cheapest, soonest/),
    })
  })
})

describe('a way to pick given with a tender', () => {
  const told = { text: 'Posted.', structured: { status: 'tendering' }, isError: false }

  it('is said to go unused, since a tender is awarded on price alone', () => {
    const said = withTenderPick(told, { tender: true, pick: 'cheapest', keep_pick: true })
    expect(said.text).toContain('so pick and keep_pick went unused and nothing was kept')
    expect(said.structured).toEqual({ status: 'tendering', unused: ['pick', 'keep_pick'] })
    expect(withTenderPick(told, { tender: true })).toBe(told)
  })
})

describe('a pick the words leave in doubt', () => {
  const doubtful = {
    what: 'H100 hour',
    quantity: 192,
    max_total: 400,
    seller: 'nobody named',
    asked_in_words: '192 H100 hours (8 H100s for 24 hours), earlier than Friday',
    pick: 'soonest',
  }

  /** A second seller whose H100 hour costs a little more and ties on everything else. */
  const ASHGROVE = `sandbox-${'a5'.repeat(20)}`
  const others = [
    {
      businessId: ASHGROVE,
      name: 'Ashgrove Cloud (test business)',
      offer: { ...h100, supplier: ASHGROVE, unitPrice: 2_050_000n },
    },
  ]
  const unconnected = async (options: boolean | undefined) => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const fake = avow({ others, ...(options === undefined ? {} : { options }) })
    const agent = mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 })
    const told = await agent.call('want', {
      ...doubtful,
      deliver_by: by(),
      business_name: 'Zushi Labs',
      country: 'JP',
    })
    return { told, fake }
  }

  it('is dropped where the sheet shows the options, and the answer says so and why', async () => {
    const { told, fake } = await unconnected(true)
    expect(told.isError).toBe(false)
    expect(told.structured).toMatchObject({
      status: 'waiting_for_approval',
      picksOnPage: true,
      unsaidPick: { pick: 'soonest', reason: 'want.pick_unsaid' },
    })
    expect(told.text).toContain(
      "pick soonest was left out, since your person's words in asked_in_words don't plainly say to pick that way. Your person picks one of these bookings on the page.",
    )
    expect(fake.asks[0]?.terms).toMatchObject({ alternatives: [expect.anything()] })
  })

  it('stops the want where the sheet would show the one booking the agent chose', async () => {
    for (const options of [false, undefined]) {
      const { told, fake } = await unconnected(options)
      expect(told).toMatchObject({
        isError: true,
        structured: { status: 'restate', reason: 'want.pick_unsaid' },
      })
      expect(fake.asks).toHaveLength(0)
    }
  })

  /** The want tool of a connected folder, whose key's first mandate is a weekly budget or not. */
  async function connected(budget: boolean) {
    const cap = dollars(400)
    const { store } = await folderWithAgent('sandbox-buyer', {
      suppliers: [`sandbox-${'7a'.repeat(20)}`],
      categories: [...SETUP_BUDGET_CATEGORIES],
      ...(budget
        ? {
            caps: { perCommitment: cap, atOnce: cap },
            priceCap: cap,
            period: { amount: cap, period: SETUP_BUDGET_WEEK },
          }
        : {}),
    })
    const booked: Want[] = []
    const tool = wantSetupTool({
      store,
      setup: {
        standing: async () => ({ state: { at: 'connected', businessId: 'sandbox-buyer' } }),
      } as never,
      book: async (w) => {
        booked.push(w)
        return { text: 'Booked.', structured: { status: 'booked' }, isError: false }
      },
      bookApproved: async () => {
        throw new Error('no setup')
      },
      clock: () => BigInt(Math.floor(Date.now() / 1000)),
    })
    return { store, booked, tool }
  }

  it.each([
    ['under a weekly budget', true],
    ['under any other mandate that lets it book without asking', false],
  ])('stops the want of an agent that books alone %s', async (_, budget) => {
    const { booked, tool } = await connected(budget)
    const refused = await tool.call({ ...doubtful, deliver_by: by() })
    expect(refused).toMatchObject({
      isError: true,
      structured: { status: 'restate', reason: 'want.pick_unsaid' },
    })
    expect(refused.text).toContain("Your person won't choose between sellers for this want")
    expect(booked).toEqual([])
    // Words that say it plainly book.
    const words = '192 H100 hours (8 H100s for 24 hours), whoever is quickest'
    await tool.call({
      ...doubtful,
      deliver_by: by(),
      seller: 'nobody named',
      asked_in_words: words,
    })
    expect(booked.map((w) => w.pick)).toEqual(['soonest'])
  })

  it('books this want without the kept way to pick once the words say to forget it', async () => {
    const { store, booked, tool } = await connected(true)
    await saveWantPreference(store, 'soonest')
    const { pick: _, ...plain } = doubtful
    await tool.call({
      ...plain,
      deliver_by: by(),
      seller: 'nobody named',
      asked_in_words: '192 H100 hours (8 H100s for 24 hours), stop always getting the soonest',
      keep_pick: false,
    })
    expect(booked.map((w) => w.ignoreKeptPick)).toEqual([true])
    expect(await loadWantPreference(store)).toBeNull()
  })
})
