import {
  bookingRequestMismatch,
  formatUsd,
  isJobOfferVersion,
  type Mandate,
  type MandateChangeTerms,
  type OfferMatch,
  type OfferSearch,
  offerFits,
  offerMatch,
  offerQuote,
  proposedVersion,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  rankOffers,
  SERVICE,
  SERVICE_CATEGORY,
  SETUP_CATEGORIES,
  type ServiceBookingRequest,
  type ServiceOfferVersion,
  type ServiceOrder,
  type ServiceTerms,
  type SetupCeilings,
  servicePrice,
  setupReasonJson,
  shownText,
} from '@avow-finance/spec'
import type { Address, Hex } from 'viem'
import type { ServicePreflight } from './agent.js'
import { type CancellationTerms, cancellationTermsOf } from './cancellation.js'
import { type LiftingChange, liftingChange } from './lifting-change.js'
import type { MandateLimits, SignedLimits } from './mandate-limits.js'
import { type OfferSearchInput, type OfferSearchOutcome, offerSearchOf } from './offer-search.js'
import { MandateChangeRefused, mandateChangeAsk, type NamedMandateChange } from './requests.js'
import { roundedUpLimit, roundedUpWithin } from './rounded-limit.js'
import { fromDollars, toDollars } from './terms.js'
import type { SandboxTestSellers } from './test-sellers.js'
import { timeUnitOf } from './want-numbers.js'
import { bargainPrices, budgetVersion, opensPrice } from './want-opening.js'
import { pickOf, type WantPick, type WantPickedHow } from './want-pick.js'
import { readAskedQuantity, soldByOf, WantWordsRefused } from './want-quantity.js'
import {
  type AlsoNamed,
  alsoNamed,
  type SeenSeller,
  type SettledByRules,
  seenSellerProblem,
  sellerFitsNothing,
  sellerWordsProblem,
  settledByRules,
  settleSeller,
  type UnseenSellers,
} from './want-seller.js'

/**
 * A want: what a person asked their agent for in one sentence, such as "8 H100s for 24 hours by
 * Friday, no more than $400", as the agent read it into fields. The agent finds the standing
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
  /**
   * Set when the person named no time zone, so the delivery was read in their computer's. The line
   * saying how the agent read the want then says so, and nothing else reads it.
   */
  computerZone?: true
  /**
   * The person's request in one line of the agent's words, such as "8 H100s for 24 hours by
   * Friday". When a want carries it, the quantity is held to it before anything is ordered,
   * proposed or bargained for, as `want-reading.ts` says, and a quantity it doesn't account for
   * is refused with `WantWordsRefused`. A want without it is held to nothing.
   */
  words?: string
  /**
   * How the person said to pick between sellers, such as "just get the cheapest", when they said
   * so. With it the agent picks alone and names what it passed over. Without it, a want with no
   * business offers its person the best few to pick from, unless one beats the rest on every count.
   */
  pick?: WantPick
  /**
   * The seller the person named, in their words, such as "Practice GPU Co", or a business ID. The
   * want then looks at that seller's offers and no other's, once `want-seller.ts` settles which one
   * is meant, and it's refused with `WantWordsRefused` when that can't be settled or the seller has
   * nothing that fits.
   */
  seller?: string
  /**
   * Set when the person said in this want to stop picking the way they set once, so this want
   * doesn't pick by it while the folder still keeps it.
   */
  ignoreKeptPick?: true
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
  /**
   * Set when the listed total is over the want's budget and the offer opens its price to
   * bargaining, so the agent bargains for it within the budget before anything is booked. Its quote
   * is the listed one, which the person reads as the seller's ask.
   */
  bargain?: true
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
 * A `mandate_change` ask, `askToChange` on the agent, carries `name_supplier`, both
 * `raise_limit`s, `allow_category` and `raise_price_period_limit` in one request, held to the
 * setup ceilings where it widens a limit, and `WantLift.request` is that request whole. It can't
 * carry `extend_mandate`, since a change only moves the end earlier, nor `raise_price_limit` or
 * `raise_payment_limit`, which it holds no field for. A want itself never asks.
 */
export type WantChange =
  | LiftingChange
  | { kind: 'allow_category'; category: typeof SERVICE_CATEGORY }
  /** The mandate's price limit for one commitment, held by the SDK's check and Avow's API. */
  | { kind: 'raise_price_limit'; to: number }
  /** The mandate's limit on prices over its rolling period, held by the SDK's check and Avow's API. */
  | { kind: 'raise_price_period_limit'; to: number; period: bigint }
  | { kind: 'raise_payment_limit'; to: number }
  | { kind: 'extend_mandate'; until: bigint }

/** One fitting offer the want checked and passed over, with why. */
export interface PassedOver {
  candidate: WantCandidate
  refusal: WantRefusal
  change: WantChange | null
}

/**
 * Every change one booking needs, found by checking it again under the mandate as each change
 * would leave it until the check passes. `request` asks for all of them at once, each with one
 * line saying why, and is null when any of them is a change only a new mandate signed in the
 * console makes, since no request carries that one. Each figure is the least the booking
 * needs, and the most for one commitment and the most held at once are rounded up by
 * `roundedUpWithin` as a setup's limits are.
 */
export interface WantLift {
  changes: WantChange[]
  request: NamedMandateChange | null
  /**
   * The request that adds services alone, when the other changes need the console, whose page can't
   * add them.
   */
  services?: NamedMandateChange
  /**
   * Set when the booking ends after the agent's key does. No change to this agent lets it through,
   * so `changes` holds the end date alone, and another agent's limits start from nothing held.
   */
  newAgent?: true
}

