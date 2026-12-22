import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { Want } from '../sandbox/want.js'
import { loadWantPreference, pickWordsProblem, saveWantPreference } from '../sandbox/want-pick.js'
import { avow } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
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

  it('refuses a want whose pick its words never said, as a restate with its own reason', () => {
    const words = '192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400'
    const read = readWantWords({ ...want, pick: 'cheapest' }, words, true)
    expect(read.ok).toBe(false)
    if (read.ok) throw new Error('refused')
    expect(read.answer.structured).toMatchObject({ status: 'restate', reason: 'want.pick_unsaid' })
    // Even where a want's words are optional, a pick needs them.
    const bare = readWantWords({ ...want, pick: 'soonest' }, undefined, false)
    expect(bare.ok).toBe(false)
    // Words that say it pass, and carry the pick on.
    const said = readWantWords(
      { ...want, pick: 'cheapest' },
      '192 H100 hours (8 H100s for 24 hours) by Friday, just get the cheapest',
      true,
    )
    expect(said.ok && said.want.pick).toBe('cheapest')
  })
})

describe('keeping a way to pick', () => {
  const business = { business_name: 'Zushi Labs', country: 'JP' }
  const sentence = (words: string) => ({
    what: 'H100 hour',
    quantity: 192,
    deliver_by: by(),
    max_total: 400,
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
    expect(refused.structured).toMatchObject({ status: 'restate', reason: 'want.pick_unsaid' })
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

  it('forgets a kept way to pick, and says so', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-want-pick-'))
    const store = fileStore(join(dir, SANDBOX_DIR))
    await saveWantPreference(store, 'soonest')
    const agent = mcpAgent(dir, { fetch: avow().fetch, pollEvery: 20 })
    const { pick: _, ...plain } = sentence('192 H100 hours (8 H100s for 24 hours)')
    const told = await agent.call('want', { ...plain, ...business, keep_pick: false })
    expect(told.structured).toMatchObject({ keepPick: 'forgotten' })
    expect(await loadWantPreference(store)).toBeNull()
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
