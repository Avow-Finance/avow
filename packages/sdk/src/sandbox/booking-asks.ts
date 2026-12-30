import {
  type ApprovalRequest,
  type AvowDomain,
  bookingApprovalLapse,
  bookingRequestCovers,
  type HumanApproval,
  type MandateChain,
  passkeyFundedIn,
  type ReasonCode,
  type Signed,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import type { SignedQuote } from '../agent.js'
import { AvowApiError } from '../http.js'
import { pause } from './connect.js'
import { heldOrderEnded, heldRequestFor } from './held-bookings.js'
import type { HeldMoney } from './held-money.js'
import type { MailboxContext } from './mailbox-context.js'
import { type AskedChange, askForChange, bookingAsk, readOwnRequest } from './requests.js'
import type { SandboxStore } from './store.js'
import { dropWaitingBooking, keepWaitingBooking, requestForBooking } from './waiting-bookings.js'

/**
 * How an order from a seller's agent, fixed-price or bargained, is put to the administrator when
 * the mandate hands it to a person. The ask names exactly the booking both agents signed, after
 * every limit passed, and the folder keeps it, so carrying the order on finds the approval. Asking
 * only asks: the administrator decides with their passkey on the page the link opens, and an
 * approval lifts no limit, since the mandate check and Avow's API run every one again.
 */

/** A reserve that wasn't made, with the request it waits on when a person has to approve it. */
export interface Unreserved {
  ok: false
  reason: ReasonCode
  asked?: AskedChange
  /** What its commitment holds, read from the lock as the reserve was refused. */
  money: HeldMoney
  /** When the agent can ask its person about this again, where Avow says, in unix seconds. */
  askAgainAt?: bigint
}

/** What became of an ask, with the person's approval when it covers funding the booking. */
export interface Decided {
  asked: AskedChange
  humanApproval?: Signed<HumanApproval>
  /** Avow already approved the reserve on this approval, so it can be on its way to the lock. */
  used?: true
  /** The transaction the person's passkey funded the reserve in, which Avow read on the lock. */
  fundedIn?: Hex
}

/** Whether a reserve was made for a quote. */
/** `holds` is whether the lock holds the money now, which an earlier run's reserve may not. */
export type Reserved = { ok: true; fundedIn: Hex | null; holds: boolean } | Unreserved

/** How a caller follows an ask while the administrator decides. */
export interface AskSeeing {
  /** Hears the request once it waits on the administrator, with the link they decide it on. */
  onAsked?: (asked: AskedChange) => void
  /** How often the request is read while it waits, in milliseconds. */
  pollEvery?: number
  /** Stops waiting. The ask stands, and the next run on the same booking finds it. */
  signal?: AbortSignal
}

/**
 * Whether a booking's request can still go either way: a person hasn't decided it, or their passkey
 * sent the reserve and it hasn't landed yet.
 */
export const isUndecided = ({ status }: ApprovalRequest): boolean =>
  status.state === 'waiting' || status.state === 'executing'

export function bookingAsks(o: {
  context: Pick<
    MailboxContext,
    'agentKey' | 'deployment' | 'send' | 'prepareQuote' | 'acting' | 'sameItem' | 'signsOnly'
  >
  store: SandboxStore
  domain: AvowDomain
  now: () => bigint
}) {
  const { context, store, domain } = o
  const asking = {
    apiUrl: context.deployment.apiUrl,
    agentKey: context.agentKey,
    domain,
    send: context.send,
  }

  /**
   * Asks the administrator about one quote, signed here as the buyer, and keeps it, or answers why
   * nobody was asked. A refusal by Avow, such as for a business that lets its agents ask about no
   * booking, is the reserve's own reason.
   */
  async function ask(
    quote: SignedQuote,
    acting: Promise<MandateChain>,
  ): Promise<Omit<Unreserved, 'money'> | null> {
    const ready = await context.prepareQuote(quote, acting)
    if (!ready.ok) return ready
    let asked: AskedChange
    try {
      asked = await askForChange(asking, bookingAsk(ready.prepared))
    } catch (error) {
      if (!(error instanceof AvowApiError) || !error.definite || error.reason === null) throw error
      return {
        ok: false,
        reason: error.reason,
        ...(error.askAgainAt === null ? {} : { askAgainAt: error.askAgainAt }),
      }
    }
    const waiting = { requestId: asked.request.id, prepared: ready.prepared }
    await keepWaitingBooking(store, domain, waiting, o.now())
    return null
  }

  /** The request that asks about a commitment, at a seller's agreement or at a price it holds. */
  const requestOf = async (commitmentId: Hex): Promise<string | null> =>
    (await requestForBooking(store, domain, commitmentId)) ??
    (await heldRequestFor(store, commitmentId))

  /**
   * What the administrator decided about a commitment the folder asked about, waiting while they
   * haven't, or null when nobody was asked. It carries their approval only when that covers funding
   * the booking under the mandate the agent holds now. One Avow already took for the reserve comes
   * back as `used`, since a run that stopped there may have money on its way to the lock. Any other
   * answer lets the ask go. A booking the person's passkey funds waits until its reserve landed, and
   * comes back with that transaction in place of an approval.
   */
  async function decided(commitmentId: Hex, see: AskSeeing): Promise<Decided | null> {
    const id = await requestOf(commitmentId)
    if (id === null) return null
    const read = async () => context.sameItem.explained(await readOwnRequest(asking, id))
    let asked = await read()
    if (asked.request.status.state === 'waiting') see.onAsked?.(asked)
    while (isUndecided(asked.request)) {
      await pause(see.pollEvery ?? 3000, see.signal)
      asked = await read()
    }
    // A yes or a no changes what the same item asks, so the next check reads it afresh.
    context.sameItem.decided()
    const { request } = asked
    const fundedIn = passkeyFundedIn(request)
    if (fundedIn !== null) return { asked, fundedIn }
    if (request.status.state === 'approved') {
      const { hash } = (await context.acting()).current
      if (bookingRequestCovers(request, hash, o.now())) {
        return { asked, humanApproval: request.humanApproval }
      }
    }
    if (request.kind === 'booking' && request.status.state === 'active' && request.humanApproval) {
      return { asked, humanApproval: request.humanApproval, used: true }
    }
    await dropWaitingBooking(store, domain, id)
    return { asked }
  }

  /**
   * Whether Avow already approved a commitment's reserve on a person's approval of it, or null when
   * nobody was asked about it. Where a person's passkey funds the reserve, the page can hold Avow's
   * approval while the request still waits, so only a request that was used says anything.
   */
  async function used(commitmentId: Hex): Promise<boolean | null> {
    const id = await requestOf(commitmentId)
    if (id === null) return null
    const { state } = (await readOwnRequest(asking, id)).request.status
    if (state === 'active' || state === 'executing') return true
    return (await context.signsOnly().catch(() => true)) ? null : false
  }

  /**
   * When Avow's approval of a booking a passkey funds ends at the latest, or null for one the agent
   * funds or nobody was asked about.
   */
  async function passkeyUntil(commitmentId: Hex): Promise<bigint | null> {
    const id = await requestOf(commitmentId)
    if (id === null || !(await context.signsOnly().catch(() => false))) return null
    const { request } = await readOwnRequest(asking, id)
    return request.kind === 'booking' ? bookingApprovalLapse(request.terms) : null
  }

  /** The transaction the person's passkey funded a commitment in, or null for none this folder asked about. */
  async function paidIn(commitmentId: Hex): Promise<Hex | null> {
    const id = await requestOf(commitmentId)
    return id === null ? null : passkeyFundedIn((await readOwnRequest(asking, id)).request)
  }

  /** Lets the ask about a commitment go, once its order or its thread has ended. */
  async function over(commitmentId: Hex): Promise<void> {
    const id = await requestForBooking(store, domain, commitmentId)
    if (id !== null) await dropWaitingBooking(store, domain, id)
    await heldOrderEnded(store, commitmentId)
  }

  return { ask, decided, used, paidIn, passkeyUntil, over }
}
