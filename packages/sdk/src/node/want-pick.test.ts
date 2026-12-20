import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { Want } from '../sandbox/want.js'
import { loadWantPreference, pickWordsProblem } from '../sandbox/want-pick.js'
import { avow } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'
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
    await agent.call(
      'want',
      sentence('192 H100 hours (8 H100s for 24 hours) by Friday, from now on the cheapest'),
    )
    expect(await loadWantPreference(store)).toBe('cheapest')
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