/** Why the changes a want found still leave its booking refused. */
export type WantStop =
  /** A refusal no change the administrator approves lifts, after the changes before it. */
  | { kind: 'refusal'; refusal: WantRefusal }
  /** A change past the deployment's setup ceilings, which Avow would refuse. */
  | { kind: 'over_ceiling'; detail: string }
  /** A change the spec won't take as a request, such as one that would drop a category. */
  | { kind: 'unaskable'; detail: string }
  /** `WANT_CHANGE_STEPS` changes, and the check still refused. */
  | { kind: 'steps' }

/** The best fit whose changes still leave it refused, with what they were and why. */
export interface WantBlocked {
  passed: PassedOver
  changes: WantChange[]
  stop: WantStop
}

/** What a want read of the standing offers, whatever it chose. */
export interface WantRead {
  /** Whether Avow's directory answered, which a deployment with listings off doesn't. */
  listed?: boolean
  /** Whether the sandbox lists test sellers. */
  testSellers?: boolean
  /** How many offers fitted, those past the ones it checked included. */
  fits?: number
  /** Set when the name the person gave could be others' too, and the agent's rules settled it. */
  settled?: SettledByRules
  /** Set when the person's words name a listed seller the agent's rules don't and the want wasn't told of. */
  alsoNamed?: AlsoNamed
}

/** What a want found before anything is sent. */
export type WantChoice = WantRead & WantFound

/** What a want chose from the offers it read. */
type WantFound =
  /** The best fitting offer the mandate check passed, with the terms it built at `builtAt`. */
  | {
      kind: 'book'
      candidate: WantCandidate
      terms: ServiceTerms
      builtAt: bigint
      /** The limits of the mandate the check that passed ran under. */
      authorized: MandateLimits
      /** The agent's key, which the console link to stop its new commitments names. */
      agentKey: Address
      /** Better fits the check refused first, best first. */
      passedOver: PassedOver[]
      /**
       * Set when every limit passes and the mandate hands this booking to a person, which happens
       * only when no fit passes without one. Its order asks the administrator before it's funded.
       */
      needsAdministrator?: true
      /**
       * How the agent picked between fitting sellers when the person said how, in this want or once
       * under a weekly budget, with the fits it ranked behind the one it booked, which the receipt
       * names. Null when it took the best by the usual ranking.
       */
      picked: WantRanked | null
    }
  /**
   * The best fit lists over the budget and opens its price to bargaining, and the mandate check
   * passed the agent's opening at `opening` a unit, built at `builtAt`. Nothing is agreed: the agent
   * bargains within the budget with `bargainForWant`, and every move and the agreed terms pass the
   * mandate again before anything is reserved.
   */
  | {
      kind: 'bargain'
      candidate: WantCandidate & { bargain: true }
      opening: bigint
      builtAt: bigint
      /** The limits of the mandate the check that passed the opening ran under. */
      authorized: MandateLimits
      /** The agent's key, which the console link to stop its new commitments names. */
      agentKey: Address
      /** Better fits the check refused first, best first. */
      passedOver: PassedOver[]
      /** Set when the opening already goes to a person, as for a fit it books. */
      needsAdministrator?: true
      /**
       * How the agent picked this seller to bargain with among fitting sellers, as for a fit it
       * books, with the others the check passed, or null when it took the best by the usual ranking.
       */
      picked: WantRanked | null
    }
  /**
   * Offers fit, and the mandate refused every one it checked. `best` is the best fit that every
   * change in `lift` together lets through, `best.change` the first of them.
   *
   * The agent asks for `lift.request` with `askToChange`, as one request the administrator
   * approves with their passkey, then books once it's active. Nothing here asks.
   */
  | {
      kind: 'needs_approval'
      best: PassedOver & { change: WantChange }
      lift: WantLift
      /** The agent's key, whose page in the console is where a change no request carries is made. */
      agentKey: Address
      passedOver: PassedOver[]
    }
  /**
   * Offers fit, and every one checked was refused for a reason no change the administrator
   * approves lifts, such as the key's daily limit, which starts again each day, or the changes a
   * fit needs still leave it refused, which `blocked` says for the best such fit.
   *
   * With `oneBooking`, the agent's key was set up for the one booking its person approved. That key
   * moves no other reserve and its limit never refills, so no change to this agent lets another
   * booking through, and none is named. Another booking takes another agent.
   */
  | {
      kind: 'refused'
      best: PassedOver
      blocked: WantBlocked | null
      passedOver: PassedOver[]
      oneBooking?: true
    }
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
  /**
   * The mandate check `check` runs on an order, which sends nothing, read under the mandate as
   * `assume` and `assumeSigned` would leave it when they're given.
   */
  check: (o: {
    offer: ServiceOfferVersion
    quantity: number
    builtAt: bigint
    assume?: MandateChangeTerms
    assumeSigned?: SignedLimits
    /** Whether a booking the mandate hands to a person can be put to one, so it passes. */
    forPerson?: true
  }) => Promise<ServicePreflight>
  /** The mandate the agent holds now, which the check read. */
  mandate: () => Promise<Mandate>
  /** The deployment's setup ceilings, which a change to a mandate is held to. */
  ceilings: () => Promise<SetupCeilings>
  /** The agent's key, as its mandate names it. */
  agentKey: () => Promise<Address>
  /** The folder's own secret, which draws where the agent opens a bargain. */
  bargainSecret: () => Promise<Hex>
  /**
   * The way to pick between sellers the person set once, which a want reads only while the agent
   * acts under a weekly budget. Left out, none was set.
   */
  preference?: () => Promise<WantPick | null>
  /**
   * Whether the agent's key began under a weekly budget, read on the first mandate in its chain,
   * the one the key was put on with, as the mandate check reads `beganAsBudget`, so a mandate that
   * later replaces the budget never changes how a want picks. Left out, it didn't.
   */
  beganAsBudget?: () => Promise<boolean>
  /**
   * Whether the agent's key was set up for the one booking its person approved, read on the first
   * mandate in its chain by `isSetupBookingMandate`. Left out, it wasn't.
   */
  beganAsOneBooking?: () => Promise<boolean>
  /**
   * When the agent's key ends, in unix seconds, which is the end of the first mandate in its chain.
   * An administrator can move a shortened mandate's end back up to it and no further. Left out, it's
   * the end of the mandate the agent holds.
   */
  keyEnds?: () => Promise<bigint>
}

