import {
  type NegotiationThread,
  parseSignedMove,
  parseThreadOrderRequest,
  SANDBOX_PATHS,
  type SignedMove,
  signedMoveProblem,
  type ThreadOrder,
  threadStateAt,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import { json, wire } from './agent-folder.js'
import { deployment, LOCK } from './sandbox-business.js'

const MANDATE = `0x${'cd'.repeat(32)}` as const
const ACCEPTED = `0x${'bb'.repeat(32)}`

const now = () => BigInt(Math.floor(Date.now() / 1000))

/**
 * Avow's mailbox for one thread order a business opens, on the paths a thread order takes. It keeps
 * a move only when the thread takes it, and moves the order on as each side reports, as Avow's does.
 * `held` is the account and mandate Avow holds for the buyer, where a test checks them.
 */
export function threadMailbox(
  buyer: string,
  held: { account: Address; mandateHash: Hex } = { account: LOCK, mandateHash: MANDATE },
  /** Whether the seller has accepted a reported reserve by now, which a read then shows. */
  accepts: () => boolean = () => true,
) {
  let order: ThreadOrder | null = null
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
  const accept = () => {
    if (order?.status !== 'reserved' || !accepts()) return
    order = { ...order, status: 'accepted', acceptedIn: ACCEPTED } as never
  }
  const answer = (path: string, body: Record<string, unknown>): Response => {
    if (path === SANDBOX_PATHS.threadOrders) {
      const request = parseThreadOrderRequest(body)
      if (!request) return json({ error: { reason: 'message.invalid', message: 'Bad' } }, 400)
      order = {
        orderId: request.orderId,
        thread: {
          base: request.base,
          buyer: { businessId: buyer, mandateHash: held.mandateHash },
          settlement: {
            arbiter: deployment.arbiter,
            day90SupplierShareBps: deployment.day90SupplierShareBps,
          },
          moves: [],
        },
        buyer: {
          businessId: buyer,
          account: held.account,
          lock: LOCK,
          chainId: deployment.chainId,
          mandateHash: held.mandateHash,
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
      order = { ...order, status: 'reserved', reserve } as never
      const reserved = wire(order)
      // Unless a test holds it back, the seller accepts as soon as the reserve is reported, which
      // the next read shows.
      accept()
      return json(reserved)
    }
    accept()
    if (path === SANDBOX_PATHS.threadOrder(order.orderId)) return json(wire(order))
    return json({ error: { reason: 'request.invalid', message: `No route ${path}` } }, 404)
  }
  return { answer, order: () => order, reported }
}
