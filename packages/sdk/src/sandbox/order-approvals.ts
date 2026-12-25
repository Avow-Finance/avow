import {
  type ApprovalRequest,
  bookingRequestCovers,
  type HumanApproval,
  isApprovalRequestId,
  type ReasonCode,
  type Signed,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { PreparedBooking, PrepareResult } from '../agent.js'
import { AvowApiError } from '../http.js'
import { AwaitingAdministrator } from './agent.js'
import { askForChange, bookingAsk, type RequestContext, readOwnRequest } from './requests.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * Putting an order the mandate hands to a person to the administrator: a service order's quote or
 * an agreed thread, whose supplier has already signed the exact terms. The agent signs its side
 * and asks once for each commitment, with a `booking` request. The order stays open meanwhile and
 * is carried on with `resume`. An approval is good for that one reserve, and a decline ends it.
 *
 * An agent whose key can spend funds the reserve with the approval. One whose key only signs waits
 * for the person's passkey to fund it, which the lock shows.
 */

/** A request the folder made about one commitment, kept until the seller's agreement expires. */
interface OrderAsk {
  commitmentId: Hex
  requestId: string
  expiry: bigint
}

/** What a person decided: the approval to fund with, or why nothing will be funded. */
export type OrderDecision =
  | { ok: true; humanApproval: Signed<HumanApproval>; asked: AwaitingAdministrator['asked'] }
  | { ok: false; reason: ReasonCode }

async function load(store: SandboxStore): Promise<OrderAsk[]> {
  const text = await store.read('order-approvals')
  if (text === null) return []
  const { asks } = readJson(text, 'order-approvals')
  return (Array.isArray(asks) ? asks : []).flatMap((a: unknown) =>
    isRecord(a) &&
    typeof a.commitmentId === 'string' &&
    /^0x[0-9a-f]{64}$/.test(a.commitmentId) &&
    typeof a.requestId === 'string' &&
    isApprovalRequestId(a.requestId) &&
    typeof a.expiry === 'string' &&
    /^[0-9]{1,15}$/.test(a.expiry)
      ? [
          {
            commitmentId: a.commitmentId as Hex,
            requestId: a.requestId,
            expiry: BigInt(a.expiry),
          },
        ]
      : [],
  )
}

/** Why a request that no longer waits funds nothing, as the agent and its person hear it. */
function endedAs({ status }: ApprovalRequest): ReasonCode {
  if (status.state === 'expired') return 'approval_request.expired'
  if (status.state === 'stale') return 'approval_request.stale'
  // Declined, so the mandate still asks for a person who said no.
  return 'approval.human_required'
}

/** Whether the person's passkey already sent the reserve, which the lock shows once it lands. */
const passkeyFunded = ({ status }: ApprovalRequest) =>
  status.state === 'active' && status.transaction !== null

export function orderApprovals(store: SandboxStore, asking: RequestContext, now: () => bigint) {
  const keep = (ask: OrderAsk) =>
    inTurn(store, async () => {
      const others = (await load(store)).filter(
        (a) => a.commitmentId !== ask.commitmentId && a.expiry > now(),
      )
      await write(store, 'order-approvals', {
        asks: [...others, ask].map((a) => ({ ...a, expiry: a.expiry.toString() })),
      })
    })

  async function ask(prepared: PreparedBooking): Promise<never> {
    const asked = await askForChange(asking, bookingAsk(prepared))
    const { commitmentId, expiry } = prepared.agreement.message
    await keep({
      commitmentId: commitmentId.toLowerCase() as Hex,
      requestId: asked.request.id,
      expiry,
    })
    throw new AwaitingAdministrator(asked)
  }

  /**
   * Where a person stands on one commitment under the mandate its agreement names. It asks when
   * the folder never did, and throws `AwaitingAdministrator` while they haven't decided. A refusal
   * of the ask by Avow, such as a business that lets its agents ask about no booking, is returned.
   */
  async function decide(o: {
    commitmentId: Hex
    mandateHash: Hex
    prepare(): Promise<PrepareResult>
  }): Promise<OrderDecision> {
    const id = o.commitmentId.toLowerCase()
    const kept = (await load(store)).find((a) => a.commitmentId === id)
    if (!kept) {
      const ready = await o.prepare()
      if (!ready.ok) return ready
      try {
        return await ask(ready.prepared)
      } catch (error) {
        if (error instanceof AvowApiError && error.definite && error.reason) {
          return { ok: false, reason: error.reason }
        }
        throw error
      }
    }
    const asked = await readOwnRequest(asking, kept.requestId)
    const { request } = asked
    if (request.status.state === 'waiting' || passkeyFunded(request)) {
      throw new AwaitingAdministrator(asked)
    }
    return bookingRequestCovers(request, o.mandateHash, now())
      ? { ok: true, humanApproval: request.humanApproval as Signed<HumanApproval>, asked }
      : { ok: false, reason: endedAs(request) }
  }

  return { decide }
}
