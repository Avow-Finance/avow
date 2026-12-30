import {
  type BookingTerms,
  bookingRequestCovers,
  describeReason,
  enforceableTerms,
  firmQuoteProblem,
  firmQuoteSignatureProblem,
  type HumanApproval,
  heldPriceLapse,
  isReasonCode,
  type MandateChain,
  passkeyFundedIn,
  proposedVersion,
  type QuotedBooking,
  SERVICE_CATEGORY,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type ServiceTerms,
  type Signed,
  type SupplierProfile,
  serviceOfferTerms,
  termsHash,
} from '@avow-finance/spec'
import { type Hex, isAddressEqual, toHex } from 'viem'
import { isUndecided } from './booking-asks.js'
import { pause } from './connect.js'
import type { FirmQuoteAsker } from './firm-quote-buying.js'
import { changeHeld, type HeldBooking, heldBooking } from './held-bookings.js'
import { type HeldMoney, settledMoney } from './held-money.js'
import { AlreadyBought, type BuyingIntent, type IntentDesk, unitsOf } from './intents.js'
import type { OrderClaim } from './order-claim.js'
import {
  type AskedChange,
  askForChange,
  heldBookingAsk,
  type RequestContext,
  readOwnRequest,
} from './requests.js'
import type { SameItemReader } from './same-item.js'
import type { ServiceBuyOutcome, ServiceBuyStep } from './services.js'
import { type SandboxStore, whileSending } from './store.js'

/**
 * A booking a person decides at a price its seller holds meanwhile. The buying agent fixes the
 * booking and asks the seller for one firm quote at its listed price, or at the price its
 * counter-offer named, which the seller's agent signs for up to `FIRM_QUOTE_HOLD_LASTS` or declines.
 * The administrator is asked about exactly that booking, and once they approve it the agent orders
 * it at the terms they read and funds it. Avow takes the ask only when the agent's own mandate hands
 * the booking to a person.
 *
 * A held price holds no stock and reserves nothing, so a seller can sell out while the person
 * decides. The order is then declined and nothing is held.
 */

/** What booking at a held price came to. */
export type HeldBuy =
  /** No seller held a price, so the booking goes the usual way, on the seller's own short quote. */
  | { kind: 'no_hold' }
  /** The administrator declined it, or left it to lapse, and nothing was ordered. */
  | {
      kind: 'unapproved'
      asked: AskedChange
      /** What its commitment holds, read from the lock as it ended. */
      money: HeldMoney
      /** How its order ended, where one went out before the person was asked. */
      outcome?: Extract<ServiceBuyOutcome, { ok: false }>
    }
  /** They approved it, and the order ended as `buy` says. */
  | { kind: 'ordered'; asked: AskedChange; outcome: ServiceBuyOutcome }

/** What booking at a held price uses, which `sandboxServices` hands in. */
export interface HeldPriceDeps {
  store: SandboxStore
  settlement: ServiceSettlement
  asking: RequestContext
  asker: FirmQuoteAsker
  acting(): Promise<MandateChain>
  supplierProfile(businessId: string): Promise<SupplierProfile>
  intents: Pick<IntentDesk, 'begin' | 'over' | 'waitsOn' | 'standing' | 'idOf'>
  /** Whether the agent's key only signs, so a person's passkey funds every booking it agrees. */
  signsOnly(): Promise<boolean>
  /** The order this folder already sent for a commitment and still sees through, or null. */
  orderFor(commitmentId: Hex): Promise<string | null>
  /** The claim of a request's booking, which lets the kept want it's for go, if there's one. */
  claimOf(requestId: string): OrderClaim
  /** Orders the approved booking and sees it through, as `buy` does for a setup's. */
  buy(
    o: (
      | {
          offer: ServiceOfferVersion
          quantity: number
          builtAt: bigint
          fixed: { commitmentId: Hex; salt: Hex }
          purchase?: string
          chosen?: string
          claim?: OrderClaim
        }
      | { resume: string }
    ) & { humanApproval?: Signed<HumanApproval> } & BuyingIntent &
      Seeing,
  ): Promise<ServiceBuyOutcome>
  /** What a booking's commitment holds of the business's money, by its own lock. */
  heldFor(booking: HeldBooking): Promise<HeldMoney>
  /** Why the same item asks about bookings, as Avow last answered. */
  sameItem: Pick<SameItemReader, 'explained' | 'decided'>
  now(): bigint
}

