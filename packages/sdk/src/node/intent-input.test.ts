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
const NOW = 1_800_000_000n
const earlier = (change: Partial<EarlierPurchase> = {}): EarlierPurchase => ({
  purchaseId: ID,
  ask: { words: 'an hour of transcripts', supplier: 'sandbox-a', item: 'Transcript', quantity: 2 },
  openedAt: NOW - 600n,
  yours: true,
  commitmentId: `0x${'cd'.repeat(32)}`,
  state: 'booked',
  receipt: 'https://testnet.avow.finance/#receipt=abc',
  order: null,
  ...change,
})
const never = async () => {
  throw new Error('nothing to carry on')
}

describe('what a tool answers for a purchase already made', () => {
  it('is no error, with the time, the receipt and the one word that buys another', async () => {
    const answer = await alreadyBoughtAnswer(new AlreadyBought(earlier(), NOW), NOW, never)
    expect(answer.isError).toBe(false)
    expect(answer.text).toMatch(
      /^You already booked this at \d\d:\d\d\. Here's the receipt: https:\S+ Nothing new was bought\. If your person wants another one as well, ask again with another set to (ab){16}\.$/,
    )
    expect(answer.structured).toMatchObject({
      status: 'already_bought',
      alreadyBought: { purchase: ID, state: 'booked', byThisAgent: true, quantity: 2 },
    })
  })

  it('carries on the order this folder still sees through, and says where it is now', async () => {
    const order = { kind: 'service', orderId: 'ef'.repeat(16) } as const
    const error = new AlreadyBought(earlier({ state: 'under_way', receipt: null, order }), NOW)
    const answer = await alreadyBoughtAnswer(error, NOW, async (at) => ({
      text: `Order ${at.orderId} waits for the supplier.`,
      structured: { order: at.orderId },
      isError: false,
    }))
    expect(answer.text).toContain('nothing new was sent. Order efef')
    expect(answer.structured).toMatchObject({
      order: order.orderId,
      alreadyBought: { purchase: ID },
    })
  })

  it('prints the same for a command, with the flag that buys another', () => {
    const lines = alreadyBoughtLines(new AlreadyBought(earlier({ yours: false }), NOW), NOW)
    expect(lines[0]).toMatch(/^Another agent of your business already booked this/)
    expect(lines[1]).toContain(`--another ${ID}`)
  })
})

describe('naming a purchase', () => {
  it('takes one id at most, and none a person or a model made up', () => {
    expect(readIntentArgs({})).toEqual({})
    expect(readIntentArgs({ another: ` ${ID} ` })).toEqual({ another: ID })
    expect(() => readIntentArgs({ another: true })).toThrow('32 hex characters')
    expect(() => readIntentArgs({ another: ID, purchase: ID })).toThrow('never both')
  })

  it('reads the flags wherever they stand and leaves the rest', () => {
    expect(takeIntentFlags(['--what', 'x', '--another', ID, '--quantity', '2'])).toEqual({
      intent: { another: ID },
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