/** The most changes a want looks for before it stops, since each needs another check. */
export const WANT_CHANGE_STEPS = 4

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

/**
 * The highest listed total a want asks Avow's directory for, in micros, a billion dollars. A
 * search's budget only sets which listings Avow shows. It's no price the agent offers and no
 * limit it's held to, so a want looks past its person's budget for a listing it could bargain
 * down, and holds every listing it's shown to that budget itself.
 */
export const LISTED_TOTAL_MAX = 1_000_000_000_000_000n

/**
 * The search a want sends Avow's directory: the want's own in everything but how high a listing
 * may total. Avow ranks each group by total, so whatever fits the budget still comes first, and
 * one search finds both.
 */
const directorySearchInput = (want: Want): OfferSearchInput => ({
  ...wantSearchInput(want),
  budget: want.maxTotal > LISTED_TOTAL_MAX ? want.maxTotal : LISTED_TOTAL_MAX,
})

/** What the person asked for, as the SDK holds an order's terms to it before it sends one. */
export const wantRequest = (want: Want): ServiceBookingRequest => ({
  template: SERVICE,
  quantity: want.quantity,
  deliverBy: want.deliverBy,
  maxTotal: want.maxTotal,
})

/** The search with its budget raised to the offer's listed total, or as it is when that's over. */
function listedSearch(search: OfferSearch, version: ServiceOfferVersion): OfferSearch {
  try {
    const { total } = offerQuote(version, search.quantity)
    return total > search.budget ? { ...search, budget: total } : search
  } catch {
    return search
  }
}

/**
 * Whether an offer fits a want in everything but its listed total, which is over the budget, and
 * opens its price to bargaining, so the agent may bargain for it. Its other terms are the listing's,
 * so the agent's opening, at most the budget's unit price, fits the want.
 */
function bargainFits(search: OfferSearch, version: ServiceOfferVersion, now: bigint): boolean {
  if (!opensPrice(version)) return false
  return offerFits(listedSearch(search, version), version, now)
}

/** The search that lists who sells anything at all, for a want that names its seller. */
const SELLERS_SEARCH: OfferSearchInput = { budget: LISTED_TOTAL_MAX, needingApproval: true }

/** Every seller the searches and the sandbox's list show, a test seller by the sandbox's name. */
function seenSellers(
  searches: readonly (OfferSearchOutcome | null)[],
  tested: SandboxTestSellers,
  testNames: ReadonlyMap<string, string>,
): SeenSeller[] {
  const seen = new Map<string, SeenSeller>()
  const offers = new Set<string>()
  for (const s of searches) {
    if (!s?.ok) continue
    for (const m of [...s.result.eligible.offers, ...s.result.needingApproval.offers]) {
      const businessId = m.version.supplier
      const testName = testNames.get(businessId)
      const seller = seen.get(businessId) ?? {
        businessId,
        name: testName ?? m.supplier.name,
        testBusiness: testName !== undefined,
        offers: [],
      }
      if (!isJobOfferVersion(m.version) && !offers.has(m.id)) seller.offers.push(m.version)
      offers.add(m.id)
      seen.set(businessId, seller)
    }
  }
  // The sandbox's own list says what its test sellers sell now, whatever the directory still holds.
  for (const s of tested.listed ? tested.sellers : []) {
    const { businessId, name } = s
    seen.set(businessId, { businessId, name, testBusiness: true, offers: [...s.offers] })
  }
  return [...seen.values()]
}

/** What the look for sellers may have left out, or null when nothing. */
function unseenBy(listing: OfferSearchOutcome | null): UnseenSellers | null {
  if (listing === null) return null
  if (!listing.ok) return { kind: 'unread', notice: listing.notice }
  const { eligible, needingApproval } = listing.result
  return eligible.more || needingApproval.more ? { kind: 'cut' } : null
}

/**
 * How an offer fits a want: within its budget, or as one to bargain for. Null when it doesn't. The
 * one rule for Avow's listings and the test sellers' offers alike.
 */
function fitKind(
  search: OfferSearch,
  version: ServiceOfferVersion,
  now: bigint,
): Pick<WantCandidate, 'bargain'> | null {
  if (offerFits(search, version, now)) return {}
  return bargainFits(search, version, now) ? { bargain: true } : null
}

/**
 * Every standing offer that fits a want at `now`, ranked by `rankOffers`, the one ranking Avow's
 * directory uses too: the lowest total price first, then the earliest delivery, then the offer's
 * id. It reads Avow's listings, those the mandate allows and those it doesn't yet, and the test
 * sellers' offers, and holds each to the same `offerFits` Avow holds a listing to. An offer both
 * list once, as a test seller's. Any seller's offer that opens its price to bargaining and fits
 * in everything but a listed total over the budget is a fit to bargain for, ranked at its listed
 * total. Any other listing over the budget is left out.
 *
 * A want that names its seller reads the sellers Avow lists beside, whatever they sell, so two that
 * go by one name are told apart even when only one of them sells what fits. It then keeps the fits
 * of the seller meant alone, or is refused with `WantWordsRefused`. `mandate` says which of the
 * sellers a question lists the agent's rules name.
 */