/** How a caller follows a booking at a held price, the ask first and then its order. */
export interface Seeing {
  onStep?: (step: ServiceBuyStep) => void
  /** Told once the store holds the booking, as its order or its ask, so a restart finds it. */
  onKept?: () => void
  pollEvery?: number
  signal?: AbortSignal
}

/** The booking to ask for: an offer's units, at the moment its deadlines were checked. */
export interface HeldAsk {
  offer: ServiceOfferVersion
  quantity: number
  /** The unit price and lead time to ask for, as a seller's counter-offer named them. The offer's own when left out. */
  terms?: { unitPrice: bigint; leadTime: bigint }
  builtAt?: bigint
  chosen?: string
  /** The minutes from UTC the person's want named, kept so later answers say their time. */
  offsetMinutes?: number
  claim?: OrderClaim
  /** Whether the held terms are still ones to ask a person about. Left out, any the checks pass are. */
  fits?: (terms: ServiceTerms) => boolean
  /**
   * Runs once the seller holds its price and before a person is asked, as to end the thread the
   * price was bargained in. When it throws, the held price is let go and nobody is asked.
   */
  onHeld?: () => Promise<void>
}

/** An order at a held price ended before anyone was asked, with why, such as a seller that sold out. */
export class HeldOrderEnded extends Error {
  constructor(readonly reason: string) {
    const why = isReasonCode(reason) ? describeReason(reason) : reason
    super(`The order at the price the seller held ended: ${why}.`)
    this.name = 'HeldOrderEnded'
  }
}

const random = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)))

/** How long a folder keeps a booking past its approval's lapse, so its order can be carried on. */
const KEPT_PAST_LAPSE = 3600n

