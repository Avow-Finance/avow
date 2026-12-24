import {
  dollars,
  parseApiAuthorization,
  parseServiceOrder,
  parseSignedMove,
  parseThreadOrderRequest,
  SANDBOX_PATHS,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type SignedMove,
  signedMoveProblem,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { AvowApiError } from '../http.js'
import type { sandboxServices } from '../sandbox/services.js'
import type { SandboxStore } from '../sandbox/store.js'
import { folderWithAgent, json, wire } from './agent-folder.js'
import { avowPurchases } from './avow-purchases.js'
import { deployment, domain, LOCK } from './sandbox-business.js'

const BUYER = 'sandbox-buyer'
const SELLER = 'sandbox-seller'
export const FUNDED = `0x${'aa'.repeat(32)}` as Hex
const MANDATE = `0x${'cd'.repeat(32)}`

const draft = {
  item: { name: 'Transcript', summary: 'One hour of audio transcribed into English text' },
  currency: 'USD',
  unitPrice: dollars(50),
  rules: {
    evidence: 'The transcript is delivered to the buyer as a text file',
    leadTime: 86_400n,
    maxPerBooking: 10,
    dailyCapacity: 20,
    freeCancelWindow: 7_200n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'transfer', dueAfterDelivery: 604_800n },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
} as const
export const offer: ServiceOfferVersion = { ...draft, supplier: SELLER }

interface SharedSandbox {
  /** `sandboxServices` as the test's file mocks what it reads the chain through. */
  sandboxServices: typeof sandboxServices
  /** What the business's one lock holds, by commitment, whichever agent or folder reads it. */
  lock: Map<Hex, { state: string; acceptBy: bigint }>
  clock: () => bigint
}

/**
 * One Avow for every folder of a business: the mailbox, the purchases and a seller that quotes a
 * service order and accepts a thread's first proposal on sight.
 */
export async function sharedSandbox({ sandboxServices, lock, clock }: SharedSandbox) {
  const avow = avowPurchases(clock)
  const orders = new Map<string, Record<string, unknown>>()
  const seller = await folderWithAgent(SELLER, {
    sells: true,
    suppliers: [SELLER],
    categories: [SERVICE_CATEGORY],
  })
  /** The orders of either kind the mailbox took, by id. */
  const sent: string[] = []
  const buyer = {
    businessId: BUYER,
    account: LOCK,
    lock: LOCK,
    chainId: deployment.chainId,
    mandateHash: MANDATE,
  } as const
  const threads = new Map<string, ThreadOrder>()

  /** Takes a signed move onto a thread, as Avow's mailbox does, and restates where it stands. */
  function move(order: ThreadOrder, next: SignedMove | null) {
    const problem = next
      ? signedMoveProblem(order.thread, next, domain, clock())
      : 'message.invalid'
    if (!next || problem) return json({ error: { reason: problem, message: 'Refused' } }, 400)
    const thread = { ...order.thread, moves: [...order.thread.moves, next] }
    const { status } = threadStateAt(thread, clock())
    threads.set(order.orderId, { ...order, thread, status } as ThreadOrder)
    return json(wire(threads.get(order.orderId)))
  }
  /** Answers a thread's path, or null for any other. */
  async function onThread(path: string, body: Record<string, unknown>) {
    if (path === SANDBOX_PATHS.threadOrders) {
      const request = parseThreadOrderRequest(body)
      if (!request) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      const { orderId, base, proposal } = request
      if (!threads.has(orderId)) {
        sent.push(orderId)
        const settlement = {
          arbiter: deployment.arbiter,
          day90SupplierShareBps: deployment.day90SupplierShareBps,
        }
        const by = { businessId: BUYER, mandateHash: MANDATE }
        const thread = { base, buyer: by, settlement, moves: [] }
        const opening = { orderId, thread, buyer, requestedAt: clock(), status: 'open' } as const
        move(opening as unknown as ThreadOrder, proposal)
        await selling.acceptProposal(orderId)
      }
      return json(wire(threads.get(orderId)))
    }
    const id = path.split('/').find((part) => threads.has(part)) ?? ''
    const order = threads.get(id)
    if (!order) return null
    if (path === SANDBOX_PATHS.threadMove(id)) return move(order, parseSignedMove(body))
    if (path === SANDBOX_PATHS.threadReserved(id)) {
      const reserve = { fundedIn: body.fundedIn, amount: '1', acceptBy: String(clock() + 600n) }
      const commitmentId = order.thread.moves[0]?.move.commitmentId as Hex
      lock.set(commitmentId, { state: 'accepted', acceptBy: clock() + 600n })
      const accepted = { ...order, status: 'accepted', reserve, acceptedIn: FUNDED }
      threads.set(id, accepted as unknown as ThreadOrder)
    }
    return json(wire(threads.get(id)))
  }

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.sellerMandates) {
      return json({ error: { reason: 'request.invalid', message: 'No such route' } }, 404)
    }
    const body = init?.body ? JSON.parse(new TextDecoder().decode(init.body as Uint8Array)) : {}
    const headers = init?.headers as Record<string, string>
    const signed = parseApiAuthorization(headers.authorization ?? '')
    const signer = signed?.signer.toLowerCase() ?? ''
    try {
      const answered = avow.answer(path, body, signer)
      if (answered) return json(answered)
    } catch (error) {
      if (!(error instanceof AvowApiError)) throw error
      return json({ error: { reason: error.reason, message: error.message } }, error.status)
    }
    const thread = await onThread(path, body)
    if (thread) return thread
    if (path === SANDBOX_PATHS.serviceOrders) {
      if (!orders.has(body.orderId)) {
        sent.push(body.orderId)
        orders.set(body.orderId, {
          ...body,
          buyer,
          requestedAt: String(clock()),
          status: 'requested',
        })
        const waiting = parseServiceOrder(orders.get(body.orderId))
        if (!waiting) throw new Error("the mailbox's order didn't parse")
        await selling.sell(waiting)
      }
      return json(orders.get(body.orderId))
    }
    const id = path.split('/').find((part) => orders.has(part)) ?? ''
    const order = orders.get(id)
    if (!order) return json({ error: { reason: 'order.unknown', message: 'No order' } }, 404)
    if (path.endsWith('/quote')) Object.assign(order, { status: 'quoted', quote: body })
    if (path.endsWith('/reserved')) {
      const reserve = { ...body, amount: String(dollars(50)), acceptBy: String(clock() + 600n) }
      Object.assign(order, { status: 'accepted', reserve, acceptedIn: FUNDED })
      lock.set(order.commitmentId as Hex, { state: 'accepted', acceptBy: clock() + 600n })
    }
    return json(order)
  }) as typeof globalThis.fetch
  const selling = await sandboxServices({ store: seller.store, fetch })
  await selling.publish(draft)
  return {
    avow,
    sent,
    fetch,
    folder: async () =>
      (await folderWithAgent(BUYER, { suppliers: [SELLER], categories: [SERVICE_CATEGORY] })).store,
    agent: (store: SandboxStore) => sandboxServices({ store, fetch }),
  }
}