export async function discoverForWant(
  deps: Pick<WantDeps, 'search' | 'testSellers'> & Partial<Pick<WantDeps, 'mandate'>>,
  want: Want,
  now: bigint,
): Promise<{
  candidates: WantCandidate[]
  listed: boolean
  testSellers: boolean
  /** How the agent's rules settled the seller's name, when others go by one like it. */
  settled: SettledByRules | null
  /** A listed seller the words name that the rules don't, and the want wasn't told of. */
  alsoNamed: AlsoNamed | null
  /** The test sellers as the sandbox listed them, which a want's tender reads its tender offers from. */
  sellers: SandboxTestSellers
}> {
  // A want's seller, and its quantity when it names its unit of time, are held to its words before
  // anything is read.
  const unsaid = sellerWordsProblem(want)
  if (unsaid) throw new WantWordsRefused(unsaid)
  const unit = timeUnitOf(want.what)
  const timed = unit !== null
  if (want.words !== undefined && timed) {
    const read = readAskedQuantity(want, want.words)
    if ('problem' in read) throw new WantWordsRefused(read.problem)
  }
  const search = wantSearch(want)
  const [found, sellers, listing] = await Promise.all([
    deps.search(directorySearchInput(want)),
    deps.testSellers(),
    want.seller === undefined ? null : deps.search(SELLERS_SEARCH),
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
      const bargain = fitKind(search, m.version, now)
      if (bargain === null) continue
      const { id, version, supplier, quote, deliverBy } = m
      const testName = testNames.get(version.supplier)
      byId.set(id, {
        id,
        version,
        supplier: testName === undefined ? supplier : { ...supplier, name: testName },
        quote,
        deliverBy,
        testBusiness: testName !== undefined,
        ...bargain,
      })
    }
  }
  if (sellers.listed) {
    for (const seller of sellers.sellers) {
      for (const version of seller.offers) {
        const bargain = fitKind(search, version, now)
        if (bargain === null) continue
        let m: OfferMatch
        try {
          m = offerMatch(
            bargain.bargain ? listedSearch(search, version) : search,
            version,
            seller.name,
            now,
          )
        } catch {
          continue
        }
        byId.set(m.id, { ...m, version, testBusiness: true, ...bargain })
      }
    }
  }
  // Who the rules name matters only to a want held to its person's words or the seller they named.
  const heldTo = want.words !== undefined || want.seller !== undefined
  const rules = heldTo ? ((await deps.mandate?.())?.suppliers ?? null) : null
  const seen = seenSellers([found, listing], sellers, testNames)
  const missaid = seenSellerProblem(want, seen, rules)
  if (missaid) throw new WantWordsRefused(missaid)
  const named =
    want.seller === undefined ? null : settleSeller(want.seller, seen, rules, unseenBy(listing))
  // The search for this want can be cut before a dear offer of the seller meant, which the look for
  // sellers may still have shown.
  for (const version of named?.seller.offers ?? []) {
    const bargain = fitKind(search, version, now)
    if (named === null || bargain === null) continue
    const at = bargain.bargain ? listedSearch(search, version) : search
    const m = offerMatch(at, version, named.seller.name, now)
    if (byId.has(m.id)) continue
    byId.set(m.id, { ...m, version, testBusiness: named.seller.testBusiness, ...bargain })
  }
  // A fit sold by another unit of time than the one `what` names would count the quantity in it,
  // so 192 of "H100 hour" would book 192 days of an "H100 day", and is left out.
  const ranked = rankOffers([...byId.values()]).filter((c) => {
    if (named !== null && c.version.supplier !== named.seller.businessId) return false
    const sold = timeUnitOf(c.version.item.name)
    return unit === null || sold === null || sold === unit
  })
  if (named !== null && ranked.length === 0) {
    throw sellerFitsNothing(want, named.seller, unseenBy(found)?.kind === 'cut')
  }
  return {
    candidates:
      want.words === undefined || timed ? ranked : accountedFits(want, want.words, ranked, rules),
    listed: found.ok,
    testSellers: sellers.listed,
    settled: named !== null && named.copies > 0 ? settledByRules(named) : null,
    alsoNamed: alsoNamed(want, seen, rules, named?.seller.businessId ?? null),
    sellers,
  }
}

/**
 * The fits a want that names no unit of time may go on to, each held to the want's words by what
 * its own item is sold by, so "H100" against "Test H100 hour" is checked as a thing sold by the
 * hour and against a thing sold by the piece as a count. This is the one place every path to an
 * order, a setup or a bargain reads its fits from. When the best fit doesn't account for the
 * words, the want is refused, since that's the one it would act on, and a lower fit that doesn't
 * is left out. The best is the best of the sellers the agent's rules name, where one fits.
 */
function accountedFits(
  want: Want,
  words: string,
  ranked: WantCandidate[],
  rules: readonly string[] | null,
): WantCandidate[] {
  const best = ranked.find((c) => rules?.includes(c.version.supplier)) ?? ranked[0]
  return ranked.filter((candidate) => {
    const read = readAskedQuantity(want, words, soldByOf(candidate.version.item.name))
    if (!('problem' in read)) return true
    if (candidate === best) throw new WantWordsRefused(read.problem)
    return false
  })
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
    const { period } = amounts.pricePeriodLimit
    return { kind: 'raise_price_period_limit', to: toDollars(committed + amounts.price), period }
  }
  // A reserve the whole daily limit covers waits for what Avow already approved to leave the day, so
  // no higher limit is needed for it. A limit that isn't a daily one never refills, and the
  // administrator can't raise it for the same key. What the key moved today still counts under a
  // higher limit, so the new one has room for it and this booking.
  const { dailyLimit, dailyLeft, needed } = amounts
  if (code === 'mandate.over_payment_limit' && dailyLimit !== null && needed > dailyLimit) {
    const moved = dailyLeft === null ? 0n : dailyLimit - dailyLeft
    return { kind: 'raise_payment_limit', to: toDollars(needed + moved) }
  }
  return null
}

/**
 * Finds what a want would book, and sends nothing. It ranks the fitting offers, runs the mandate
 * check `check` runs on each from the best down, at most `WANT_CHECKS_MAX` of them, and holds the
 * terms each builds to what the person asked, since time passes between the search and the check.
 * The first that passes is the one to book, or to bargain for at the agent's opening when it lists
 * over the budget and opens its price. When none does, the answer is the best fit every change
 * its refusals need lets through, with the exact first refusal and all of those changes, found by
 * `liftFor`, or the best fit with why no change lets it through.
 */
