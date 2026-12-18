import {
  dollars,
  type NegotiationThread,
  parseSignedMove,
  parseThreadOrderRequest,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SignedMove,
  signedMoveProblem,
  type ThreadOrder,
  termsPrice,
  threadStateAt,
} from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { loadCommitments } from './store.js'

const commits = vi.fn()
const checks = vi.fn()
let onLock: { state: string } | null = null

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
// Funding goes to Avow and the chain, so the tests stand in for the calls that do.
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async () => onLock,
      commit: commits,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})
// The buyer's mandate check of a move reads Avow and the chain, so the tests say what it answers.
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({ checkOrder: checks }),
}))

const { sandboxServices } = await import('./services.js')

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
const HOUR = 3600n
const FUNDED = `0x${'aa'.repeat(32)}`
const ACCEPTED = `0x${'bb'.repeat(32)}`
const MANDATE = `0x${'cd'.repeat(32)}`

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 24n * HOUR,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 2n * HOUR,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 7n * 24n * HOUR },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
} as const

const folder = (businessId: string, sells = false) =>
  folderWithAgent(businessId, { sells, suppliers: [SELLER], categories: [SERVICE_CATEGORY] })

const now = () => BigInt(Math.floor(Date.now() / 1000))

/**
 * Avow's mailbox for one thread order between a buyer and a seller in two folders, on the paths a
 * thread order takes. It keeps a move only when the thread takes it, and moves the order on as
 * each side reports, as Avow's does.
 */
async function twoAgents() {
  const buyer = await folder(BUYER)
  const seller = await folder(SELLER, true)
  let order: ThreadOrder | null = null
  const paths: string[] = []
  const reported: unknown[] = []
  const domain = { chainId: deployment.chainId, verifyingContract: LOCK }
  const restate = (thread: NegotiationThread): ThreadOrder => {
    if (!order) throw new Error('No thread')
    return { ...order, thread, status: threadStateAt(thread, now()).status } as ThreadOrder
  }
  const take = (move: SignedMove) => {
    if (!order) throw new Error('No thread')
    const problem = signedMoveProblem(order.thread, move, domain, now())
    if (problem) return json({ error: { reason: problem, message: 'Refused' } }, 400)
    order = restate({ ...order.thread, moves: [...order.thread.moves, move] })
    return json(wire(order))
  }
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    paths.push(path)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    if (path === SANDBOX_PATHS.threadOrders) {
      const request = parseThreadOrderRequest(body)
      if (!request) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      order = {
        orderId: request.orderId,
        thread: {
          base: request.base,
          buyer: { businessId: BUYER, mandateHash: MANDATE as `0x${string}` },
          settlement: {
            arbiter: deployment.arbiter,
            day90SupplierShareBps: deployment.day90SupplierShareBps,
          },
          moves: [],
        },
        buyer: {
          businessId: BUYER,
          account: LOCK,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: MANDATE as `0x${string}`,
        },
        requestedAt: now(),
        status: 'open',
      }
      return take(request.proposal)
    }
    if (!order) return json({ error: { reason: 'order.unknown', message: 'No order' } }, 404)
    if (path === SANDBOX_PATHS.threadMove(order.orderId)) {
      const move = parseSignedMove(body)
      if (!move) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      return take(move)
    }
    if (path === SANDBOX_PATHS.threadReserved(order.orderId)) {
      reported.push(body)
      const reserve = { fundedIn: body.fundedIn, amount: '1', acceptBy: `${now() + 600n}` }
      const reserved = { ...wire(order), status: 'reserved', reserve }
      // The seller accepts as soon as the reserve is reported, which the next read shows.
      order = { ...order, status: 'accepted', reserve, acceptedIn: ACCEPTED } as never
      return json(reserved)
    }
    if (path === SANDBOX_PATHS.threadOrder(order.orderId)) return json(wire(order))
    return json({ error: { reason: 'request.invalid', message: `No route ${path}` } }, 404)
  }) as typeof globalThis.fetch
  return {
    buying: await sandboxServices({ store: buyer.store, fetch }),
    selling: await sandboxServices({ store: seller.store, fetch }),
    store: buyer.store,
    sellerStore: seller.store,
    order: () => order,
    paths,
    reported,
  }
}

