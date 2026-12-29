import { describe, expect, it } from 'vitest'
import { AlreadyBought, type EarlierPurchase } from '../sandbox/intents.js'
import {
  alreadyBoughtAnswer,
  alreadyBoughtLines,
  readIntentArgs,
  takeIntentFlags,
} from './intent-input.js'
import { MCP_TOOLS } from './mcp.js'

const ID = 'ab'.repeat(16)
const CODE = 'one-more-0123456789abcdef'
const named = (id: string) => `sandbox business ${id}`
const NOW = 1_800_000_000n
const earlier = (change: Partial<EarlierPurchase> = {}): EarlierPurchase => ({
  purchaseId: ID,
  ask: {
    words: 'an hour of transcripts',
    asked: null,
    supplier: 'sandbox-a',
    item: 'Transcript',
    quantity: 2,
    startsAt: null,
    place: null,
  },
  at: NOW - 600n,
  yours: true,
  likeness: 'same',
  commitmentId: `0x${'cd'.repeat(32)}`,
  state: 'booked',
  accepted: true,
  receipt: 'https://testnet.avow.finance/#receipt=abc',
  order: null,
  ...change,
})
const never = async () => {
  throw new Error('nothing to carry on')
}

describe('what a tool answers for a purchase already made', () => {
  it('is no error, with the time, the receipt and the step to ask the person', async () => {
    const error = new AlreadyBought(earlier(), NOW, CODE)
    const answer = await alreadyBoughtAnswer(error, NOW, named, null, never)
    expect(answer.isError).toBe(false)
    expect(answer.text).toMatch(
      /^You already booked this at \d\d:\d\d\. Here's the receipt: https:\S+ Nothing new was bought\. Ask your person whether they want another one as well\. Only if they say yes, make the same call within ten minutes with another set to one-more-0123456789abcdef\.$/,
    )
    expect(answer.structured).toMatchObject({
      status: 'already_bought',
      alreadyBought: {
        purchase: ID,
        state: 'booked',
        byThisAgent: true,
        quantity: 2,
        askYourPerson: true,
        another: CODE,
      },
    })
  })

  it('names what was booked, when and from whom where the words differ', async () => {
    const error = new AlreadyBought(earlier({ likeness: 'alike', receipt: null }), NOW, CODE)
    const { text, structured } = await alreadyBoughtAnswer(error, NOW, () => 'Acme', null, never)
    expect(text).toMatch(
      /^You booked 2 × "Transcript" from Acme at \d\d:\d\d\. This request is worded differently, so nothing new was bought\. Ask your person whether they want another one as well\./,
    )
    expect(structured).toMatchObject({ alreadyBought: { sameWords: false } })
  })

  it('says what the person turned down before the step to ask them again', async () => {
    const no = 'Your person turned down 24 units of "Transcript" at $52.80.'
    const error = new AlreadyBought(earlier(), NOW, CODE)
    const { text } = await alreadyBoughtAnswer(error, NOW, named, no, never)
    expect(text).toContain(`receipt=abc ${no} Nothing new was bought. Ask your person`)
  })

  it('carries on the order this folder still sees through, and says where it is now', async () => {
    const order = { kind: 'service', orderId: 'ef'.repeat(16) } as const
    const open = earlier({ state: 'under_way', receipt: null, order })
    const carryOn = async (at: { orderId: string }) => ({
      text: `Order ${at.orderId} waits for the supplier.`,
      structured: { order: at.orderId },
      isError: false,
    })
    const answer = await alreadyBoughtAnswer(
      new AlreadyBought(open, NOW, null),
      NOW,
      named,
      null,
      carryOn,
    )
    expect(answer.text).toContain('nothing new was sent. Order efef')
    expect(answer.structured).toMatchObject({
      order: order.orderId,
      alreadyBought: { purchase: ID },
    })
    expect(JSON.stringify(answer)).not.toContain('another')
    // An open order for what may be another errand is told of and left alone.
    const alike = new AlreadyBought({ ...open, likeness: 'alike' }, NOW, CODE)
    expect((await alreadyBoughtAnswer(alike, NOW, named, null, never)).text).toContain(
      'Ask your person',
    )
  })

  it('prints the same for a command, with the flag that buys another', () => {
    const theirs = new AlreadyBought(earlier({ yours: false }), NOW, CODE)
    const lines = alreadyBoughtLines(theirs, NOW, named)
    expect(lines[0]).toMatch(
      /^Another agent of your business already booked 2 × "Transcript" from sandbox business sandbox-a at/,
    )
    expect(lines[1]).toContain(`--another ${CODE}`)
    const waits = new AlreadyBought(earlier({ state: 'unsettled' }), NOW, null)
    expect(alreadyBoughtLines(waits, NOW, named)[1]).toBe('Nothing new was bought.')
  })
})

describe('naming a purchase', () => {
  it('takes the code an answer gave, and no purchase id in its place', () => {
    expect(readIntentArgs({})).toEqual({})
    expect(readIntentArgs({ another: ` ${CODE} ` })).toEqual({ another: CODE })
    for (const another of [true, ID, 'yes']) {
      expect(() => readIntentArgs({ another })).toThrow('ask your person')
    }
    expect(() => readIntentArgs({ purchase: 'mine' })).toThrow('32 hex characters')
    expect(() => readIntentArgs({ another: CODE, purchase: ID })).toThrow('never both')
  })

  it('reads the flags wherever they stand and leaves the rest', () => {
    expect(takeIntentFlags(['--what', 'x', '--another', CODE, '--quantity', '2'])).toEqual({
      intent: { another: CODE },
      rest: ['--what', 'x', '--quantity', '2'],
    })
    expect(() => takeIntentFlags(['--another', '--quantity'])).toThrow('--another needs')
  })

  it('is open to every tool that buys', () => {
    for (const name of ['want', 'order', 'book', 'negotiate', 'confirm_booking']) {
      const tool = MCP_TOOLS.find((t) => t.name === name)
      expect(Object.keys(tool?.inputSchema.properties ?? {}), name).toContain('another')
    }
  })
})