export async function chooseForWant(deps: WantDeps, want: Want): Promise<WantChoice> {
  const found = await discoverForWant(deps, want, deps.clock())
  const { listed, testSellers, candidates, settled, alsoNamed } = found
  return {
    listed,
    testSellers,
    fits: candidates.length,
    ...(settled === null ? {} : { settled }),
    ...(alsoNamed === null ? {} : { alsoNamed }),
    ...(await chooseAmong(deps, want, found)),
  }
}

/**
 * The fits a want checks, at most `WANT_CHECKS_MAX`, best first. Those of the sellers the agent's
 * rules name take their places before anyone else's, since anyone can list ten cheap offers, and the
 * rest fill what's left. They're still checked in the ranking's order, so an answer says which
 * cheaper ones the rules refused.
 */
function fitsToCheck(ranked: readonly WantCandidate[], rules: readonly string[]): WantCandidate[] {
  const named = ranked.filter((c) => rules.includes(c.version.supplier))
  const others = ranked.filter((c) => !rules.includes(c.version.supplier))
  const taken = new Set([...named, ...others].slice(0, WANT_CHECKS_MAX))
  return ranked.filter((c) => taken.has(c))
}

/** `chooseForWant` once the offers that fit were read. */
async function chooseAmong(
  deps: WantDeps,
  want: Want,
  found: Awaited<ReturnType<typeof discoverForWant>>,
): Promise<WantFound> {
  const request = wantRequest(want)
  const passedOver: PassedOver[] = []
  const termsOf = new Map<PassedOver, ServiceTerms | null>()
  const how = await pickHow(deps, want)
  // With no pick the first fit that passes is booked. With one, every fit is checked and the pick
  // reads each that passed, so what it passed over was checked too.
  const passes: Passing[] = []
  // The fits every limit passes that the mandate hands to a person, each with its refusal while
  // another fit passes without one.
  const handed = new Map<PassedOver, Passing>()
  const { suppliers: rules } = await deps.mandate()
  for (const candidate of fitsToCheck(found.candidates, rules)) {
    const builtAt = deps.clock()
    // A fit to bargain for is checked at the agent's opening, the terms it would sign first.
    const opening = candidate.bargain
      ? bargainPrices(candidate.version, want, await deps.bargainSecret()).opening
      : null
    const offer =
      opening === null
        ? candidate.version
        : proposedVersion(candidate.version, {
            unitPrice: opening,
            leadTime: candidate.version.rules.leadTime,
          })
    const checked = await deps.check({
      offer,
      quantity: want.quantity,
      builtAt,
      forPerson: true,
    })
    const { terms } = checked
    const missed = terms ? bookingRequestMismatch(request, terms) : null
    if (terms && !missed && checked.passes) {
      const passing = { candidate, terms, builtAt, opening, authorized: checked.authorized }
      if (checked.needsAdministrator) {
        const refusal = {
          code: 'approval.human_required',
          layer: 'sdk',
          amounts: checked.amounts,
        } as const
        const passed = { candidate, refusal, change: null }
        passedOver.push(passed)
        termsOf.set(passed, terms)
        handed.set(passed, passing)
        continue
      }
      passes.push(passing)
      if (how === null) break
      continue
    }
    const refusal = refusalOf(checked, missed)
    const change = missed ? null : wantChange(refusal, candidate.version.supplier, terms)
    const passed = { candidate, refusal, change }
    passedOver.push(passed)
    termsOf.set(passed, terms)
  }
  // A person who said how to pick, in this want or once for a budget, meant every fit their limits
  // allow, so those they'd decide are ranked too. When they said nothing, one is asked about only
  // when nothing books without them. A key set up for the one booking its person already approved
  // asks for no other.
  const said = how !== null && how.by !== 'budget_default'
  const asks = handed.size > 0 && !(await deps.beganAsOneBooking?.())
  if (asks && (said || passes.length === 0)) {
    const theirs = new Set(handed.values())
    passes.push(...theirs)
    passes.sort((a, b) => rankAmongAsked(a, b, theirs, found.candidates))
  }
  if (passes.length > 0) {
    const chosen =
      how === null
        ? (passes[0] as Passing)
        : pickOf(passes, how.pick, (p) => ({
            total: p.candidate.quote.total,
            deliverBy: p.candidate.deliverBy,
          }))
    const agentKey = await deps.agentKey()
    const { candidate, terms, builtAt, opening, authorized } = chosen
    const asked = [...handed.values()].includes(chosen)
    // Fits the check refused before the one chosen, in the order they were checked.
    const refusedFirst = passedOver.filter(
      (p) =>
        // One the pick ranked is behind the chosen fit, or is it.
        !(handed.has(p) && passes.includes(handed.get(p) as Passing)) &&
        found.candidates.indexOf(p.candidate) < found.candidates.indexOf(candidate),
    )
    const person = asked ? { needsAdministrator: true as const } : {}
    const picked =
      how === null
        ? null
        : { ...how, behind: passes.filter((p) => p !== chosen).map((p) => p.candidate) }
    if (opening !== null && candidate.bargain) {
      const bargain = { ...candidate, bargain: true as const }
      return {
        kind: 'bargain',
        candidate: bargain,
        opening,
        builtAt,
        authorized,
        agentKey,
        passedOver: refusedFirst,
        ...person,
        picked,
      }
    }
    return {
      kind: 'book',
      candidate,
      terms,
      builtAt,
      authorized,
      agentKey,
      passedOver: refusedFirst,
      ...person,
      picked,
    }
  }
  const first = passedOver[0]
  if (!first) return { kind: 'no_fit', listed: found.listed, testSellers: found.testSellers }
  // A refusal of something else, such as a seller Avow doesn't know, isn't about what was approved.
  const beyond = passedOver.find((p) => isAuthorityRefusal(p.refusal.code))
  if (beyond && (await deps.beganAsOneBooking?.())) {
    const unchanged = (p: PassedOver) => ({ ...p, change: null })
    return {
      kind: 'refused',
      best: unchanged(beyond),
      blocked: null,
      passedOver: passedOver.map(unchanged),
      oneBooking: true,
    }
  }
  let blocked: WantBlocked | null = null
  // A change for a seller the rules already name comes before one that would add a stranger.
  const inRules = (p: PassedOver) => rules.includes(p.candidate.version.supplier)
  for (const passed of [...passedOver.filter(inRules), ...passedOver.filter((p) => !inRules(p))]) {
    if (passed.change === null) continue
    const lifted = await liftFor(
      deps,
      want,
      { ...passed, change: passed.change },
      termsOf.get(passed) ?? null,
    )
    if (lifted.ok) {
      return {
        kind: 'needs_approval',
        best: { ...passed, change: passed.change },
        lift: lifted.lift,
        agentKey: await deps.agentKey(),
        passedOver,
      }
    }
    blocked ??= { passed, changes: lifted.changes, stop: lifted.stop }
  }
  return { kind: 'refused', best: blocked?.passed ?? first, blocked, passedOver }
}

