import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { HeldMoney } from '../sandbox/held-money.js'
import { HeldUnread, type MoneyReads, moneyReader, settledMoney } from '../sandbox/held-money.js'
import { PurchaseUnsettled } from '../sandbox/intents.js'
import { MONEY_SAID } from '../test/money-said.js'
import { moneySentences, sourceFiles } from '../test/money-sentences.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import { endedWords, heldSentence } from './held-words.js'
import { outcomeSentence, soldOutWhileDeciding } from './services.js'
import { threadOutcomeSentence } from './thread-tools.js'

const ID = `0x${'c1'.repeat(32)}` as const
const NONE = /nothing (was|is) (reserved|held|booked)/i

const reader = (over: Partial<MoneyReads> = {}) =>
  moneyReader({
    held: async () => null,
    tried: async () => true,
    approved: async () => false,
    neverLands: async () => false,
    ...over,
  })
const read = (over?: Partial<MoneyReads>, approvedNone?: boolean) =>
  reader(over)({
    commitmentId: ID,
    acceptBy: 5n,
    ...(approvedNone === undefined ? {} : { approvedNone }),
  })
const fails = async () => {
  throw new Error('unread')
}

describe('what a commitment holds', () => {
  it('takes the lock over every word that nothing was approved', async () => {
    const held = async () => ({ state: 'reserved' as const })
    expect(await read({ held, approved: async () => false }, true)).toEqual({
      at: 'on_lock',
      state: 'reserved',
    })
  })

  it('finds nothing only where no reserve is there and none can land', async () => {
    expect(await read()).toEqual({ at: 'nothing' })
    expect(await read({ approved: async () => null }, true)).toEqual({ at: 'nothing' })
    expect(await read({ approved: async () => true, neverLands: async () => true })).toEqual({
      at: 'nothing',
    })
    expect(await read({ approved: async () => null })).toEqual({ at: 'may_land' })
    // A reserve Avow approved outlasts any word that it approved none this time.
    expect(await read({ approved: async () => true }, true)).toEqual({ at: 'may_land' })
  })

  it('reads nothing for terms this agent never signed', async () => {
    const held = vi.fn(fails)
    expect(await read({ tried: async () => false, held })).toEqual({ at: 'nothing' })
    expect(held).not.toHaveBeenCalled()
  })

  it("says it can't tell when any read fails, and never throws", async () => {
    for (const over of [{ held: fails }, { tried: fails }]) {
      expect(await read(over)).toEqual({ at: 'unread' })
    }
    // The lock was read and holds none, so only whether one can still land isn't known.
    for (const over of [{ approved: fails }, { approved: async () => null, neverLands: fails }]) {
      expect(await read(over)).toEqual({ at: 'may_land' })
    }
  })

  it('ends an order only on nothing held or a reserve the lock gave back', () => {
    const released = { at: 'on_lock', state: 'released' } as const
    expect(settledMoney(NOTHING_HELD, ID)).toBe(NOTHING_HELD)
    expect(settledMoney(released, ID)).toBe(released)
    expect(() => settledMoney({ at: 'unread' }, ID)).toThrow(HeldUnread)
    for (const at of [{ at: 'may_land' }, { at: 'on_lock', state: 'reserved' }] as const) {
      expect(() => settledMoney(at, ID)).toThrow(PurchaseUnsettled)
    }
  })
})

describe('what an ending says of the money', () => {
  const held: HeldMoney[] = [
    { at: 'on_lock', state: 'reserved' },
    { at: 'on_lock', state: 'accepted' },
    { at: 'may_land' },
    { at: 'unread' },
  ]
  const order = { status: 'expired', orderId: 'ab'.repeat(16) }
  const thread = { status: 'closed', thread: { moves: [] } }
  const decline = { reason: 'capacity.exhausted', retryAt: null, available: null, current: null }
  const asked = { request: { kind: 'other', status: { state: 'declined' } }, link: '' }
  const ending = (over: object, money: HeldMoney) =>
    ({ ok: false, turn: null, reason: 'order.expired', order, money, ...over }) as never
  const endings: Record<string, (money: HeldMoney) => string> = {
    lapsed: (m) => outcomeSentence(ending({}, m)),
    unanswered: (m) =>
      outcomeSentence(ending({ lapse: 'unanswered', againFor: 'p', orderAgainBefore: 1n }, m)),
    declined: (m) => outcomeSentence(ending({ order: { status: 'declined', decline } }, m)),
    withdrawn: (m) => outcomeSentence(ending({ order: { status: 'withdrawn' } }, m)),
    'approved too late': (m) => outcomeSentence(ending({ reason: 'approval.human_invalid' }, m)),
    refused: (m) => outcomeSentence(ending({ reason: 'reserve.over_cap' }, m)),
    'turned down': (m) => outcomeSentence(ending({ asked }, m)),
    'sold out': soldOutWhileDeciding,
    'thread lapsed': (m) => threadOutcomeSentence(ending({ order: thread }, m)),
    'thread refused': (m) =>
      threadOutcomeSentence(ending({ order: thread, reason: 'reserve.over_cap' }, m)),
    'thread turned down': (m) => threadOutcomeSentence(ending({ order: thread, asked }, m)),
  }

  it.each(Object.keys(endings))('says it as the lock was read when an order is %s', (name) => {
    const say = endings[name] as (money: HeldMoney) => string
    expect(say(NOTHING_HELD)).toMatch(/nothing was reserved/)
    for (const money of held) {
      const said = say(money)
      expect(said).not.toMatch(NONE)
      expect(said).toContain(heldSentence(money))
    }
  })

  it('never says none is held where the reader found otherwise', () => {
    for (const money of held) {
      expect(endedWords('It ended', money)).toBe(`It ended. ${heldSentence(money)}`)
    }
    expect(heldSentence({ at: 'unread' })).toContain("couldn't be read")
  })
})

describe('where the SDK may say nothing is held', () => {
  const files = sourceFiles(resolve(import.meta.dirname, '..'))

  it('says it through held-words.ts, or on a line listed with why it may', () => {
    const said = Object.fromEntries(
      files.flatMap(({ file, text }) => {
        const found = file === 'node/held-words.ts' ? [] : moneySentences(text)
        return found.length > 0 ? [[file, found]] : []
      }),
    )
    const listed = Object.fromEntries(
      Object.entries(MONEY_SAID).map(([file, { says }]) => [file, [...says]]),
    )
    // A new sentence on an order or a request that ended takes the reader's answer to `endedWords`
    // or `heldSentence`. Only one that is about neither goes on the list in `test/money-said.ts`.
    expect(said).toEqual(listed)
  })

  it('finds the sentences it is there to find', () => {
    for (const line of [
      "return 'Your business declined it, so nothing was reserved.'",
      'text: `Order ${id} ended, and nothing is held for it.`,',
      "const said = 'It lapsed with no money reserved'",
      "'The run booked nothing.'",
    ]) {
      expect(moneySentences(line), line).toHaveLength(1)
    }
    expect(moneySentences('  // nothing was reserved')).toEqual([])
  })

  it('decides it in one reader, which nothing else stands in for', () => {
    const naming = (what: RegExp) =>
      files.filter(({ text }) => what.test(text)).map(({ file }) => file)
    expect(naming(/as (?:unknown as )?(?:NothingHeld|HeldMoney)\b|at: 'nothing'/)).toEqual([
      'sandbox/held-money.ts',
    ])
    expect(naming(/moneyReader\(\{/)).toEqual(['sandbox/services.ts'])
  })
})
