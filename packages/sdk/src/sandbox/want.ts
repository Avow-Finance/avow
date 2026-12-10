import {
  bookingRequestMismatch,
  isJobOfferVersion,
  type OfferMatch,
  type OfferSearch,
  offerFits,
  offerMatch,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  rankOffers,
  SERVICE,
  SERVICE_CATEGORY,
  type ServiceBookingRequest,
  type ServiceOfferVersion,
  type ServiceOrder,
  type ServiceTerms,
  servicePrice,
} from '@avow-finance/spec'
import type { ServicePreflight } from './agent.js'
import { type LiftingChange, liftingChange } from './lifting-change.js'
import { type OfferSearchInput, type OfferSearchOutcome, offerSearchOf } from './offer-search.js'
import { toDollars } from './terms.js'
import type { SandboxTestSellers } from './test-sellers.js'

/**
 * A want: what a person asked their agent for in one sentence, such as "4 test GPU hours by
 * tomorrow, no more than $20", as the agent read it into fields. The agent finds the standing
 * offers that carry it out, checks the best against its mandate, and books the first that passes
 * through the same order path `order` takes. It asks its person only when no fitting offer passes,
 * and then it only says what would have to change, since nothing here asks for a change.
 *
 * Amounts are micros of USD and times unix seconds.
 */
export interface Want {
  /** Words every fitting item holds in its name or summary, such as an item's name or a kind of item. */
  what: string
  /** How many units, the same for every offer. */
  quantity: number
  /** The latest delivery the person accepts. */
  deliverBy: bigint
  /** The most the person pays for the whole booking, its price, which a reserve is not part of. */
  maxTotal: bigint
  /**
   * The minutes east of UTC the person's delivery time was written in, so an answer says times in
   * their own time. Only words read it, and an answer says UTC without it.
   */
  offsetMinutes?: number
}

/**
 * The most fitting offers a want checks against the mandate, best first. Each check reads the
 * mandate, the lock and the seller's registration, so a want with many fits stops after these.
 */
export const WANT_CHECKS_MAX = 10

/**
 * One offer that fits a want, priced for its quantity, as Avow lists it or a test seller publishes
 * it. A want books services alone, since an order takes nothing else.
 */
export interface WantCandidate extends OfferMatch {
  version: ServiceOfferVersion
  /** True when the seller is one of Avow's test sellers, which every answer labels a test business. */
  testBusiness: boolean
}

/** Why the mandate check, or the want itself, refused one fitting offer. */
export interface WantRefusal {
  code: ReasonCode
  layer: RefusalLayer
  amounts: RefusalAmounts | null
}

/**
 * What would have to change for a refused offer to pass, said as what the business's administrator
 * would approve. `name_supplier` and `raise_limit` are changes an agent can ask for today. The rest
 * the administrator makes by signing a new mandate. Nothing in a want asks for any of them.
 *
 * Seam for the change request: a `mandate_change` ask, `askToChange` on the agent, can carry
 * `name_supplier`, both `raise_limit`s, `allow_category` and `raise_price_period_limit` in one
 * request, held to the setup ceilings where it widens a limit. It can't carry `extend_mandate`,
 * since a change only moves the end earlier, nor `raise_price_limit` or `raise_payment_limit`,
 * which it holds no field for. A want doesn't ask yet.
 */
export type WantChange =
  | LiftingChange
  | { kind: 'allow_category'; category: typeof SERVICE_CATEGORY }
  /** The mandate's price limit for one commitment, held by the SDK's check and Avow's API. */
  | { kind: 'raise_price_limit'; to: number }
  /** The mandate's limit on prices over its rolling period, held by the SDK's check and Avow's API. */
  | { kind: 'raise_price_period_limit'; to: number }
  | { kind: 'raise_payment_limit'; to: number }
  | { kind: 'extend_mandate'; until: bigint }

/** One fitting offer the want checked and passed over, with why. */
export interface PassedOver {
  candidate: WantCandidate
  refusal: WantRefusal
  change: WantChange | null
}

/** What a want found before anything is sent. */
/**
 * The limits the administrator signed into the agent's mandate, in micros, as the mandate check read
 * them. A report says them apart from what the agent reserved, and a receipt never shows them.
 */
export interface Authorized {
  /** The most the mandate allows one commitment to reserve. */
  perCommitment: bigint
  /** The most the agent's commitments may hold in reserves at once. */
  atOnce: bigint
}