/**
 * The usual ranking of two fits, with one that needs nobody before one a person decides when they
 * cost the same and deliver at the same moment, so a tie never asks for a yes.
 */
function rankAmongAsked(
  a: Passing,
  b: Passing,
  theirs: ReadonlySet<Passing>,
  ranked: readonly WantCandidate[],
): number {
  const even =
    a.candidate.quote.total === b.candidate.quote.total &&
    a.candidate.deliverBy === b.candidate.deliverBy &&
    (a.opening === null) === (b.opening === null)
  const needs = Number(theirs.has(a)) - Number(theirs.has(b))
  return even && needs !== 0 ? needs : ranked.indexOf(a.candidate) - ranked.indexOf(b.candidate)
}

/** Whether a check refused for what the mandate, its key or a person's approval allows. */
const isAuthorityRefusal = (code: ReasonCode) => /^(?:mandate|keychain|approval)\./.test(code)

/** How a want picked between fitting sellers, and the fits it checked and passed over. */
export interface WantRanked {
  pick: WantPick
  /**
   * Whether the person said so in this want, set it once for a weekly budget, or set nothing while
   * the agent acts under one, when it picks the cheapest.
   */
  by: WantPickedHow
  /** The fits the mandate check passed that the agent didn't book, in the order they were checked. */
  behind: WantCandidate[]
}

/** A fit the mandate check passed, with what the check built and read. */
interface Passing {
  candidate: WantCandidate
  terms: ServiceTerms
  builtAt: bigint
  /** The agent's opening a unit for a fit to bargain for, or null. */
  opening: bigint | null
  authorized: MandateLimits
}

/**
 * How a want picks between fits that pass: as the person said in this want, as they set once for
 * a weekly budget, the cheapest under a weekly budget when they set nothing, or not at all, when
 * the first that passes by the usual ranking is booked. Only a weekly budget lets an agent book
 * alone among sellers the person never saw, so a kept way to pick is read only under one.
 */
async function pickHow(
  deps: Pick<WantDeps, 'beganAsBudget' | 'preference'>,
  want: Want,
): Promise<Omit<WantRanked, 'behind'> | null> {
  if (want.pick) return { pick: want.pick, by: 'asked' }
  if (!(deps.beganAsBudget && (await deps.beganAsBudget()))) return null
  const set = deps.preference && !want.ignoreKeptPick ? await deps.preference() : null
  return set === null ? { pick: 'cheapest', by: 'budget_default' } : { pick: set, by: 'preference' }
}

/** The refusal a check gave, or the want's own when the terms it built miss what was asked. */
function refusalOf(checked: ServicePreflight, missed: ReasonCode | null): WantRefusal {
  if (missed) return { code: missed, layer: 'sdk', amounts: null }
  // A check that passes always carries terms, so the first branch is never reached.
  return checked.passes
    ? { code: 'terms.template_invalid', layer: 'sdk', amounts: null }
    : { code: checked.code, layer: checked.layer, amounts: checked.amounts }
}

/** The changes no request carries, which the administrator makes by signing a new mandate. */
type SignedChange = Extract<
  WantChange,
  { kind: 'raise_price_limit' } | { kind: 'raise_payment_limit' } | { kind: 'extend_mandate' }
>

/** The changes a want can put to the administrator as one `mandate_change` request. */
type AskableChange = Exclude<WantChange, SignedChange>

const isAskable = (c: WantChange): c is AskableChange =>
  c.kind !== 'raise_price_limit' && c.kind !== 'raise_payment_limit' && c.kind !== 'extend_mandate'

/** A reason line in the agent's words, or `fallback` when a request wouldn't take it. */
const reasonLine = (line: string, fallback: string) =>
  setupReasonJson.safeParse(line).success ? line : fallback

/**
 * How much later than the booking checked the assumed end of a mandate is, in seconds, since each
 * check builds the booking afresh, a moment after the last.
 */
const CHECKS_TAKE = 3600n

/**
 * Every change one refused fit needs, in one request where one can carry them. It applies the
 * change that lifts the refusal, checks the booking again under the mandate as the changes would
 * leave it, and repeats until the check passes, a refusal no change lifts, a change past the setup
 * ceilings or `WANT_CHANGE_STEPS` changes stops it. A change only a signed mandate makes is assumed
 * the same way, so what the booking needs beside it is found too. Each limit asked for is the least this
 * booking needs, and a cap is rounded up by `roundedUpWithin` and held at the ceiling when only the
 * rounding passes it. It asks for nothing and the checks it runs are the ones `check` runs.
 *
 * A fit to bargain for was refused at the agent's opening, and a change sized for the opening
 * could be too small for the price the agents agree. So its changes are found under the offer at
 * the budget's unit price, the most the agent agrees to, as `plannedQuote` sizes a setup.
 */
