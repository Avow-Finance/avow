import {
  decodeLinkToken,
  decodeReceiptToken,
  receiptExample,
  type ThreadOrder,
} from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import type { SandboxServices } from '../sandbox/services.js'
import type { ThreadBuyOutcome } from '../sandbox/thread-buying.js'
import { ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import { NOTHING_HELD } from '../test/nothing-held.js'
import { threadReceipt } from './services.js'
import { readCounterFlags, readNegotiateFlags } from './thread-commands.js'
import { MOVE_AS_AGREED, threadFacts, threadMoves } from './thread-facts.js'
import {
  readCounterArgs,
  readProposalArgs,
  sellerThreadLines,
  sellThreadTool,
  threadMoveTools,
  threadOutcomeSentence,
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
      base: {
        item: { name: 'Transcript' },
        supplier: 's1',
        currency: 'USD',
        unitPrice: 50_000_000n,
      },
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

describe('the facts of a thread', () => {
  const at = (o: ThreadOrder, status: string) => ({ ...o, status }) as ThreadOrder
  const base = { supplier: 's1', currency: 'USD', unitPrice: 50_000_000n }
  const opens = (o: ThreadOrder) =>
    ({
      ...o,
      thread: {
        ...o.thread,
        base: {
          ...base,
          rules: { maxPerBooking: 10 },
          negotiation: {
            open: ['unitPrice', 'quantity', 'leadTime'],
            leadTime: { min: 43_200n, max: 259_200n },
          },
        },
      },
    }) as unknown as ThreadOrder

  it('give either side its own turn and the bounds of every term the offer opens', () => {
    const o = opens(thread([{ side: 'buyer', kind: 'propose' }]))
    expect(threadFacts(o, 's1')).toMatchObject({
      you: 'supplier',
      turn: 'supplier',
      note: MOVE_AS_AGREED,
      mayChange: {
        unit_price: { most: 50 },
        quantity: { least: 1, most: 10 },
        lead_hours: { least: 12, most: 72 },
      },
    })
    expect(threadFacts(o, 'b1')).toMatchObject({ you: 'buyer', turn: 'supplier' })
    expect(threadFacts(o, 'b1')).not.toHaveProperty('note')
  })

  it('offer no move once the thread closed or the lock holds the reserve', () => {
    const reason = { reason: 'order.withdrawn' }
    const declined = thread([
      { side: 'buyer', kind: 'propose' },
      { side: 'buyer', kind: 'decline', ...reason },
    ])
    const reserved = at(thread([{ side: 'buyer', kind: 'propose' }]), 'reserved')
    for (const [o, state] of [
      [declined, 'closed'],
      [reserved, 'reserved'],
    ] as const) {
      const facts = threadFacts(o, 'b1')
      expect(facts).toMatchObject({ state, turn: null, terms: { unit_price: 45 } })
      expect(facts).not.toHaveProperty('mayChange')
      expect(facts).not.toHaveProperty('answerBy')
    }
    expect(threadMoves(declined).at(-1)).toEqual({ kind: 'decline', by: 'buyer', ...reason })
  })

  it("are left out of an answer about a thread that doesn't replay", async () => {
    const order = thread([{ side: 'buyer', kind: 'propose' }])
    const services = (problem: string | null) => async () =>
      ({
        businessId: 'b1',
        threads: async () => [],
        readThread: async () => ({ order, problem }),
      }) as unknown as SandboxServices
    const read = async (problem: string | null) =>
      (await threadMoveTools(services(problem)).negotiate({ order: ORDER })).structured.thread
    expect(await read('message.invalid')).toBeNull()
    expect(await read(null)).toMatchObject({ terms: { unit_price: 45 } })
  })
})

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
        money: NOTHING_HELD,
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
    expect(resumed).toEqual([
      { resume: ORDER, onStep: expect.any(Function), signal: expect.any(AbortSignal) },
    ])
    expect(tools.seeing(ORDER)).toBe(true)
  })
})

describe("stopping the server's run on a thread", () => {
  it('stops seeing the thread through and waits for the run to settle', async () => {
    let signal: AbortSignal | undefined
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
        negotiate: (o: { signal: AbortSignal }) => {
          signal = o.signal
          return new Promise((_done, fail) => {
            o.signal.addEventListener('abort', () => fail(o.signal.reason))
          })
        },
      }) as unknown as SandboxServices
    const tools = threadMoveTools(services)
    await tools.accept({ order: ORDER })
    expect(tools.seeing(ORDER)).toBe(true)
    await tools.stop(ORDER)
    expect(signal?.aborted).toBe(true)
    expect(tools.seeing(ORDER)).toBe(false)
  })
})