const passes = { passes: true, price: 0n, amounts: {}, terms: {} }

beforeEach(() => {
  commits.mockReset()
  checks.mockReset()
  checks.mockResolvedValue(passes)
  onLock = null
})

describe('a thread order between two agents', () => {
  it('opens on the buyer’s proposal, is agreed by the seller, and funds one backed commitment', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const offer = version as ServiceOfferVersion
    const opened = await two.buying.openThread({
      offer,
      quantity: 2,
      terms: { unitPrice: dollars(45) },
    })
    expect(two.paths[0]).toBe(SANDBOX_PATHS.threadOrders)
    expect(checks.mock.calls[0]?.[0]).toMatchObject({
      quantity: 2,
      offer: { unitPrice: dollars(45) },
    })
    expect(await two.buying.threads()).toHaveLength(1)

    // The seller's agent accepts the buyer's proposal with its agreement to the terms.
    await two.selling.acceptProposal(opened.orderId)

    commits.mockResolvedValue({ ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] })
    const steps: string[] = []
    const outcome = await two.buying.negotiate({
      resume: opened.orderId,
      pollEvery: 1,
      onStep: (s) => steps.push(s.step),
    })
    expect(outcome.ok).toBe(true)
    expect(steps).toEqual(['agreed', 'reserved', 'accepted'])
    // The buyer funds the seller's agreement to the terms at the bargained price, once.
    expect(commits).toHaveBeenCalledTimes(1)
    const funded = commits.mock.calls[0]?.[0]
    expect(funded.supplier).toEqual({ businessId: SELLER })
    expect(termsPrice(funded.terms)).toBe(dollars(90))
    expect(funded.agreement.commitmentId).toBe(opened.thread.moves[0]?.move.commitmentId)
    expect(two.reported).toEqual([{ fundedIn: FUNDED }])
    expect(await loadCommitments(two.store)).toEqual([
      expect.objectContaining({
        supplier: SELLER,
        reference: expect.objectContaining({ termsHash: funded.agreement.termsHash }),
      }),
    ])
    expect(await two.buying.threads()).toEqual([])
  })

  it('lets the buyer accept a counter-offer and funds it at the seller’s price', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
      terms: { unitPrice: dollars(40) },
    })
    await two.selling.counterOffer(opened.orderId, { unitPrice: dollars(46) })
    const paused = await two.buying.negotiate({ resume: opened.orderId, pollEvery: 1 })
    expect(paused).toMatchObject({ ok: false, turn: 'buyer' })
    expect(commits).not.toHaveBeenCalled()

    await two.buying.acceptProposal(opened.orderId)
    commits.mockResolvedValue({ ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] })
    const outcome = await two.buying.negotiate({ resume: opened.orderId, pollEvery: 1 })
    expect(outcome.ok).toBe(true)
    expect(termsPrice(commits.mock.calls[0]?.[0].terms)).toBe(dollars(46))
  })

  it("withdraws the buyer's thread with its decline, and forgets it", async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    const withdrawn = await two.buying.declineThread(opened.orderId, null)
    expect(withdrawn.thread.moves.at(-1)?.move).toMatchObject({
      side: 'buyer',
      kind: 'decline',
      reason: 'order.withdrawn',
    })
    expect(await two.buying.threads()).toEqual([])
  })

  it('withdraws only a thread order its own business opened', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    // An id Avow holds no thread order for is left for the caller to withdraw as a service order.
    expect(await two.buying.withdrawThread('f'.repeat(32))).toBeNull()
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 1,
    })
    // To the seller, the thread is no order of its own business to withdraw.
    expect(await two.selling.withdrawThread(opened.orderId)).toBeNull()
    expect(two.order()?.thread.moves).toHaveLength(1)
    const withdrawn = await two.buying.withdrawThread(opened.orderId)
    expect(withdrawn?.thread.moves.at(-1)?.move).toMatchObject({
      side: 'buyer',
      kind: 'decline',
      reason: 'order.withdrawn',
    })
    expect(await two.buying.threads()).toEqual([])
  })

  it("reserves nothing when the buyer's own limits refuse the agreed terms", async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 2,
    })
    await two.selling.acceptProposal(opened.orderId)
    commits.mockResolvedValue({ ok: false, reason: 'mandate.over_price_cap', layer: 'sdk' })
    const outcome = await two.buying.negotiate({ resume: opened.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, reason: 'mandate.over_price_cap' })
    expect(two.reported).toEqual([])
    expect(await loadCommitments(two.store)).toEqual([])
  })

  it('checks a move for either side with the real services and writes nothing to either folder', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const offer = version as ServiceOfferVersion
    // Every write either folder takes from here on, by the item it writes.
    const writes: string[] = []
    for (const [name, store] of [
      ['buyer', two.store],
      ['seller', two.sellerStore],
    ] as const) {
      const write = store.write.bind(store)
      store.write = async (item, text) => {
        writes.push(`${name}:${item}`)
        return write(item, text)
      }
    }
    const sellerKept = () => two.sellerStore.read('services')

    // The buyer's opening proposal, checked before any thread exists.
    const proposal = await two.buying.checkProposal({
      offer,
      quantity: 2,
      terms: { unitPrice: dollars(45) },
    })
    expect(proposal).toMatchObject({ kind: 'propose', quantity: 2, unitPrice: dollars(45) })
    expect(writes).toEqual([])
    expect(two.paths).toEqual([])

    const opened = await two.buying.openThread({
      offer,
      quantity: 2,
      terms: { unitPrice: dollars(45) },
    })
    writes.length = 0
    const before = await sellerKept()
    const sent = two.paths.length
    const moves = () => two.order()?.thread.moves.length

    // The seller's turn: both checks hold the sale to its limits and take no place for it.
    const counter = await two.selling.checkCounterOffer(opened.orderId, { unitPrice: dollars(48) })
    expect(counter).toMatchObject({ side: 'supplier', kind: 'counter', unitPrice: dollars(48) })
    const accept = await two.selling.checkAcceptance(opened.orderId)
    expect(accept).toMatchObject({ side: 'supplier', kind: 'accept', unitPrice: dollars(45) })
    expect(writes).toEqual([])
    expect(await sellerKept()).toBe(before)
    expect(moves()).toBe(1)

    // The buyer's turn, after the seller counters for real, which does take its place.
    await two.selling.counterOffer(opened.orderId, { unitPrice: dollars(48) })
    expect(writes).toContain('seller:services')
    writes.length = 0
    const held = await sellerKept()
    expect(
      await two.buying.checkCounterOffer(opened.orderId, { unitPrice: dollars(46) }),
    ).toMatchObject({ side: 'buyer', kind: 'counter', unitPrice: dollars(46) })
    expect(await two.buying.checkAcceptance(opened.orderId)).toMatchObject({
      side: 'buyer',
      kind: 'accept',
      unitPrice: dollars(48),
    })
    expect(writes).toEqual([])
    expect(await sellerKept()).toBe(held)
    expect(moves()).toBe(2)
    // The checks read the thread from Avow and sent it no move.
    const asked = two.paths.slice(sent)
    expect(asked.filter((p) => p === SANDBOX_PATHS.threadMove(opened.orderId))).toHaveLength(1)
    expect(asked.filter((p) => p === SANDBOX_PATHS.threadOrders)).toEqual([])
  })
})