export type WantChoice =
  /** The best fitting offer the mandate check passed, with the terms it built at `builtAt`. */
  | {
      kind: 'book'
      candidate: WantCandidate
      terms: ServiceTerms
      builtAt: bigint
      /** What the administrator authorized, as the mandate check that passed read it. */
      authorized: Authorized
      /** Better fits the check refused first, best first. */
      passedOver: PassedOver[]
    }
  /**
   * Offers fit, and the mandate refused every one it checked. `best` is the best fit whose refusal
   * a change the administrator approves would lift, with that change.
   *
   * A later step asks for `change` itself, as one request stacked on this result that the
   * administrator approves with their passkey, then books once it's active. Nothing here asks.
   */
  | {
      kind: 'needs_approval'
      best: PassedOver & { change: WantChange }
      passedOver: PassedOver[]
    }
  /**
   * Offers fit, and every one checked was refused for a reason no change the administrator
   * approves lifts, such as the key's daily limit, which starts again each day.
   */
  | { kind: 'refused'; best: PassedOver; passedOver: PassedOver[] }
  /**
   * No standing offer fits. A later step opens a tender to sellers from the want when this
   * happens, so a seller can answer it with an offer. Nothing here does.
   */
  | {
      kind: 'no_fit'
      /** Whether Avow's directory answered, which a deployment with listings off doesn't. */
      listed: boolean
      /** Whether the sandbox lists test sellers. */
      testSellers: boolean
    }

/** What a want reads and checks through, which `sandboxServices` wires to the agent and a test replaces. */
export interface WantDeps {
  clock: () => bigint
  /** Avow's directory of listed offers, searched under the agent's mandate. */
  search: (input: OfferSearchInput) => Promise<OfferSearchOutcome>
  /** The test sellers the sandbox lists. */
  testSellers: () => Promise<SandboxTestSellers>
  /** The mandate check `check` runs on an order, which sends nothing. */
  check: (o: {
    offer: ServiceOfferVersion
    quantity: number
    builtAt: bigint
  }) => Promise<ServicePreflight>
}

/** The search a want makes of the directory, held to the rules Avow holds a search to. */
export function wantSearch(want: Want): OfferSearch {
  return offerSearchOf(wantSearchInput(want))
}

const wantSearchInput = (want: Want): OfferSearchInput => ({
  query: want.what,
  budget: want.maxTotal,
  category: SERVICE_CATEGORY,
  quantity: want.quantity,
  deliverBy: want.deliverBy,
  needingApproval: true,
})

/** What the person asked for, as the SDK holds an order's terms to it before it sends one. */
export const wantRequest = (want: Want): ServiceBookingRequest => ({
  template: SERVICE,
  quantity: want.quantity,
  deliverBy: want.deliverBy,
  maxTotal: want.maxTotal,
})

/**
 * Every standing offer that fits a want at `now`, ranked by `rankOffers`, the one ranking Avow's
 * directory uses too: the lowest total price first, then the earliest delivery, then the offer's
 * id. It reads Avow's listings, those the mandate allows and those it doesn't yet, and the test
 * sellers' offers, and holds each to the same `offerFits` Avow holds a listing to. An offer both
 * list once, as a test seller's.
 */
export async function discoverForWant(
  deps: Pick<WantDeps, 'search' | 'testSellers'>,
  want: Want,
  now: bigint,
): Promise<{ candidates: WantCandidate[]; listed: boolean; testSellers: boolean }> {
  const search = wantSearch(want)
  const [found, sellers] = await Promise.all([
    deps.search(wantSearchInput(want)),
    deps.testSellers(),
  ])
  // A test seller's name comes from the sandbox's list, which holds each to its test business label.
  const testNames = new Map(
    sellers.listed ? sellers.sellers.map((s) => [s.businessId, s.name] as const) : [],
  )
  const byId = new Map<string, WantCandidate>()
  if (found.ok) {
    for (const m of [...found.result.eligible.offers, ...found.result.needingApproval.offers]) {
      if (isJobOfferVersion(m.version)) continue
      // Avow searched by its own clock, so each listing is held to the want again by this one.
      if (!offerFits(search, m.version, now)) continue
      const { id, version, supplier, quote, deliverBy } = m
      const testName = testNames.get(version.supplier)
      byId.set(id, {
        id,
        version,
        supplier: testName === undefined ? supplier : { ...supplier, name: testName },
        quote,
        deliverBy,
        testBusiness: testName !== undefined,
      })
    }
  }
  if (sellers.listed) {
    for (const seller of sellers.sellers) {
      for (const version of seller.offers) {
        if (!offerFits(search, version, now)) continue
        let m: OfferMatch
        try {
          m = offerMatch(search, version, seller.name, now)
        } catch {
          continue
        }
        byId.set(m.id, { ...m, version, testBusiness: true })
      }
    }
  }
  return {
    candidates: rankOffers([...byId.values()]),
    listed: found.ok,
    testSellers: sellers.listed,
  }
}

/**
 * What would have to change for an offer the mandate refused to pass, or null when no change the
 * administrator approves lifts the refusal. Each figure is the least that lets this one booking
 * through, as the check counted it.
 */
