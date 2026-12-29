import type { HeldBuy, Seeing } from '../sandbox/held-price.js'
import type { AskedChange } from '../sandbox/requests.js'
import type { SandboxServices, ServiceBuyOutcome } from '../sandbox/services.js'
import {
  awaitingPersonSentence,
  personFacts,
  type Telling,
  unapprovedSentence,
} from './person-words.js'
import type { ToolAnswer } from './tool-answer.js'

/** A buy this server sees through, which a later call reads. */
export interface BuyRun {
  ended: ServiceBuyOutcome | null
  failed: { error: unknown } | null
  /** The request the booking waits on, once the mandate handed it to a person. */
  asked: AskedChange | null
  /** Whether a person approved it while its seller held the price, so their minutes passed since. */
  held?: boolean
}

/** One booking a person decides while its seller holds the price, from the ask to its order. */
interface HeldRun extends BuyRun {
  orderId: string | null
  result: HeldBuy | null
}

/** What a tool hears of a booking at a held price: its order, or an answer while there's none. */
export type HeldAnswer = { orderId: string } | { answer: ToolAnswer }

/**
 * The bookings this server's person decides while a seller holds its price. Each runs past the tool
 * call that asked, so the agent books by itself once they approve, and one a server stopped in the
 * middle of is picked up from the folder by its request's id. Once its order is sent, the order
 * tool reads the same run, so no order is ever seen through twice.
 */
export function heldBookings(o: {
  services: () => Promise<SandboxServices>
  /** The orders this server sees through, by id, which a run joins once its order is sent. */
  buying: Map<string, BuyRun>
  /** Sees a run through past its call, and stops it with the server. */
  seeing: (run: (signal: AbortSignal) => Promise<void>) => void
  askLead: (asked: AskedChange) => Promise<{ lead: string; opened: boolean }>
  /** What the sellers are called and the time where the person is. */
  telling: () => Promise<Telling>
  pollEvery?: number
  /** How long a call waits before it answers with where the booking stands, in milliseconds. */
  wait: number
}) {
  const runs = new Map<string, HeldRun>()

  function start(buy: (see: Seeing) => Promise<HeldBuy>): HeldRun {
    const run: HeldRun = {
      ended: null,
      failed: null,
      asked: null,
      held: true,
      orderId: null,
      result: null,
    }
    o.seeing((signal) =>
      buy({
        signal,
        ...(o.pollEvery ? { pollEvery: o.pollEvery } : {}),
        onStep: (step) => {
          if (step.step === 'asked') {
            run.asked = step.asked
            runs.set(step.asked.request.id, run)
          } else if (step.step === 'ordered') {
            run.asked = null
            run.orderId = step.order.orderId
            o.buying.set(run.orderId, run)
          }
        },
      }).then(
        (result) => {
          run.result = result
          if (result.kind === 'ordered') run.ended = result.outcome
        },
        (error: unknown) => {
          run.failed = { error }
        },
      ),
    )
    return run
  }

  const until = async (done: () => boolean, wait: number) => {
    const started = Date.now()
    while (!done() && Date.now() - started < wait) {
      await new Promise((next) => setTimeout(next, Math.min(250, wait)).unref())
    }
  }

  async function answerOf(run: HeldRun): Promise<HeldAnswer | null> {
    if (run.orderId) return { orderId: run.orderId }
    if (run.failed) throw run.failed.error
    if (run.result?.kind === 'no_hold') return null
    if (run.result?.kind === 'unapproved') {
      const { asked } = run.result
      return {
        answer: {
          text: unapprovedSentence(asked, await o.telling()),
          structured: { status: 'unapproved', approval: personFacts(asked) },
          isError: false,
        },
      }
    }
    const { asked } = run
    // The person has their link by now, unless the seller or Avow is still being asked.
    if (!asked) {
      return {
        answer: {
          text: 'The seller is still being asked to hold its price, and nothing is booked yet. Make the same call again to hear where it got to.',
          structured: { status: 'asking_seller' },
          isError: false,
        },
      }
    }
    const { lead, opened } = await o.askLead(asked)
    return {
      answer: {
        text: `${lead}\n\n${awaitingPersonSentence(asked, await o.telling())} The seller holds its price until then, and holds no stock. Call confirm_booking with request ${asked.request.id} to hear where it got to.`,
        structured: { status: 'needs_administrator', approval: { ...personFacts(asked), opened } },
        isError: false,
      },
    }
  }

  /** What a call hears of a booking it just started, once there's something to say. */
  async function firstAnswer(run: HeldRun): Promise<HeldAnswer | null> {
    // A seller has half a minute to answer, and no answer here can leave the call without one.
    await until(() => !!(run.asked || run.orderId || run.failed || run.result), SELLER_ANSWERS_MS)
    return answerOf(run)
  }

  return {
    /**
     * Asks the seller to hold its price and the person to decide, and answers with their link at
     * once. Null when the seller holds none, so the caller orders the usual way.
     */
    async buy(
      mine: SandboxServices,
      booking: Omit<Parameters<SandboxServices['buyAtHeldPrice']>[0], keyof Seeing>,
    ): Promise<HeldAnswer | null> {
      return firstAnswer(start((see) => mine.buyAtHeldPrice({ ...booking, ...see })))
    },
    /** Does the same for a plain order, and answers null too when no person has to decide it. */
    async order(
      mine: SandboxServices,
      booking: Omit<Parameters<SandboxServices['orderAtHeldPrice']>[0], keyof Seeing>,
    ): Promise<HeldAnswer | null> {
      return firstAnswer(start((see) => mine.orderAtHeldPrice({ ...booking, ...see })))
    },
    /** Sees a kept request's booking through, unless a run here does. One that failed starts again. */
    async follow(requestId: string): Promise<void> {
      const run = runs.get(requestId)
      if (run && !run.failed) return
      const mine = await o.services()
      if (await mine.heldPriceBooking(requestId)) {
        runs.set(
          requestId,
          start((see) => mine.carryHeldPrice(requestId, see)),
        )
      }
    },
    /** Where a request's booking got to, or null when it's about no booking at a held price. */
    async carryOn(
      requestId: string,
      /** Whether to answer with the person's link at once, as for a booking just put to them. */
      how: { linkFirst?: boolean; wait?: number } = {},
    ): Promise<HeldAnswer | null> {
      let run = runs.get(requestId)
      // One that stopped on an error is picked up from the folder again.
      if (!run || run.failed) {
        const mine = await o.services()
        if (!(await mine.heldPriceBooking(requestId))) {
          if (run?.orderId) return { orderId: run.orderId }
          return null
        }
        run = start((see) => mine.carryHeldPrice(requestId, see))
        runs.set(requestId, run)
      }
      const at = run
      const asked = () => how.linkFirst === true && at.asked !== null
      await until(() => !!(at.orderId || at.failed || at.result || asked()), how.wait ?? o.wait)
      return answerOf(at)
    },
  }
}

/** The seller's own half minute to answer, with time for Avow to take the two asks. */
const SELLER_ANSWERS_MS = 60_000