export function heldPrices(deps: HeldPriceDeps) {
  const { store, asking } = deps

  /** The seller's firm quote at the price asked for, checked whole, or null when it held none. */
  async function hold({ offer, quantity, builtAt, terms: named, fits }: HeldAsk) {
    const fixed = { builtAt: builtAt ?? deps.now(), commitmentId: random(), salt: random() }
    const unitPrice = named?.unitPrice ?? offer.unitPrice
    const leadTime = named?.leadTime ?? offer.rules.leadTime
    const outcome = await deps.asker.ask({ offer, quantity, unitPrice, leadTime, ...fixed })
    if (outcome.kind !== 'quoted') return null
    const askId = outcome.askId ?? null
    const quote: QuotedBooking = { offer, signed: outcome.quote }
    const q = outcome.quote.message
    const seller = await deps.supplierProfile(offer.supplier)
    const terms = serviceOfferTerms(
      proposedVersion(offer, q),
      quantity,
      fixed.builtAt,
      deps.settlement,
    )
    const booking = {
      supplier: seller.businessId,
      payee: seller.payee,
      category: SERVICE_CATEGORY,
      commitmentId: fixed.commitmentId,
      salt: fixed.salt,
      terms,
      termsHash: termsHash(terms, fixed.salt),
      reserve: enforceableTerms(terms).reserve,
    }
    const at = { buyerKey: deps.asker.buyerKey, now: deps.now() }
    const sound =
      isAddressEqual(q.signingKey, seller.signingKey) &&
      q.unitPrice <= unitPrice &&
      firmQuoteProblem({ ...booking, quote }, at) === null &&
      (await firmQuoteSignatureProblem(outcome.quote, deps.asker.factory)) === null &&
      heldPriceLapse(q) > at.now &&
      (fits?.(terms) ?? true)
    if (!sound) {
      await letGo(askId)
      return null
    }
    const asked: BookingTerms = { ...booking, agreementExpiry: q.expiry }
    return {
      askId,
      quote,
      booking: asked,
      builtAt: fixed.builtAt,
      offer: proposedVersion(offer, q),
    }
  }

  /** Withdraws a firm quote nobody will use. One Avow can't be told about lapses by itself. */
  async function letGo(askId: string | null): Promise<void> {
    if (askId !== null) await deps.asker.withdraw?.(askId).catch(() => {})
  }

  /**
   * Asks the seller to hold its price, then the administrator to approve that one booking, which the
   * folder keeps for `carryOn`. Null, having asked no person, when the seller holds none.
   *
   * An agent whose key only signs orders at that price first and asks with the agreement both sides
   * signed, since the person's passkey funds the reserve as it approves and nothing could be signed
   * after it. The seller's agreement then stands as long as its firm quote.
   */
  async function ask(
    o: HeldAsk,
    intent: BuyingIntent,
    see: Pick<Seeing, 'signal' | 'onKept'> = {},
  ): Promise<AskedChange | null> {
    await o.claim?.check()
    const signsOnly = await deps.signsOnly()
    const held = await hold(o)
    if (!held) return null
    const { booking, quote, askId } = held
    const { commitmentId } = booking
    await o.onHeld?.().catch(async (error: unknown) => {
      await letGo(askId)
      throw error
    })
    if (signsOnly) return askOnOrder(held, o, intent, see)
    // One send at a time from a folder, so the same ask made at once finds this one and stops.
    return whileSending(store, async () => {
      // The want can go while the seller answers, and then nobody is asked.
      await o.claim?.check()
      // Registered as one purchase before anyone is asked, so the same ask finds it meanwhile.
      const { purchaseId } = await deps.intents.begin(
        {
          ask: unitsOf(o.offer, o.quantity),
          commitmentId,
          expiresAt: enforceableTerms(booking.terms).acceptBy,
          order: null,
        },
        intent,
      )
      const waits = await askForChange(asking, heldBookingAsk(booking, quote)).catch(
        async (error: unknown) => {
          await deps.intents.over(commitmentId)
          throw error
        },
      )
      const requestId = waits.request.id
      await keepHeld({ held, o, requestId, purchaseId })
      see.onKept?.()
      await deps.intents.waitsOn(commitmentId, requestId)
      await o.claim?.asked(requestId)
      return deps.sameItem.explained(waits)
    }).catch(async (error: unknown) => {
      await letGo(askId)
      throw error
    })
  }

  /**
   * Orders the booking at the price its seller holds, and stops once the administrator was asked
   * about the agreement both sides signed. The order stays kept, and `carryOn` sees it through. When
   * the order ended before anyone was asked, as when the seller turned it down, it's null, and the
   * caller buys the usual way. Where `onHeld` ended the thread the price came from, there's no usual
   * way left, so it throws a `HeldOrderEnded` with the order's own reason.
   */
  async function askOnOrder(
    held: NonNullable<Awaited<ReturnType<typeof hold>>>,
    o: HeldAsk,
    intent: BuyingIntent,
    { signal, onKept }: Pick<Seeing, 'signal' | 'onKept'>,
  ): Promise<AskedChange | null> {
    const { commitmentId, salt } = held.booking
    const stop = new AbortController()
    let asked: AskedChange | null = null
    try {
      const outcome = await deps.buy({
        ...intent,
        offer: held.offer,
        quantity: o.quantity,
        builtAt: held.builtAt,
        fixed: { commitmentId, salt },
        ...(o.chosen === undefined ? {} : { chosen: o.chosen }),
        ...(o.claim ? { claim: o.claim } : {}),
        onStep: (step) => {
          if (step.step === 'ordered') onKept?.()
          if (step.step !== 'asked') return
          asked = step.asked
          stop.abort()
        },
        signal: signal ? AbortSignal.any([stop.signal, signal]) : stop.signal,
      })
      // Decided or ended before this run heard it wait.
      if (!asked && !outcome.ok && 'asked' in outcome) asked = outcome.asked ?? null
      if (!asked && !outcome.ok && o.onHeld) throw new HeldOrderEnded(outcome.reason)
    } catch (error) {
      if (!asked) throw error
    }
    if (!asked) return null
    const waits: AskedChange = asked
    const purchaseId = await deps.intents.idOf(commitmentId)
    if (purchaseId === null) throw new Error("The order's purchase isn't kept in this folder.")
    await keepHeld({ held, o, requestId: waits.request.id, purchaseId })
    return waits
  }

  /** Keeps the booking a request asks about, and lets go of any past its approval's lapse. */
  const keepHeld = (k: {
    held: NonNullable<Awaited<ReturnType<typeof hold>>>
    o: HeldAsk
    requestId: string
    purchaseId: string
  }) =>
    changeHeld(store, (kept) => [
      ...kept.filter((b) => b.lapsesAt + KEPT_PAST_LAPSE > deps.now()),
      {
        requestId: k.requestId,
        askId: k.held.askId,
        offer: k.held.offer,
        quantity: k.o.quantity,
        builtAt: k.held.builtAt,
        commitmentId: k.held.booking.commitmentId,
        salt: k.held.booking.salt,
        purchaseId: k.purchaseId,
        chosen: k.o.chosen ?? null,
        offsetMinutes: k.o.offsetMinutes ?? null,
        lapsesAt: k.held.booking.agreementExpiry,
        ended: false,
      },
    ])

  /** Asks as `ask` does and books it once they approve, or answers `no_hold`. */
  async function book(o: HeldAsk, intent: BuyingIntent, see: Seeing = {}): Promise<HeldBuy> {
    const asked = await ask(o, intent, see)
    return asked ? carryOn(asked.request.id, see) : { kind: 'no_hold' }
  }

  /** What to throw for a booking whose order ended or went out before: where it stands now. */
  async function orderedBefore(kept: HeldBooking): Promise<Error> {
    const at = await deps.intents.standing(kept.purchaseId)
    return at?.standing
      ? new AlreadyBought(at.standing, deps.now(), null)
      : new Error(
          'The order for this booking ended before, so nothing new was sent. Call commitments to hear what this agent booked.',
        )
  }

  /**
   * Waits for the administrator's decision on a booking kept for a request, and books it once they
   * approve. Stopped while it waits, the booking stays for the next run to carry on, and one whose
   * order went out already is seen through by that order, so it's never funded twice.
   */
  async function carryOn(
    requestId: string,
    see: Seeing = {},
  ): Promise<Exclude<HeldBuy, { kind: 'no_hold' }>> {
    // Read from the folder each time, since the want can go while the person decides.
    const claim = deps.claimOf(requestId)
    // A caller can hand in its whole ask, so only what follows the booking goes on to its order.
    const { onStep, pollEvery, signal } = see
    const seeing: Seeing = {
      ...(onStep ? { onStep } : {}),
      ...(pollEvery === undefined ? {} : { pollEvery }),
      ...(signal ? { signal } : {}),
    }
    const kept = await heldBooking(store, requestId)
    if (!kept) throw new Error(`This folder keeps no booking at a held price for ${requestId}.`)
    if (kept.ended) throw await orderedBefore(kept)
    const read = async () => deps.sameItem.explained(await readOwnRequest(asking, requestId))
    let asked = await read()
    if (asked.request.status.state === 'waiting') see.onStep?.({ step: 'asked', asked })
    while (isUndecided(asked.request)) {
      await pause(see.pollEvery ?? 3000, see.signal)
      // A withdrawal, in this run or another of the folder's, ends it while it waits.
      if ((await heldBooking(store, requestId))?.ended !== false) throw await orderedBefore(kept)
      asked = await read()
    }
    deps.sameItem.decided()
    const { request } = asked
    const forget = () => changeHeld(store, (all) => all.filter((b) => b.requestId !== requestId))
    const { hash } = (await deps.acting()).current
    const covers = bookingRequestCovers(request, hash, deps.now()) ? request.humanApproval : null
    // An order that went out already finds the approval by itself, as any order kept here does.
    const sent = await deps.orderFor(kept.commitmentId)
    // An approval Avow already took means a reserve was approved for it, so what's said next comes
    // from the purchase and the lock, and the purchase is never let go here.
    if (!sent && request.status.state === 'active') throw await orderedBefore(kept)
    if (!sent && !covers) {
      // The request's word isn't enough to say what's held, since a passkey may have funded it.
      const money = settledMoney(await deps.heldFor(kept), kept.commitmentId)
      await forget()
      await deps.intents.over(kept.commitmentId)
      await letGo(kept.askId)
      return { kind: 'unapproved', asked, money }
    }
    // A run that stopped as the order went out may have left its want kept.
    if (sent) {
      await whileSending(store, () => claim.taken(sent))
    }
    const outcome = await deps.buy({
      ...(sent
        ? { resume: sent }
        : {
            offer: kept.offer,
            quantity: kept.quantity,
            builtAt: kept.builtAt,
            fixed: { commitmentId: kept.commitmentId, salt: kept.salt },
            purchase: kept.purchaseId,
            ...(kept.chosen === null ? {} : { chosen: kept.chosen }),
            claim,
            ...(covers ? { humanApproval: covers } : {}),
          }),
      ...seeing,
    })
    // An order sent before the person was asked ends with their no, or with nobody's answer.
    const unapproved = !outcome.ok && 'asked' in outcome && outcome.asked ? outcome : null
    if (unapproved?.asked && passkeyFundedIn(request) === null && !covers) {
      return {
        kind: 'unapproved',
        asked: unapproved.asked,
        money: unapproved.money,
        outcome: unapproved,
      }
    }
    return { kind: 'ordered', asked, outcome }
  }

  return { ask, book, carryOn }
}