export async function liftFor(
  deps: Pick<WantDeps, 'check' | 'mandate' | 'ceilings' | 'clock' | 'keyEnds'>,
  want: Pick<Want, 'quantity' | 'maxTotal'>,
  passed: PassedOver & { change: WantChange },
  firstTerms: ServiceTerms | null,
): Promise<{ ok: true; lift: WantLift } | { ok: false; changes: WantChange[]; stop: WantStop }> {
  const { candidate } = passed
  const supplier = candidate.version.supplier
  const mandate = await deps.mandate()
  const until = firstTerms?.backing.releaseDate
  if (until !== undefined && until > mandate.expiry) {
    // Past the key's own end no change to this agent helps, whatever else refuses, so what this
    // agent holds or spent says nothing of what the booking needs.
    const keyEnds = (await deps.keyEnds?.()) ?? mandate.expiry
    if (until > keyEnds) {
      const changes: WantChange[] = [{ kind: 'extend_mandate', until }]
      return { ok: true, lift: { changes, request: null, newAgent: true } }
    }
  }
  const ceilings = await deps.ceilings()
  const asked: NamedMandateChange = { reasons: {} }
  const signed: SignedLimits = {}
  const changes: WantChange[] = []
  const stop = (s: WantStop) => ({ ok: false as const, changes, stop: s })
  const offer = candidate.bargain ? budgetVersion(candidate.version, want) : candidate.version
  let refusal = passed.refusal
  let terms = firstTerms
  if (candidate.bargain) {
    const atBudget = await deps.check({
      offer,
      quantity: want.quantity,
      builtAt: deps.clock(),
      forPerson: true,
    })
    // A mandate that refuses the opening refuses a higher price too, so this check refuses, and
    // its refusal and terms replace the opening's.
    if (!atBudget.passes) {
      refusal = refusalOf(atBudget, null)
      terms = atBudget.terms
    }
  }
  for (let step = 0; step < WANT_CHANGE_STEPS; step++) {
    const change = wantChange(refusal, supplier, terms)
    if (!change) return stop({ kind: 'refusal', refusal })
    const at = { mandate, ceilings, refusal, candidate }
    const added = isAskable(change)
      ? addToRequest(asked, change, at)
      : addToSigned(signed, asked, change, at)
    if ('unaskable' in added) return stop({ kind: 'unaskable', detail: added.unaskable })
    for (const c of added) {
      // A later figure for the same limit replaces the earlier one, as it does in the request.
      const at = changes.findIndex((p) => sameField(p, c))
      if (at === -1) changes.push(c)
      else changes[at] = c
    }
    let assume: MandateChangeTerms | undefined
    try {
      if (changes.some(isAskable)) {
        const ask = mandateChangeAsk(mandate, asked, { now: deps.clock(), ceilings })
        if (ask.kind !== 'mandate_change') throw new RangeError('a change asks as mandate_change')
        assume = ask.terms
      }
    } catch (error) {
      if (error instanceof MandateChangeRefused) {
        return stop({ kind: 'over_ceiling', detail: error.message })
      }
      if (error instanceof RangeError) return stop({ kind: 'unaskable', detail: error.message })
      throw error
    }
    const checked = await deps.check({
      offer,
      quantity: want.quantity,
      builtAt: deps.clock(),
      forPerson: true,
      ...(assume ? { assume } : {}),
      ...(changes.every(isAskable) ? {} : { assumeSigned: { ...signed } }),
    })
    terms = checked.terms
    if (checked.passes && checked.terms) {
      if (changes.every(isAskable)) return { ok: true, lift: { changes, request: asked } }
      const { categories, reasons } = asked
      const services = categories &&
        reasons.categories && { categories, reasons: { categories: reasons.categories } }
      return { ok: true, lift: { changes, request: null, ...(services ? { services } : {}) } }
    }
    refusal = refusalOf(checked, null)
  }
  return stop({ kind: 'steps' })
}

/** Whether two changes set the same field of a mandate, so the later one stands. */
const sameField = (a: WantChange, b: WantChange) =>
  a.kind === b.kind && (a.kind !== 'raise_limit' || b.kind !== 'raise_limit' || a.limit === b.limit)

/**
 * Puts one change only a signed mandate makes into the limits the next check assumes. A price limit
 * for one commitment above the mandate's limit over a period raises that one to match, since a
 * mandate can't allow a higher price for one commitment than over its period.
 */
function addToSigned(
  signed: SignedLimits,
  asked: NamedMandateChange,
  change: SignedChange,
  at: Parameters<typeof addToRequest>[2],
): ReturnType<typeof addToRequest> {
  switch (change.kind) {
    case 'raise_payment_limit':
      signed.dailyLimit = fromDollars(change.to)
      return [change]
    case 'extend_mandate':
      signed.expiry = change.until + CHECKS_TAKE
      return [change]
    case 'raise_price_limit': {
      signed.priceCapPerCommitment = fromDollars(change.to)
      const period = asked.pricePeriodLimit ?? at.mandate.pricePeriodLimit
      if (!period || signed.priceCapPerCommitment <= period.amount) return [change]
      const alongside = { to: change.to, period: period.period }
      const raised = addToRequest(asked, { kind: 'raise_price_period_limit', ...alongside }, at)
      return 'unaskable' in raised ? raised : [change, ...raised]
    }
  }
}

/**
 * Puts one change into the request being built, with its reason, and gives the changes as the
 * request now holds them, a limit rounded up as a setup's is. A raise for one commitment above
 * what the mandate holds at once raises what it holds at once to match, since a mandate can't
 * allow more for one commitment than at once.
 */
