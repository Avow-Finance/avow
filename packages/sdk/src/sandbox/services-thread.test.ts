import {
  dollars,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  termsPrice,
} from '@avow-finance/spec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { folderWithAgent, json, noPurchaseRoute, wire } from '../test/agent-folder.js'
import { deployment, LOCK } from '../test/sandbox-business.js'
import { threadMailbox } from '../test/thread-mailbox.js'
import { loadCommitments } from './store.js'

const commits = vi.fn()
const checks = vi.fn()
const prepares = vi.fn()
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
      signsOnly: async () => false,
      prepareQuote: prepares,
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

/** A buyer and a seller in two folders, each with Avow's mailbox for the one thread between them. */
async function twoAgents() {
  const buyer = await folder(BUYER)
  const seller = await folder(SELLER, true)
  const mailbox = threadMailbox(BUYER)
  const paths: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    const absent = noPurchaseRoute(path)
    if (absent) return absent
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    paths.push(path)
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    return mailbox.answer(path, body)
  }) as typeof globalThis.fetch
  return {
    buying: await sandboxServices({ store: buyer.store, fetch }),
    selling: await sandboxServices({ store: seller.store, fetch }),
    store: buyer.store,
    order: mailbox.order,
    paths,
    reported: mailbox.reported,
  }
}

const passes = { passes: true, price: 0n, amounts: {}, terms: {} }

beforeEach(() => {
  commits.mockReset()
  checks.mockReset()
  prepares.mockReset()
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

  it('puts agreed terms the mandate hands to a person to one, and only those', async () => {
    const two = await twoAgents()
    const { version } = await two.selling.publish(draft)
    const opened = await two.buying.openThread({
      offer: version as ServiceOfferVersion,
      quantity: 2,
    })
    // A move whose terms a person would decide is still the agent's to make.
    expect(checks.mock.calls[0]?.[0]).toMatchObject({ forPerson: true })
    await two.selling.acceptProposal(opened.orderId)
    commits.mockResolvedValue({ ok: false, reason: 'approval.human_required', layer: 'sdk' })
    // The ask is refused before it's sent, so the thread ends with that reason and no reserve.
    prepares.mockResolvedValue({ ok: false, reason: 'agent.revoked' })
    const outcome = await two.buying.negotiate({ resume: opened.orderId, pollEvery: 1 })
    expect(outcome).toMatchObject({ ok: false, turn: null, reason: 'agent.revoked' })
    expect(prepares.mock.calls[0]?.[0].agreement.commitmentId).toBe(
      opened.thread.moves[0]?.move.commitmentId,
    )
    expect(two.reported).toEqual([])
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
})
