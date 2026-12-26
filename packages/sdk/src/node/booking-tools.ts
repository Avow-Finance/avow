import {
  bookingRequestMismatch,
  canonicalJson,
  GPU_RESERVATION,
  type GpuReservationTerms,
  offerVersionId,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  type SandboxTool,
  type ServiceOfferVersion,
  shownText,
  toWire,
} from '@avow-finance/spec'
import { type JsonFacts, wireFacts } from '../json-facts.js'
import {
  AwaitingAdministrator,
  BookingNotCovered,
  PREFLIGHT_UNCHECKED,
  Refusal,
  type SandboxAgent,
  type SandboxCommitment,
} from '../sandbox/agent.js'
import { AlreadyBought, PurchaseUnknown } from '../sandbox/intents.js'
import { changeWords } from '../sandbox/requests.js'
import { bookedHeadFacts, bookedHeadLines, commitmentHead } from './booked-report.js'
import { readConfirm, readGpuRequest, readServiceRequest } from './booking-input.js'
import {
  awaitingSentence,
  cardOf,
  cardOptions,
  cardSentences,
  momentOf,
  type NoFit,
  noFitSentence,
  optionSentence,
  refusalWords,
  refuserOf,
  retryFacts,
} from './booking-words.js'
import { type NamedIntent, readIntentArgs } from './intent-input.js'
import { refusedAnswer } from './next-step.js'
import { type Claim, pendingBookings } from './pending-bookings.js'
import { readSharedOffer } from './services.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The MCP server's tools for a booking or an order a person confirms: `book` and `check` with a
 * person's constraints, `order` with a service's, and `confirm_booking`. They read their input at
 * `booking-input.ts`, hold cards in one store and say what they found with `booking-words.ts`.
 */