function addToRequest(
  asked: NamedMandateChange,
  change: AskableChange,
  at: { mandate: Mandate; ceilings: SetupCeilings; refusal: WantRefusal; candidate: WantCandidate },
): WantChange[] | { unaskable: string } {
  const { mandate, ceilings, refusal, candidate } = at
  const reserve = refusal.amounts?.needed ?? 0n
  // A fit to bargain for reserves what the agreed price takes, at most the budget's reserve.
  const most = candidate.bargain ? 'at most ' : ''
  switch (change.kind) {
    case 'name_supplier': {
      const id = change.supplier
      asked.suppliers = { add: [...(asked.suppliers?.add ?? []), id], remove: [] }
      const byId = `This booking is with ${id}, which the mandate doesn't name`
      // A test seller's name ends with its test business label. Any other name is another
      // business's own words, so the reason names that business by its id alone.
      asked.reasons.suppliers = candidate.testBusiness
        ? reasonLine(
            `This booking is with ${shownText(candidate.supplier.name)}, which the mandate doesn't name`,
            byId,
          )
        : byId
      return [change]
    }
    case 'allow_category': {
      const held = asked.categories ?? mandate.categories
      const known: readonly string[] = SETUP_CATEGORIES
      const other = held.filter((c) => !known.includes(c))
      if (other.length > 0) {
        return {
          unaskable: `the mandate commits to ${other.join(', ')}, which a request can't keep while it adds services`,
        }
      }
      asked.categories = SETUP_CATEGORIES.filter((c) => held.includes(c) || c === change.category)
      asked.reasons.categories = "This booking is a service, which the mandate doesn't commit to"
      return [change]
    }
    case 'raise_limit': {
      const needed = fromDollars(change.to)
      if (change.limit === 'per_commitment') {
        const to = roundedUpWithin(needed, ceilings.capPerCommitment)
        asked.capPerCommitment = to
        asked.reasons.capPerCommitment = `This booking reserves ${most}${formatUsd(reserve)}${roundedWords(to, needed)}`
        const raised: WantChange[] = [
          { kind: 'raise_limit', limit: 'per_commitment', to: toDollars(to) },
        ]
        const atOnce = asked.capOpenReserves ?? mandate.capOpenReserves
        if (to > atOnce) {
          asked.capOpenReserves = to
          asked.reasons.capOpenReserves = `A mandate can't allow more for one commitment than at once, and this booking needs ${formatUsd(to)} for one`
          raised.push({ kind: 'raise_limit', limit: 'open_reserves', to: toDollars(to) })
        }
        return raised
      }
      const to = roundedUpWithin(needed, ceilings.capOpenReserves)
      const held = needed - reserve
      asked.capOpenReserves = to
      asked.reasons.capOpenReserves = `${formatUsd(held)} is already held and this booking holds ${most}${formatUsd(reserve)}, ${formatUsd(needed)} in all${roundedWords(to, needed)}`
      return [{ kind: 'raise_limit', limit: 'open_reserves', to: toDollars(to) }]
    }
    case 'raise_price_period_limit': {
      const period = (asked.pricePeriodLimit ?? mandate.pricePeriodLimit)?.period
      if (period === undefined) return { unaskable: 'the mandate holds no limit over a period' }
      const amount = fromDollars(change.to)
      const price = refusal.amounts?.price ?? 0n
      asked.pricePeriodLimit = { amount, period }
      asked.reasons.pricePeriodLimit = `${formatUsd(amount - price)} is already committed in the period and this booking's price is ${formatUsd(price)}`
      return [change]
    }
  }
}

/** How a limit asked for relates to the figure needed, as a reason ends. */
const roundedWords = (to: bigint, needed: bigint) =>
  to === needed
    ? ''
    : to === roundedUpLimit(needed)
      ? `, rounded up to ${formatUsd(to)}`
      : `, rounded up to the ${formatUsd(to)} setup ceiling`

/** What a want booked, read from the order once its reserve is funded, for the report. */
export interface WantReceipt {
  item: string
  quantity: number
  unitPrice: bigint
  /** The price of the whole booking, paid outside the lock by the route the offer names. */
  price: bigint
  /** How the price is paid, outside the lock, and by when. */
  payment: ServiceTerms['subject']['payment']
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
  /** The enforceable fields that say what cancelling costs and when, in micros. */
  cancellation: CancellationTerms
}

/** The receipt for an order whose reserve is funded, or null while it isn't. */
export function wantReceipt(order: ServiceOrder): WantReceipt | null {
  if (order.status !== 'reserved' && order.status !== 'accepted') return null
  return termsReceipt(order.quote.terms)
}

/** The receipt for a booking of these terms, read from the terms alone. */
export function termsReceipt(terms: ServiceTerms): WantReceipt {
  const charge = (kind: 'lateCancellation' | 'noShow') =>
    terms.remedies.charges.find((c) => c.kind === kind)?.amount ?? 0n
  return {
    item: terms.subject.item.name,
    quantity: terms.subject.quantity,
    unitPrice: terms.consideration.amount,
    price: servicePrice(terms),
    payment: terms.subject.payment,
    reserve: terms.backing.amount,
    deliverBy: terms.subject.delivery.by,
    acceptBy: terms.remedies.acceptBy,
    freeCancelBy: terms.remedies.freeCancelBy,
    lateCancellation: charge('lateCancellation'),
    noShow: charge('noShow'),
    contestWindow: terms.resolution.contestWindow,
    releaseDate: terms.backing.releaseDate,
    cancellation: cancellationTermsOf(terms),
  }
}

/**
 * The item of the offer a choice rests on, which a want that names no unit of time is read in, or
 * null when no offer fits.
 */
export function fitOf(choice: WantChoice): string | null {
  switch (choice.kind) {
    case 'book':
    case 'bargain':
      return choice.candidate.version.item.name
    case 'needs_approval':
    case 'refused':
      return choice.best.candidate.version.item.name
    default:
      return null
  }
}