describe("the seller's thread step as sell takes it", () => {
  const waiting = { orderId: ORDER, status: 'reserved' } as unknown as ThreadOrder
  const standing = { state: 'in_force', notice: 'A seller’s mandate is in force.' }

  it('answers with what the agent did, and reads a service order when no thread waits', async () => {
    const mine = {
      sells: true,
      threadInbox: async () => [waiting],
      sellThread: async (_: ThreadOrder, onStep: (step: unknown) => void) =>
        onStep({ step: 'accepted', acceptedIn: null, standing }),
    } as unknown as SandboxServices
    const answer = await sellThreadTool(mine, ORDER)
    expect(answer?.structured).toMatchObject({ order: ORDER, step: 'accepted' })
    expect(answer?.text).toContain("accepted on the buyer's lock")
    expect(await sellThreadTool(mine, 'b'.repeat(32))).toBeNull()
    expect((await sellerThreadLines(mine)).lines[0]).toContain('is funded')
  })

  it('tells the seller when the price they set is no longer used', async () => {
    const mine = {
      sells: true,
      threadInbox: async () => [waiting],
      sellThread: async (_: ThreadOrder, onStep: (step: unknown) => void) =>
        onStep({ step: 'accepted', acceptedIn: null, standing }),
      published: async () => [],
      sellerStanding: async () => ({ state: 'missing' }),
      keptAcceptAts: async () => [{ item: 'Transcript', acceptAt: 45_000_000n }],
    } as unknown as SandboxServices
    const answer = await sellThreadTool(mine, ORDER)
    expect(answer?.text).toContain('The accept-at price you set for "Transcript" isn\'t used')
    expect(answer?.text).not.toContain('45')
  })

  it('says a decline as the buyer hears it, and the agent’s own reason apart', async () => {
    const mine = {
      sells: true,
      threadInbox: async () => [waiting],
      sellThread: async (_: ThreadOrder, onStep: (step: unknown) => void) =>
        onStep({
          step: 'declined',
          reason: 'supplier.not_authorized',
          refusal: 'seller_mandate.over_outstanding',
          standing,
        }),
    } as unknown as SandboxServices
    const answer = await sellThreadTool(mine, ORDER)
    expect(answer?.structured).toMatchObject({
      step: 'declined',
      reason: 'supplier.not_authorized',
    })
    expect(answer?.text).toContain('Reason code supplier.not_authorized')
    expect(answer?.text).toContain('seller_mandate.over_outstanding')
  })

  it('says which check refused a move that ended nothing, as the move tools do', async () => {
    const mine = {
      sells: true,
      threadInbox: async () => [waiting],
      sellThread: async () => {
        throw new ThreadMoveRefusal(
          'terms.not_negotiable',
          'thread',
          "The thread doesn't take this move",
        )
      },
    } as unknown as SandboxServices
    const answer = await sellThreadTool(mine, ORDER)
    expect(answer?.isError).toBe(true)
    expect(answer?.structured).toMatchObject({
      order: ORDER,
      step: null,
      reason: 'terms.not_negotiable',
      by: 'thread',
    })
    expect(answer?.text).toContain('Nothing was signed or sent')
  })

  it('takes nothing for an agent connected only to buy', async () => {
    const mine = { sells: false } as unknown as SandboxServices
    expect(await sellThreadTool(mine, ORDER)).toBeNull()
    expect(await sellerThreadLines(mine)).toEqual({ lines: [], ids: [] })
  })
})

describe("a bargained commitment's receipt", () => {
  const example = receiptExample({
    at: 1_900_000_000n,
    chainId: 42431,
    lock: '0x00000000000000000000000000000000000010c4',
    fundedIn: `0x${'ef'.repeat(32)}`,
    buyerBusinessId: 'sandbox-buyer',
    mandateHash: `0x${'cd'.repeat(32)}`,
    arbiter: '0x00000000000000000000000000000000000a4b17',
  })
  const order = (status: 'agreed' | 'accepted') =>
    ({
      orderId: ORDER,
      thread: example.thread,
      buyer: {
        businessId: 'sandbox-buyer',
        account: example.link.reference.lock,
        lock: example.link.reference.lock,
        chainId: 42431,
        mandateHash: `0x${'cd'.repeat(32)}`,
      },
      requestedAt: 1_900_000_000n,
      status,
      reserve: { fundedIn: example.link.fundedIn, amount: 76_800_000n, acceptBy: 1_900_000_900n },
      acceptedIn: null,
    }) as ThreadOrder

  it('carries the agreed subject once it is funded, and no thread, terms salt or price', () => {
    const link = threadReceipt(order('accepted'))
    if (!link) throw new Error('no receipt')
    const token = link.slice(link.indexOf('#receipt=') + 9)
    expect(decodeReceiptToken(token)).toEqual({ ok: true, value: example.link })
    const json = decodeLinkToken(token, Number.POSITIVE_INFINITY)?.json
    expect(Object.keys(json as object).sort()).toEqual(['fundedIn', 'reference', 'subject'])
    const text = JSON.stringify(json)
    expect(text).not.toContain(example.salt.slice(2))
    expect(text).not.toMatch(/thread|moves|unitPrice|2000000|1760000/)
    expect(threadReceipt(order('agreed'))).toBeNull()
  })

  it('says booked only once the seller accepted on the lock, with the moves for the buyer alone', () => {
    const said = threadOutcomeSentence({ ok: true, order: order('accepted') })
    expect(said).toMatch(/^Booked\. The seller accepted on your lock/)
    expect(said).toContain(
      'You proposed 192 at $1.76 a unit, delivered within 1 hour, then the seller countered with 192 at $2 a unit, delivered within 1 hour, then you accepted at $384 in all. That history is for you and your person, and the receipt leaves it out.',
    )
    expect(said).toContain('Receipt: ')
    expect(said).toContain('#receipt=')
    expect(said).toContain(
      'Anyone with the link can open it, and the charge limits it shows can reveal the price.',
    )
  })
})