export function wantChange(
  refusal: WantRefusal,
  supplier: string,
  terms: ServiceTerms | null,
): WantChange | null {
  const asked = liftingChange(refusal, supplier)
  if (asked) return asked
  const { code, amounts } = refusal
  if (code === 'mandate.category_not_allowed') {
    return { kind: 'allow_category', category: SERVICE_CATEGORY }
  }
  if (code === 'mandate.ends_before_window' && terms) {
    return { kind: 'extend_mandate', until: terms.backing.releaseDate }
  }
  if (!amounts) return null
  if (code === 'mandate.over_price_limit' && amounts.price !== null) {
    return { kind: 'raise_price_limit', to: toDollars(amounts.price) }
  }
  if (
    code === 'mandate.over_price_period_limit' &&
    amounts.price !== null &&
    amounts.pricePeriodLimit
  ) {
    const committed = amounts.pricePeriodLimit.committed ?? 0n
    return { kind: 'raise_price_period_limit', to: toDollars(committed + amounts.price) }
  }
  if (code === 'mandate.over_payment_limit') {
    return { kind: 'raise_payment_limit', to: toDollars(amounts.needed) }
  }
  return null
}

/**
 * Finds what a want would book, and sends nothing. It ranks the fitting offers, runs the mandate
 * check `check` runs on each from the best down, at most `WANT_CHECKS_MAX` of them, and holds the
 * terms each builds to what the person asked, since time passes between the search and the check.
 * The first that passes is the one to book. When none does, the answer is the best fit with the
 * exact refusal and what would have to change.
 */
export async function chooseForWant(deps: WantDeps, want: Want): Promise<WantChoice> {
  const found = await discoverForWant(deps, want, deps.clock())
  const request = wantRequest(want)
  const passedOver: PassedOver[] = []
  for (const candidate of found.candidates.slice(0, WANT_CHECKS_MAX)) {
    const builtAt = deps.clock()
    const checked = await deps.check({ offer: candidate.version, quantity: want.quantity, builtAt })
    const { terms } = checked
    const missed = terms ? bookingRequestMismatch(request, terms) : null
    if (terms && !missed && checked.passes) {
      const { capPerCommitment, authority } = checked.amounts
      // A check that passes reads the mandate it ran under, so it always knows its cap.
      const authorized = { perCommitment: capPerCommitment ?? authority, atOnce: authority }
      return { kind: 'book', candidate, terms, builtAt, authorized, passedOver }
    }
    const refusal: WantRefusal = missed
      ? { code: missed, layer: 'sdk', amounts: null }
      : checked.passes
        ? // A check that passes always carries terms, so this is never reached.
          { code: 'terms.template_invalid', layer: 'sdk', amounts: null }
        : { code: checked.code, layer: checked.layer, amounts: checked.amounts }
    const change = missed ? null : wantChange(refusal, candidate.version.supplier, terms)
    passedOver.push({ candidate, refusal, change })
  }
  const first = passedOver[0]
  if (!first) return { kind: 'no_fit', listed: found.listed, testSellers: found.testSellers }
  const liftable = passedOver.find(
    (p): p is PassedOver & { change: WantChange } => p.change !== null,
  )
  return liftable
    ? { kind: 'needs_approval', best: liftable, passedOver }
    : { kind: 'refused', best: first, passedOver }
}

/** What a want booked, read from the order once its reserve is funded, for the report. */
export interface WantReceipt {
  item: string
  quantity: number
  unitPrice: bigint
  /** The price of the whole booking, paid outside the lock by the route the offer names. */
  price: bigint
  /** What the business's lock holds for this seller. It backs only the terms' charges. */
  reserve: bigint
  deliverBy: bigint
  /** The latest the seller can accept on the lock. */
  acceptBy: bigint
  /** Until when cancelling costs nothing. */
  freeCancelBy: bigint
  /** The most a late cancellation can be charged, or 0 when the terms charge none. */
  lateCancellation: bigint
  /** The most a no-show can be charged, or 0 when the terms charge none. */
  noShow: bigint
  /** How long the business has to contest a charge Avow confirmed, in seconds. */
  contestWindow: bigint
  /** When the reserve comes back if nothing is charged. */
  releaseDate: bigint
}

/** The receipt for an order whose reserve is funded, or null while it isn't. */
export function wantReceipt(order: ServiceOrder): WantReceipt | null {
  if (order.status !== 'reserved' && order.status !== 'accepted') return null
  const { terms } = order.quote
  const charge = (kind: 'lateCancellation' | 'noShow') =>
    terms.remedies.charges.find((c) => c.kind === kind)?.amount ?? 0n
  return {
    item: terms.subject.item.name,
    quantity: terms.subject.quantity,
    unitPrice: terms.consideration.amount,
    price: servicePrice(terms),
    reserve: terms.backing.amount,
    deliverBy: terms.subject.delivery.by,
    acceptBy: terms.remedies.acceptBy,
    freeCancelBy: terms.remedies.freeCancelBy,
    lateCancellation: charge('lateCancellation'),
    noShow: charge('noShow'),
    contestWindow: terms.resolution.contestWindow,
    releaseDate: terms.backing.releaseDate,
  }
}