export function bookingTools(deps: {
  clock: () => bigint
  /** The agent, opened for a tool's run. */
  open: (tool: SandboxTool) => Promise<SandboxAgent>
  /**
   * Sends a card's order built at the card's moment, through the one send `order` uses, or says
   * which order is already open for the same offer and quantity, built at another moment.
   */
  sendCard: (
    o: {
      offer: ServiceOfferVersion
      quantity: number
      builtAt: bigint
    } & NamedIntent,
  ) => Promise<{ orderId: string } | { open: string }>
  /** Carries an order on and sees it through, as `order` with an order's id does. */
  carryOn: (orderId: string) => Promise<ToolAnswer>
  /**
   * Carries on the order a request asked a person about, or null for a GPU booking, which is
   * funded here.
   */
  carryBooking: (requestId: string) => Promise<ToolAnswer | null>
  /** What became of a booking whose approval Avow already took, or null when it took none. */
  afterReserve: (requestId: string) => Promise<ToolAnswer | null>
  screen: () => string | null
  /**
   * How an answer about a booking just put to the administrator opens, with its link, and whether
   * its page opened in the person's browser.
   */
  askLead: (asked: AwaitingAdministrator['asked']) => Promise<{ lead: string; opened: boolean }>
}) {
  const { clock, open, screen } = deps
  const held = pendingBookings(clock)

  /** The answer when nothing reached a card, with what missed and what the mandate refused. */
  const noFit = (found: NoFit, extra: JsonFacts = {}): ToolAnswer => ({
    text: noFitSentence(found),
    structured: {
      status: 'no_fit',
      seen: found.seen,
      fitting: found.fitting,
      missedBy: found.missedBy,
      what: found.what,
      refusedBy: found.refusedBy && {
        code: found.refusedBy.code,
        layer: found.refusedBy.layer,
        by: refuserOf(found.refusedBy.layer),
      },
      unlisted: found.unlisted,
      ...extra,
    },
    isError: false,
  })

  /**
   * The quotes that carry out what the person asked for, each allowed by the mandate. `book`
   * holds them for a Confirm and `check` only shows them. Neither books anything.
   */
  async function quoteGpu(tool: 'check' | 'book', args: Record<string, unknown>) {
    const { request, zone, supplier } = readGpuRequest(args, clock())
    const agent = await open(tool)
    if (supplier !== null && !(await agent.bookable()).some((s) => s.id === supplier)) {
      throw new RangeError(
        `Your mandate doesn't let your agent book with ${supplier}, so nothing was asked`,
      )
    }
    const found = await agent.quoteGpu(request, supplier === null ? {} : { supplier })
    const startAt = momentOf(request.startAt, zone)
    if (found.quotes.length === 0) {
      return noFit({ ...found, what: 'booked' }, { startAt, screen: screen() })
    }
    if (tool === 'check') {
      const options = cardOptions(found.quotes, zone, clock())
      return {
        text: [
          `${options.length} quote${options.length === 1 ? '' : 's'} fit, starting ${startAt.local}, which is ${startAt.utc}. Nothing was booked.`,
          ...options.map(optionSentence),
          'Call book with the same constraints for a card your person confirms.',
        ].join(' '),
        structured: { status: 'quoted', startAt, options, unchecked: [...PREFLIGHT_UNCHECKED] },
        isError: false,
      }
    }
    const pending = held.hold({ kind: 'gpu', request, zone, quotes: found.quotes })
    return { text: cardSentences(pending), structured: cardOf(pending), isError: false }
  }

  /**
   * An order from what the person asked for: the terms its offer builds now, held to the request
   * and checked against the mandate, put on a card. A card shows it only when the mandate allows
   * it, as with GPUs. It sends nothing.
   */
  async function quoteOrder(args: Record<string, unknown>): Promise<ToolAnswer> {
    const offer = readSharedOffer(args.offer)
    if (!offer) throw new RangeError("Give the offer, whole, as the supplier's agent gave it.")
    const { request, zone } = readServiceRequest(args, clock())
    const builtAt = clock()
    const agent = await open('check')
    const checked = await agent.checkOrder({
      offer,
      quantity: request.quantity,
      builtAt,
      forPerson: true,
    })
    const { terms } = checked
    if (!terms) {
      throw new RangeError(
        `The offer can't be ordered in that quantity${checked.passes ? '' : ` (${checked.code})`}.`,
      )
    }
    const missedBy = bookingRequestMismatch(request, terms)
    const none = { what: 'ordered' as const, seen: 1, unlisted: [] }
    if (missedBy) return noFit({ ...none, fitting: 0, missedBy, refusedBy: null })
    if (!checked.passes) {
      const { code, layer, amounts } = checked
      return noFit({ ...none, fitting: 1, missedBy: null, refusedBy: { code, layer, amounts } })
    }
    const quote = { supplier: offer.supplier, offer: offerVersionId(offer), terms }
    const pending = held.hold({
      kind: 'service',
      zone,
      request,
      offer,
      builtAt,
      quotes: [
        {
          ...quote,
          preflight: { passes: true, needsAdministrator: checked.needsAdministrator === true },
        },
      ],
    })
    return { text: cardSentences(pending), structured: cardOf(pending), isError: false }
  }

  /** Books exactly the quote on a card, once, or a booking the administrator approved. */
  async function confirm(args: Record<string, unknown>): Promise<ToolAnswer> {
    const read = readConfirm(args)
    if (read.kind === 'approved') return bookApproved(read.request)
    const { pending: id, choice } = read
    // Claimed in one step, so of two Confirms at once only one gets the card.
    const claim = held.claim(id, choice)
    if (claim.kind === 'gone') {
      return {
        text: `There's no pending booking ${id} to book. It lapsed, was booked already or was never given, so nothing was booked. Call book again for a new card, and book only once your person confirms that one.`,
        structured: { status: 'expired', pending: id },
        isError: false,
      }
    }
    if (claim.kind === 'needs_choice') {
      const n = claim.pending.quotes.length
      return {
        text: `The card shows ${n} option${n === 1 ? '' : 's'}, so ask your person which one they want and call confirm_booking with pending ${id} and that choice, from 1 to ${n}. Nothing was booked.`,
        structured: { ...cardOf(claim.pending), status: 'needs_choice' },
        isError: false,
      }
    }
    const intent = readIntentArgs(args)
    try {
      return await (claim.kind === 'service' ? sendOrder(claim, intent) : bookGpu(claim, intent))
    } catch (error) {
      // Nothing was sent, so the card stands for the person's word on buying another.
      if (error instanceof AlreadyBought || error instanceof PurchaseUnknown) {
        held.restore(claim.pending)
      }
      throw error
    }
  }

  /**
   * Sends the order on a card, built at the moment the card was, so the seller's quote has to
   * carry exactly the terms the card showed, and sees it through as `order` does.
   */
  async function sendOrder(
    { pending: p, quote }: Extract<Claim, { kind: 'service' }>,
    intent: NamedIntent,
  ): Promise<ToolAnswer> {
    // Refused before anything is sent, so the card stands for another try while it lasts.
    const refuse = (r: {
      code: ReasonCode
      layer: RefusalLayer
      amounts: RefusalAmounts | null
    }) => {
      const kept = held.restore(p)
      const sentence = refusalWords(r)
      return refusedAnswer(
        {
          text: `Refused by ${r.layer === 'sdk' ? 'the SDK' : r.layer}, with reason code ${r.code}. ${sentence} Nothing was sent${kept ? ', and the card stands until it lapses' : ', so call order again for a new card'}.`,
          structured: {
            status: 'refused',
            cardStands: kept,
            pending: p.id,
            code: r.code,
            layer: r.layer,
            sentence,
          },
          isError: false,
        },
        r.code,
      )
    }
    if (!quote.preflight.passes) return refuse(quote.preflight)
    // The mandate is checked again now, on the terms the offer builds at the card's moment, which
    // have to be the card's own and carry out the request, before the SDK signs the order.
    const agent = await open('check')
    const again = await agent.checkOrder({
      offer: p.offer,
      quantity: p.request.quantity,
      builtAt: p.builtAt,
      forPerson: true,
    })
    if (!again.passes) return refuse(again)
    const sdk = (code: ReasonCode) => refuse({ code, layer: 'sdk', amounts: null })
    if (canonicalJson(toWire(again.terms)) !== canonicalJson(toWire(quote.terms))) {
      return sdk('booking.terms_changed')
    }
    const mismatch = bookingRequestMismatch(p.request, again.terms)
    if (mismatch) return sdk(mismatch)
    const sent = await deps.sendCard({
      offer: p.offer,
      quantity: p.request.quantity,
      builtAt: p.builtAt,
      ...intent,
    })
    // An order for the same offer and quantity is open already, so a second isn't sent.
    if ('open' in sent) return refuse({ code: 'order.already_open', layer: 'sdk', amounts: null })
    const answer = await deps.carryOn(sent.orderId)
    return {
      ...answer,
      text: `Ordered as your person confirmed. ${answer.text}`,
      structured: { ...answer.structured, pending: p.id },
    }
  }

  /** Books the GPU quote picked, with the request beside it for the SDK to hold. */
  async function bookGpu(
    { pending: p, quote, choice }: Extract<Claim, { kind: 'gpu' }>,
    intent: NamedIntent,
  ): Promise<ToolAnswer> {
    const agent = await open('book')
    const startAt = momentOf(quote.terms.subject.windowStart, p.zone)
    const extra = { pending: p.id, choice, supplier: quote.supplier, offer: quote.offer }
    try {
      const c = await agent.bookTerms({
        supplier: quote.supplier,
        terms: quote.terms,
        request: p.request,
        ...intent,
      })
      return await committed(
        c,
        { terms: quote.terms, supplier: quote.supplier },
        `Booked option ${choice} as your person confirmed`,
        startAt,
        extra,
      )
    } catch (error) {
      if (error instanceof AwaitingAdministrator) {
        const { request, link } = error.asked
        const { lead, opened } = await deps.askLead(error.asked)
        return {
          text: `${lead}\n\n${awaitingSentence(link, request.id)}`,
          structured: {
            status: 'needs_administrator',
            opened,
            ...extra,
            request: request.id,
            state: request.status.state,
            link,
            expiresAt: Number(request.expiresAt),
            change: { ...changeWords(request) },
            startAt,
            screen: screen(),
          },
          isError: false,
        }
      }
      // The SDK refuses before anything is signed, so the card stands for another try, unless it
      // lapsed while the booking ran.
      return refused(error, (e) => e.layer === 'sdk' && held.restore(p), { pending: p.id })
    }
  }

  /** Books a booking the administrator approved, from the folder where it waited. */
  async function bookApproved(requestId: string): Promise<ToolAnswer> {
    const carried = await deps.carryBooking(requestId)
    if (carried) return carried
    const agent = await open('book')
    try {
      const c = await agent.confirmBooking(requestId)
      // Only a GPU booking waits on the administrator, so the commitment's terms are one.
      const terms = c.commitment.terms
      if (terms.template !== GPU_RESERVATION)
        throw new Error('A booking that waited was no GPU booking')
      // The folder keeps no zone with the booking, so the start is said in UTC alone.
      const startAt = momentOf(terms.subject.windowStart, 'UTC')
      const booking = { terms, supplier: c.commitment.supplier.businessId }
      return await committed(c, booking, 'Booked as your administrator approved', startAt, {
        request: requestId,
      })
    } catch (error) {
      if (error instanceof BookingNotCovered) {
        // A used approval means a reserve was approved, so the purchase and the lock say the rest.
        const after = error.state === 'active' ? await deps.afterReserve(requestId) : null
        if (after) return after
        return {
          text: `${error.message} Call request_status with request ${requestId} to see where it stands, or book again for a new card.`,
          structured: {
            status: 'refused',
            request: requestId,
            state: error.state,
            sentence: error.message,
            screen: screen(),
          },
          isError: false,
        }
      }
      return refused(error, () => false, { request: requestId })
    }
  }

  /** What the agent says once a booking is funded, with the open verifier's checks. */
  async function committed(
    c: SandboxCommitment,
    booking: { terms: GpuReservationTerms; supplier: string },
    lead: string,
    startAt: ReturnType<typeof momentOf>,
    extra: JsonFacts,
  ): Promise<ToolAnswer> {
    const { resource } = booking.terms.subject
    const { supplier } = booking
    const checks = await c.verify()
    const passed = checks.filter((k) => k.passed).length
    // The supplier accepts later, before the window opens, so the report says it's awaited.
    const head = commitmentHead(c, 'awaited')
    return {
      text: [
        ...bookedHeadLines(head),
        `${lead}: ${resource.count} ${shownText(resource.gpu)} with ${supplier} from ${startAt.local === `${startAt.utc} (UTC)` ? startAt.utc : `${startAt.local}, which is ${startAt.utc}`}, backed by the reserve in your business's lock.`,
        `On this machine the open verifier passed ${passed} of ${checks.length} checks. The supplier accepts on the lock before the window opens, and the commitments tool shows when it does.`,
        `Anyone can check the commitment against the chain at ${c.link}`,
      ].join(' '),
      structured: {
        status: 'committed',
        supplier,
        ...extra,
        reserve: c.amount,
        startAt,
        checks: checks.map((k) => ({ ...k })),
        reference: wireFacts(c.reference),
        link: c.link,
        ...bookedHeadFacts(head),
        left: c.left,
        screen: screen(),
      },
      isError: false,
    }
  }

  /** A refusal as the tools answer it, saying whether the card still stands. */
  function refused(error: unknown, restore: (e: Refusal) => boolean, extra: JsonFacts): ToolAnswer {
    if (!(error instanceof Refusal)) throw error
    const failed = error.layer === 'unknown'
    const kept = restore(error)
    const sentence =
      error.code === 'approval.human_required'
        ? refusalWords({ ...error, amounts: error.amounts })
        : error.message
    return refusedAnswer(
      {
        text: `${failed ? 'The booking failed' : `Refused by ${error.layer === 'sdk' ? 'the SDK' : error.layer}`}, with reason code ${error.code}. ${sentence} ${kept ? 'Nothing was signed, so the card stands until it lapses.' : 'Nothing on this card can be booked again, so call book for a new one.'}`,
        structured: {
          status: failed ? 'failed' : 'refused',
          cardStands: kept,
          ...extra,
          code: error.code,
          layer: error.layer,
          sentence,
          ...retryFacts(error, error.resumesAt),
          screen: screen(),
        },
        isError: false,
      },
      error.code,
    )
  }

  return { quoteGpu, quoteOrder, confirm }
}
