import type { ThreadOrder } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import type { SandboxServices } from '../sandbox/services.js'
import type { ThreadBuyOutcome } from '../sandbox/thread-buying.js'
import { ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import {
  readCounterArgs,
  readCounterFlags,
  readNegotiateFlags,
  readProposalArgs,
  threadMoveTools,
  threadOutcomeSentence,
  withdrawThread,
} from './thread-tools.js'

describe("a counter-offer's inputs", () => {
  it('read dollars, units and hours into the terms a move carries', () => {
    expect(readCounterArgs({ order: 'o1', unit_price: 42.5, quantity: 3, lead_hours: 36 })).toEqual(
      { orderId: 'o1', change: { unitPrice: 42_500_000n, quantity: 3, leadTime: 129_600n } },
    )
    expect(readCounterFlags(['o1', '--price', '42.50', '--lead-hours', '12'])).toEqual({
      order: 'o1',
      unit_price: 42.5,
      lead_hours: 12,
    })
  })

  it('refuse a counter-offer that changes nothing, or a value of the wrong kind', () => {
    expect(() => readCounterArgs({ order: 'o1' })).toThrow(/unit_price, quantity or lead_hours/)
    expect(() => readCounterArgs({ order: '' })).toThrow(/id of the thread order/)
    expect(() => readCounterArgs({ order: 'o1', unit_price: '40' })).toThrow(/dollars/)
    expect(() => readCounterArgs({ order: 'o1', quantity: 1.5 })).toThrow(/whole number/)
    expect(() => readCounterArgs({ order: 'o1', lead_hours: 0 })).toThrow(/above zero/)
    expect(() => readCounterFlags(['o1', '--colour', 'red'])).toThrow(/doesn't take --colour/)
    expect(() => readCounterFlags(['o1', '--price'])).toThrow(/takes a number/)
  })
})

describe("a thread move's refusal", () => {
  it('tells the agent what it can do when the day is full, since no tool declines a thread', async () => {
    const full = new ThreadMoveRefusal('capacity.exhausted', 'capacity', 'Every place is taken')
    const services = async () =>
      ({
        counterOffer: async () => {
          throw full
        },
      }) as unknown as SandboxServices
    const answer = await threadMoveTools(services).counter({ order: 'o1', unit_price: 40 })
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain("don't counter or accept now")
    expect(answer.text).not.toMatch(/decline the thread/)
  })
})

describe("a buyer's proposal", () => {
  it('reads units, dollars and hours, each left as the offer has it when not given', () => {
    expect(readProposalArgs({ quantity: 2, unit_price: 42.5, lead_hours: 36 })).toEqual({
      quantity: 2,
      terms: { unitPrice: 42_500_000n, leadTime: 129_600n },
    })
    expect(readProposalArgs({})).toEqual({ quantity: 1, terms: {} })
    expect(() => readProposalArgs({ quantity: 0 })).toThrow(/whole number/)
    expect(() => readProposalArgs({ unit_price: '40' })).toThrow(/dollars/)
    expect(() => readProposalArgs({ lead_hours: -1 })).toThrow(/above zero/)
  })

  it('reads the terminal flags, or the order to carry on', () => {
    expect(readNegotiateFlags(['--offer', 'o.json', '--quantity', '2', '--price', '40'])).toEqual({
      offer: 'o.json',
      proposal: { quantity: 2, unit_price: 40 },
    })
    expect(readNegotiateFlags(['f'.repeat(32)])).toEqual({ order: 'f'.repeat(32) })
    expect(() => readNegotiateFlags(['--quantity', '2'])).toThrow(/needs --offer/)
    expect(() => readNegotiateFlags(['--offer', 'o.json', '--colour', 'red'])).toThrow(
      /doesn't take --colour/,
    )
  })
})

const ORDER = 'a'.repeat(32)
const thread = (moves: { side: string; kind: string; quantity?: number }[], buyer = 'b1') =>
  ({
    orderId: ORDER,
    buyer: { businessId: buyer },
    status: 'open',
    thread: {
      base: { item: { name: 'Transcript' }, supplier: 's1' },
      moves: moves.map((m, i) => ({
        move: {
          seq: i,
          quantity: 2,
          unitPrice: 45_000_000n,
          leadTime: 86_400n,
          builtAt: BigInt(Math.floor(Date.now() / 1000)),
          expiry: BigInt(Math.floor(Date.now() / 1000) + 300),
          commitmentId: `0x${'56'.repeat(32)}`,
          ...m,
        },
      })),
    },
  }) as unknown as ThreadOrder

describe('the negotiate tool', () => {
  it('opens a thread with the proposal and says the move is the buyer’s when the seller counters', async () => {
    const opened: unknown[] = []
    const countered = thread([
      { side: 'buyer', kind: 'propose' },
      { side: 'supplier', kind: 'counter' },
    ])
    const services = async () =>
      ({
        businessId: 'b1',
        openThread: async (o: unknown) => {
          opened.push(o)
          return thread([{ side: 'buyer', kind: 'propose' }])
        },
        threads: async () => [{ orderId: ORDER }],
        negotiate: async (): Promise<ThreadBuyOutcome> => ({
          ok: false,
          turn: 'buyer',
          order: countered,
        }),
        readThread: async () => ({ order: countered, problem: null }),
      }) as unknown as SandboxServices
    const offer = { item: { name: 'Transcript' }, supplier: 's1' }
    const tools = threadMoveTools(services, { readOffer: () => offer as never, wait: 1000 })
    const answer = await tools.negotiate({ offer, quantity: 2, unit_price: 40 })
    expect(opened).toEqual([{ offer, quantity: 2, terms: { unitPrice: 40_000_000n } }])
    expect(answer.isError).toBe(false)
    expect(answer.text).toContain(`Opened thread order ${ORDER}`)
    expect(answer.text).toContain(
      'The seller countered with 2 at $45 a unit, delivered within 24 hours',
    )
    expect(answer.text).toMatch(/counter_offer, accept_proposal, or withdraw_order/)
    expect(answer.structured).toMatchObject({ turn: 'buyer', ended: null })
  })

  it('answers a proposal its checks refused with the reason, and says nothing was sent', async () => {
    const services = async () =>
      ({
        openThread: async () => {
          throw new ThreadMoveRefusal('terms.not_negotiable', 'thread', 'The offer refuses it')
        },
      }) as unknown as SandboxServices
    const answer = await threadMoveTools(services, { readOffer: () => ({}) as never }).negotiate({
      offer: {},
      unit_price: 60,
    })
    expect(answer.isError).toBe(true)
    expect(answer.structured).toMatchObject({ reason: 'terms.not_negotiable', by: 'thread' })
    expect(answer.text).toContain('Nothing was signed or sent')
  })

  it('says the seller accepted on the lock only once the thread ends accepted', () => {
    const accepted = { ...thread([{ side: 'buyer', kind: 'propose' }]), status: 'accepted' }
    expect(threadOutcomeSentence({ ok: true, order: accepted as ThreadOrder })).toMatch(
      /accepted on your lock/,
    )
    expect(
      threadOutcomeSentence({
        ok: false,
        turn: null,
        reason: 'proposal.unacceptable',
        order: thread([{ side: 'supplier', kind: 'decline' }]),
      }),
    ).toBe('The thread ended with reason code proposal.unacceptable, and nothing was reserved.')
  })

  it("after the buyer's own acceptance, waits on the seller and funds the thread", async () => {
    const resumed: unknown[] = []
    const services = async () =>
      ({
        businessId: 'b1',
        acceptProposal: async () =>
          thread([
            { side: 'buyer', kind: 'propose' },
            { side: 'supplier', kind: 'counter' },
            { side: 'buyer', kind: 'accept' },
          ]),
        threads: async () => [{ orderId: ORDER }],
        negotiate: async (o: unknown) => {
          resumed.push(o)
          return new Promise(() => {})
        },
      }) as unknown as SandboxServices
    const tools = threadMoveTools(services)
    const answer = await tools.accept({ order: ORDER })
    expect(answer.text).toContain('funds the thread under your mandate once it')
    expect(resumed).toEqual([{ resume: ORDER }])
    expect(tools.seeing(ORDER)).toBe(true)
  })
})

describe('withdrawing a thread order', () => {
  it("declines a thread the business opened as the buyer, and leaves a service order's id alone", async () => {
    const declined: string[] = []
    const base = {
      businessId: 'b1',
      threads: async () => [],
      declineThread: async (id: string) => {
        declined.push(id)
        return thread([{ side: 'buyer', kind: 'decline' }])
      },
    }
    const opened = {
      ...base,
      readThread: async () => ({
        order: thread([{ side: 'buyer', kind: 'propose' }]),
        problem: null,
      }),
    } as unknown as SandboxServices
    expect(await withdrawThread(opened, ORDER)).not.toBeNull()
    expect(declined).toEqual([ORDER])
    const unknown = {
      ...base,
      readThread: async () => {
        throw new AvowApiError('No such thread', {
          status: 404,
          reason: 'order.unknown',
          requestId: `0x${'01'.repeat(32)}`,
          definite: true,
        })
      },
    } as unknown as SandboxServices
    expect(await withdrawThread(unknown, ORDER)).toBeNull()
    // A thread to the business as seller is no order of its own to withdraw.
    const selling = {
      ...base,
      readThread: async () => ({
        order: thread([{ side: 'buyer', kind: 'propose' }], 'other'),
        problem: null,
      }),
    } as unknown as SandboxServices
    expect(await withdrawThread(selling, ORDER)).toBeNull()
    expect(declined).toEqual([ORDER])
  })
})
