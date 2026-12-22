import {
  type DeclineReason,
  enforceableTerms,
  formatUsd,
  lengthOf,
  newSalt,
  type OfferQuote,
  offerDeliveryAfter,
  offerQuote,
  proposedVersion,
  type ReasonCode,
  SERVICE_CATEGORY,
  SERVICE_CHARGE_AFTER,
  SETUP_BOOKING_REFRESH_HEADROOM,
  SETUP_SUPPLIERS_MAX,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type SetupAsked,
  type SetupBooking,
  type SetupBudget,
  type SetupBusiness,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SetupCeilings,
  type SetupChoices,
  type SetupProblem,
  sameHex,
  sameSetupBooking,
  serviceOfferTerms,
  serviceOfferVersionJson,
  setupAskedProblem,
  setupBookingJson,
  setupBudgetBounds,
  setupBudgetEnd,
  setupBudgetWeeklyDefault,
  setupCeilingProblem,
  setupDailyLimitProblem,
  setupOfferedBudgetProblem,
  setupReasonJson,
  setupTermsProblem,
  termsHash,
} from '@avow-finance/spec'
import { type Address, type Hex, toHex } from 'viem'
import { sandboxAgent } from './agent.js'
import { loadSandboxDeployment } from './deployment.js'
import { type FirmQuoteAsker, sandboxFirmQuoteAsker } from './firm-quote-buying.js'
import type { MandateLimits } from './mandate-limits.js'
import { bookingAvowHolds, bookingFromQuote } from './quoted-booking.js'
import { roundedUpLimit, roundedUpWithin } from './rounded-limit.js'
import type { SandboxServices, ServiceBuyOutcome } from './services.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import {
  prepareSetupKey,
  readSetupBooking,
  readSetupCeilings,
  readSetupChoices,
  readSetupStanding,
  type SetupCallOptions,
  type SetupProposal,
} from './setup-request.js'
import { readJson, type SandboxStore, write } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { type SandboxTestSellers, sandboxTestSellers, testSellerIds } from './test-sellers.js'
import { isUtcOffset, momentWords } from './time-words.js'
import { discoverForWant, type Want, type WantCandidate } from './want.js'
import { plainPlural } from './want-numbers.js'
import { budgetUnitPrice, budgetVersion, openingPrice } from './want-opening.js'

/**
 * A want from an agent whose person has no business yet. The agent can't search Avow's directory,
 * since only an enrolled key signs a search, so it reads the test sellers the sandbox lists, which
 * anyone can read. It ranks the fits by the same `rankOffers` and `offerFits` a want with authority
 * uses, and proposes a setup for one booking of the best fit the deployment's setup ceilings
 * allow. It fixes that booking before it asks, its commitment id, salt and exact terms built now,
 * and proposes a buyer's mandate held to it: that seller alone, services alone, the booking's
 * reserve for one commitment and at once, and an end once the booking's reserve is released. One
 * line in the SDK's words says why each limit is what it is.
 *
 * When the best fit lists over the budget and opens its price, the agent can't open a thread yet,
 * since every move in a thread is signed by an enrolled key under a mandate. So it asks the seller
 * once for a firm quote, signed by the key the setup will enroll: the units, the moment it builds the
 * terms at, the commitment id and salt it fixes, and its opening price, below the listing as a
 * thread's opening is. The seller's agent answers once, with a quote at the price its bargaining
 * rule picks, signed over the exact terms hash, or a decline. When the quote's signature and terms
 * check, it's within the budget and the setup the booking needs stands at the quote's price, the
 * setup approves that one booking, carrying the quote, so the person approves the terms the seller
 * signed. A seller that hasn't opted in to answer such asks says nothing.
 *
 * When the seller doesn't answer, declines, or quotes over the budget, or its quote doesn't check,
 * the setup approves no booking. It proposes ongoing authority sized for a booking within the
 * budget, its reasons say the seller's ask and that the agent bargains within the budget, and the
 * agent bargains once the setup is active, before it reserves anything. The mandate's caps then hold
 * the reserve to what a booking within the budget takes. `firmQuote` on the choice says which.
 *
 * Beside a booking, where the deployment says it takes one, the setup offers a budget, which
 * `wantBudget` builds: up to the want's `max_total` a booking, three bookings' worth over the whole
 * budget until it ends, with any of the test sellers, for a week. The person chooses on the page
 * between allowing the booking once and allowing the budget, and the agent never picks. A booking whose reserve is released after the week, or a
 * budget the ceilings refuse, gets no budget, so the page offers Allow once alone.
 *
 * The proposal grants nothing. The person creates the business's passkey on the setup page and
 * approves the setup and that one booking with it. Once the setup is active, the agent orders
 * exactly that booking, under the salt it fixed, and funds it with the approval the page signed,
 * with the mandate check run again at that moment and Avow's relay paying the fee.
 */

/** What an agent with no business tells its person the business and the agent are called. */
export interface WantSetupDraft {
  business: SetupBusiness
  /** The name the person sees for the agent, held to `AGENT_LABEL_RULE`. */
  label: string
  /**
   * The person's request in one short line of the agent's own words, such as "8 H100s for 24 hours
   * by Friday, no more than $400", held to `SETUP_ASKED_WORDS_RULE`. The setup page shows it in
   * quotes as the agent's. Left out, the page says the want's fields alone.
   */
  words?: string
}

/** What a want with no business found before anything is sent. */
export type WantSetupChoice =
  /**
   * The best fit the ceilings allow, with the setup proposed for it. A fit booked at its listing
   * has its booking fixed, and a fit the agent bargains for has none, since no terms are agreed.
   */
  | ({
      kind: 'propose'
      candidate: WantCandidate
      /** Better fits whose reserve or end the setup ceilings refuse, best first. */
      overCeiling: WantCandidate[]
      /** What came of asking the seller for a firm quote, or null when no quote was asked. */
      firmQuote: FirmQuoteNote | null
    } & (
      | {
          /** A budget rides only beside a booking, as `budget` on the proposal when one is offered. */
          proposal: SetupProposal & { booking: SetupBooking }
          /** The booking's order, which the agent sends once the setup is active. */
          booked: BookedWant
        }
      | { proposal: SetupProposal & { booking?: undefined; budget?: undefined }; booked: null }
    ))
  /** Offers fit, and the ceilings refuse a setup for every one, the best named with why. */
  | { kind: 'over_ceiling'; best: WantCandidate; problem: SetupProblem }
  /** No test seller's offer fits, or the sandbox lists none. */
  | { kind: 'no_fit'; testSellers: boolean }

/**
 * What came of asking a seller for a firm quote. Every total is the whole booking's price: what the
 * agent opened at, and what the seller quoted. A quote is said to be agreed only once its
 * signature and terms check, so no answer says a price no signed quote holds.
 */
export type FirmQuoteNote =
  /** The seller's agent signed a quote within the budget, and the setup approves that booking. */
  | { outcome: 'agreed'; opening: bigint; agreed: bigint; unitPrice: bigint }
  /** The seller declined, with a reason its buyer may hear. */
  | { outcome: 'declined'; opening: bigint; reason: DeclineReason }
  /** The seller didn't answer in time. */
  | { outcome: 'no_answer'; opening: bigint }
  /** Avow refused the ask with this reason before any seller saw it. */
  | { outcome: 'ask_refused'; opening: bigint; reason: ReasonCode }
  /** The seller hasn't opted in to answer firm quote asks. */
  | { outcome: 'not_answering'; opening: bigint }
  /** Avow carries no firm quote asks on this deployment. */
  | { outcome: 'unavailable'; opening: bigint }
  /** The seller quoted, over the budget. */
  | { outcome: 'over_budget'; opening: bigint; quoted: bigint }
  /** The quote didn't check, or the setup its booking needs can't stand, for this reason. */
  | { outcome: 'refused'; opening: bigint; reason: ReasonCode }

/** What a want with no business reads, which `proposeForWant` wires to the sandbox and a test replaces. */
export interface WantSetupDeps {
  clock: () => bigint
  testSellers: () => Promise<SandboxTestSellers>
  ceilings: () => Promise<SetupCeilings>
  /** The arbiter and day-90 share the deployment's approvals name, which the terms carry. */
  settlement: () => Promise<ServiceSettlement>
  /** The payee Avow registered for a supplier, which the booking's approval names. */
  payeeOf: (supplier: string) => Promise<Address>
  /** 32 random bytes, for the booking's commitment id and salt. */
  random?: () => Hex
  /**
   * Asks a seller once for a firm quote, signed by the key the setup enrolls. Left out, a fit the
   * agent bargains for asks nothing and its setup approves no booking.
   */
  firmQuote?: () => Promise<FirmQuoteAsker>
  /** The signing key Avow registered for a supplier, which a firm quote has to be signed by. */
  signingKeyOf?: (supplier: string) => Promise<Address>
  /**
   * Which choices the deployment's setups may offer beside a booking, as Avow publishes them. Left
   * out, or where Avow takes no budget, a setup offers Allow once alone.
   */
  choices?: () => Promise<SetupChoices>
}

/**
 * The order a setup's booking makes once the setup is active: the offer version whole, the units,
 * the moment its terms were built and the commitment id and salt the agent fixed, so the supplier
 * quotes exactly the terms whose hash the person approved.
 */
export interface BookedWant {
  offer: ServiceOfferVersion
  quantity: number
  builtAt: bigint
  booking: SetupBooking
}

const DAY = 86_400n

/** The last second of the UTC day `at` falls on, as a setup ends a mandate. */
const endOfDay = (at: bigint): bigint => (at / DAY + 1n) * DAY - 1n

/**
 * The quote a setup is sized for. A fit the agent books at its listing is its listed quote. A fit
 * it bargains for is priced at the budget's unit price, the most the agent agrees to, so the
 * mandate holds no more than a booking within the person's budget reserves, and the agent can't
 * reserve for the listed price it bargains down from.
 */
export function plannedQuote(want: Want, candidate: WantCandidate): OfferQuote {
  if (!candidate.bargain) return candidate.quote
  return offerQuote(budgetVersion(candidate.version, want), want.quantity)
}

/**
 * The buyer's mandate a want the agent bargains for needs from `candidate`, ongoing authority sized
 * by `plannedQuote` for a booking within the budget, since no terms are agreed before approval and
 * so no booking can be fixed. Each cap is that booking's reserve rounded up by `roundedUpLimit` and
 * held at the ceiling when only the rounding passes it, and the cap for one commitment is never
 * above the cap held at once, as a mandate requires. The mandate ends at the end of the UTC day the
 * reserve would come back if the booking delivered at the want's deadline, since a booking made
 * later than now still has to deliver by then, and a service's reserve comes back
 * `SERVICE_CHARGE_AFTER` after its delivery deadline.
 */
export function bargainSetupBuyer(
  want: Want,
  candidate: WantCandidate,
  ceilings: SetupCeilings,
): SetupBuyer {
  const reserve = plannedQuote(want, candidate).reserve
  const atOnce = roundedUpWithin(reserve, ceilings.capOpenReserves)
  const one = roundedUpWithin(reserve, ceilings.capPerCommitment)
  return {
    suppliers: [candidate.version.supplier],
    categories: [SERVICE_CATEGORY],
    capPerCommitment: one < atOnce ? one : atOnce,
    capOpenReserves: atOnce,
    pricePeriodLimit: null,
    expiry: endOfDay(want.deliverBy + SERVICE_CHARGE_AFTER),
  }
}

/**
 * The buyer's mandate a setup for one booking needs: the booking's supplier alone, services alone,
 * exactly the booking's reserve for one commitment and at once, so the lock holds the agent to that
 * amount, and an end at the end of the UTC day the booking's reserve is released, since the reserve
 * check refuses a mandate that ends before.
 *
 * A booking at a seller's firm quote can be refreshed while its setup waits, which moves every time
 * in its terms later, so its mandate ends `SETUP_BOOKING_REFRESH_HEADROOM` past the first release
 * and a refresh never needs a longer one. Given the moment and the deployment's ceilings, a
 * mandate that the headroom alone would carry past the lifetime ceiling ends at the first release
 * instead, so the headroom never costs a fit, and a refresh that would then outlast it is refused
 * before it's sent.
 */
export function wantSetupBuyer(
  booking: SetupBooking,
  fit?: { now: bigint; ceilings: SetupCeilings },
): SetupBuyer {
  const release = enforceableTerms(booking.terms).releaseDate
  const buyer: SetupBuyer = {
    suppliers: [booking.supplier],
    categories: [SERVICE_CATEGORY],
    capPerCommitment: booking.reserve,
    capOpenReserves: booking.reserve,
    pricePeriodLimit: null,
    expiry: endOfDay(release),
  }
  if (booking.quote === undefined) return buyer
  const roomy = { ...buyer, expiry: endOfDay(release + SETUP_BOOKING_REFRESH_HEADROOM) }
  if (fit === undefined) return roomy
  const over = (b: SetupBuyer) => setupCeilingProblem({ buyer: b, seller: null }, fit) !== null
  return over(roomy) && !over(buyer) ? buyer : roomy
}

/**
 * The budget a setup offers beside `booking` at `now`, or null when none can stand: the want's
 * `max_total` a booking, held at the lowest ceiling `setupBudgetBounds` gives, three bookings'
 * worth over the whole budget until it ends, the booking's supplier and the other test sellers the
 * sandbox lists, and the week `setupBudgetEnd` gives. It's checked with `setupOfferedBudgetProblem`, the check
 * Avow runs, so a booking released after the week gets none and the page offers Allow once alone.
 * The suppliers are test businesses, and nothing here checks who they are.
 */
export function wantBudget(
  want: Pick<Want, 'maxTotal'>,
  booking: SetupBooking,
  c: { now: bigint; ceilings: SetupCeilings; testSellers: readonly string[] },
): SetupBudget | null {
  const { least, most } = setupBudgetBounds(booking, c.ceilings)
  const amount = most !== null && want.maxTotal > most ? most : want.maxTotal
  if (amount < least) return null
  const suppliers = [...new Set([booking.supplier, ...c.testSellers])].slice(0, SETUP_SUPPLIERS_MAX)
  const budget: SetupBudget = {
    amount,
    weeklyTotal: setupBudgetWeeklyDefault(amount),
    suppliers,
    expiry: setupBudgetEnd(c.now),
  }
  return setupOfferedBudgetProblem(budget, booking, c) ? null : budget
}

const randomBytes = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)))

/**
 * The one booking of `candidate` a setup approves, built at `builtAt`: the terms the supplier's
 * offer builds for the want's units, under a salt and a commitment id the agent fixes now, so the
 * person approves the terms hash the supplier will sign once the setup is active.
 */
export function wantBooking(
  want: Want,
  candidate: Pick<WantCandidate, 'version'>,
  o: { builtAt: bigint; settlement: ServiceSettlement; payee: Address; random?: () => Hex },
): BookedWant {
  const random = o.random ?? randomBytes
  const terms = serviceOfferTerms(candidate.version, want.quantity, o.builtAt, o.settlement)
  const salt = o.random ? random() : newSalt()
  return {
    offer: candidate.version,
    quantity: want.quantity,
    builtAt: o.builtAt,
    booking: {
      supplier: candidate.version.supplier,
      payee: o.payee,
      category: SERVICE_CATEGORY,
      commitmentId: random(),
      salt,
      terms,
      termsHash: termsHash(terms, salt),
      reserve: enforceableTerms(terms).reserve,
    },
  }
}

const units = (n: number) => `${n} unit${n === 1 ? '' : 's'}`
const days = (seconds: bigint) => {
  const n = seconds / DAY
  return n === 1n ? 'a day' : `${n} days`
}

/** Words a person's want may hold for the echo, plain letters, digits and single spaces. */
const ECHOABLE = /^[A-Za-z0-9]+(?: [A-Za-z0-9]+)*$/

/**
 * The want's quantity in the person's own words, such as "192 H100 hours", or null when the want
 * doesn't carry enough to say that honestly. It's said only when the person's words are the end of
 * the chosen item's name, so each unit is one of what they named, and only when a plain "s" makes
 * them plural. A want for "H100" that books "Test H100 hour" stays null, since 192 of them are
 * hours and not H100s.
 */
export function wantQuantityWords(want: Want, itemName: string): string | null {
  const what = want.what.trim()
  if (what.length > 40 || !ECHOABLE.test(what) || !/[a-z]$/.test(what)) return null
  const name = itemName.trim().toLowerCase()
  const words = what.toLowerCase()
  if (name !== words && !name.endsWith(` ${words}`)) return null
  // Only a plain "s" is added, so words that would take "es" or "ies" aren't echoed.
  return plainPlural(want.quantity, what)
}

/**
 * One reason for each limit of `buyer`, in the SDK's words, from the want and the offer's figures.
 * No reason holds a word the seller wrote, so an offer's text can't pose as the agent's reason on
 * the setup page. A test seller is named by the name the sandbox lists, which carries its test
 * business label, and any other seller by its business ID alone.
 */
export function wantSetupReasons(
  want: Want,
  candidate: WantCandidate,
  buyer: SetupBuyer,
  /** The one booking the setup approves at a seller's firm quote, when it approves one. */
  quoted?: BookedWant,
): SetupBuyerReasons {
  const { version } = candidate
  const quote = quoted ? offerQuote(quoted.offer, quoted.quantity) : plannedQuote(want, candidate)
  const reserve = formatUsd(quote.reserve)
  const booking = wantQuantityWords(want, version.item.name) ?? units(want.quantity)
  const at = (unix: bigint) => momentWords(unix, want.offsetMinutes)
  const after = lengthOf(offerDeliveryAfter(version))
  const needed = `Needed by ${at(want.deliverBy)}`
  const until = `so the mandate runs until ${at(buyer.expiry)}`
  const later = days(SERVICE_CHARGE_AFTER)
  // When the person needs it and when the offer delivers, said together so they can't disagree,
  // in the fullest words that fit what a reason holds.
  const expiry =
    [
      ...(after
        ? [
            `${needed}. It delivers ${after} after booking and its reserve comes back ${later} later, ${until}`,
            `${needed}. Delivered ${after} after booking, reserve back ${later} later, ${until}`,
          ]
        : []),
      `${needed}. The reserve comes back ${later} after delivery is due, ${until}`,
    ].find((line) => setupReasonJson.safeParse(line).success) ?? `${needed}, ${until}`
  // A fixed booking's caps are its reserve exactly, and a bargain's and an older proposal's were
  // rounded up.
  const rounded = (cap: bigint) =>
    cap === quote.reserve
      ? ''
      : cap === roundedUpLimit(quote.reserve)
        ? `, rounded up to ${formatUsd(cap)}`
        : `, held at the ${formatUsd(cap)} setup ceiling`
  const budget = formatUsd(want.maxTotal)
  const asked = formatUsd(candidate.quote.total)
  // A fit the agent bargains for says the seller's ask, and sizes each cap for a booking within
  // the budget, so no reason says a price nobody agreed.
  const lines = (seller: string, from: string): SetupBuyerReasons =>
    candidate.bargain && !quoted
      ? {
          suppliers: `${seller} asks ${asked} for ${booking}, over the ${budget} budget, so this agent bargains within it before booking`,
          categories:
            'The booking is an order of a service, so the mandate commits to services alone',
          capPerCommitment: `Booking ${booking}${from} within ${budget} reserves at most ${reserve}${rounded(buyer.capPerCommitment)}`,
          capOpenReserves: `This one booking is all the mandate holds at once, at most a ${reserve} reserve${rounded(buyer.capOpenReserves)}`,
          expiry,
        }
      : {
          suppliers: quoted
            ? `${seller} quoted ${formatUsd(quote.total)} for ${booking}, down from its ${asked} listing`
            : `${seller} sells the best fit for this want, ${booking} for ${formatUsd(quote.total)}`,
          categories:
            'The booking is an order of a service, so the mandate commits to services alone',
          capPerCommitment: `Booking ${booking}${from} reserves ${reserve}${rounded(buyer.capPerCommitment)}`,
          capOpenReserves: `This one booking is all the mandate holds at once, its ${reserve} reserve${rounded(buyer.capOpenReserves)}`,
          expiry,
        }
  const fits = (r: SetupBuyerReasons) =>
    Object.values(r).every((line) => setupReasonJson.safeParse(line).success)
  const byId = `business ${version.supplier}`
  const tries = [
    ...(candidate.testBusiness
      ? [lines(candidate.supplier.name, ` from ${candidate.supplier.name}`)]
      : []),
    lines(byId, ` from ${byId}`),
    lines('This seller', ''),
  ]
  return tries.find(fits) ?? (tries[tries.length - 1] as SetupBuyerReasons)
}

/**
 * The person's ask a setup for `want` carries, with the agent's words for it when it wrote any, so
 * the setup page opens with what the person asked for. `readWantInput` holds the want's words for
 * what it wants to `setupAskedWhatFits` where they enter, and Avow refuses a setup whose ask
 * doesn't read.
 */
export function wantAsked(want: Want, words?: string): SetupAsked {
  return {
    what: want.what,
    quantity: want.quantity,
    deliverBy: want.deliverBy,
    maxTotal: want.maxTotal,
    ...(words === undefined ? {} : { words }),
  }
}

/**
 * Finds what a want with no business would book and the setup it needs, and sends nothing. It
 * ranks the test sellers' fits as `discoverForWant` does and proposes a setup for the best one the
 * ceilings allow, at `clock()`.
 */
export async function chooseForSetup(
  deps: WantSetupDeps,
  want: Want,
  draft: WantSetupDraft,
): Promise<WantSetupChoice> {
  const asked = wantAsked(want, draft.words)
  const now = deps.clock()
  // Read once, for the fits and for the budget's suppliers alike.
  let read: Promise<SandboxTestSellers> | null = null
  const testSellers = () => {
    read ??= deps.testSellers()
    return read
  }
  // A budget is offered only where Avow says it takes one, read once when a booking needs it.
  let offered: Promise<boolean> | null = null
  const budgetFor = async (booking: SetupBooking, at: bigint): Promise<SetupBudget | null> => {
    offered ??= deps.choices ? deps.choices().then((c) => c.budget) : Promise.resolve(false)
    if (!(await offered)) return null
    return wantBudget(want, booking, {
      now: at,
      ceilings,
      testSellers: testSellerIds(await testSellers()),
    })
  }
  const found = await discoverForWant(
    {
      // Only an enrolled key signs a search of Avow's directory, so an agent with no business reads
      // the test sellers alone.
      search: async () => ({
        ok: false,
        reason: 'offer.listing_unavailable',
        notice: WANT_DIRECTORY_NEEDS_AUTHORITY,
      }),
      testSellers,
    },
    want,
    now,
  )
  if (found.candidates.length === 0) return { kind: 'no_fit', testSellers: found.testSellers }
  const ceilings = await deps.ceilings()
  const settlement = await deps.settlement()
  const overCeiling: WantCandidate[] = []
  let first: SetupProblem | null = null
  for (const candidate of found.candidates) {
    // A fit the agent bargains for has no agreed terms before approval, so its setup fixes no
    // booking and proposes ongoing authority sized for a booking within the budget.
    if (candidate.bargain) {
      const buyer = bargainSetupBuyer(want, candidate, ceilings)
      const problem = setupCeilingProblem({ buyer, seller: null }, { now, ceilings })
      if (problem) {
        first ??= problem
        overCeiling.push(candidate)
        continue
      }
      // A seller's firm quote that checks lets the setup approve that one booking.
      const quoted = deps.firmQuote
        ? await quotedSetup(deps, await deps.firmQuote(), {
            want,
            candidate,
            now,
            settlement,
            ceilings,
            asked,
          })
        : null
      if (quoted?.booked) {
        const budget = await budgetFor(quoted.booked.booking, quoted.at)
        return {
          kind: 'propose',
          candidate,
          overCeiling,
          firmQuote: quoted.note,
          booked: quoted.booked,
          proposal: {
            business: draft.business,
            label: draft.label,
            buyer: quoted.buyer,
            seller: null,
            reasons: {
              buyer: wantSetupReasons(want, candidate, quoted.buyer, quoted.booked),
              seller: null,
            },
            booking: quoted.booked.booking,
            asked,
            ...(budget ? { budget } : {}),
          },
        }
      }
      return {
        kind: 'propose',
        candidate,
        overCeiling,
        firmQuote: quoted ? quoted.note : null,
        booked: null,
        proposal: {
          business: draft.business,
          label: draft.label,
          buyer,
          seller: null,
          reasons: { buyer: wantSetupReasons(want, candidate, buyer), seller: null },
          asked,
        },
      }
    }
    const version = candidate.version
    const booked = wantBooking(want, candidate, {
      builtAt: now,
      settlement,
      payee: await deps.payeeOf(version.supplier),
      ...(deps.random ? { random: deps.random } : {}),
    })
    // The listing fit the want when it was read, so the booking built from it at the same moment
    // carries the ask out. One that doesn't is a fault here, and nothing is sent.
    const unasked = setupAskedProblem(asked, booked.booking)
    if (unasked)
      throw new Error(`The booking built for this want doesn't fit it: ${unasked.detail}`)
    const buyer = wantSetupBuyer(booked.booking)
    // The key's one-time limit is the reserve, which the daily ceiling holds too.
    const problem =
      setupCeilingProblem({ buyer, seller: null }, { now, ceilings }) ??
      setupDailyLimitProblem(booked.booking.reserve, ceilings)
    if (problem) {
      first ??= problem
      overCeiling.push(candidate)
      continue
    }
    const budget = await budgetFor(booked.booking, now)
    return {
      kind: 'propose',
      candidate,
      overCeiling,
      firmQuote: null,
      booked,
      proposal: {
        business: draft.business,
        label: draft.label,
        buyer,
        seller: null,
        reasons: { buyer: wantSetupReasons(want, candidate, buyer), seller: null },
        booking: booked.booking,
        asked,
        ...(budget ? { budget } : {}),
      },
    }
  }
  return {
    kind: 'over_ceiling',
    best: found.candidates[0] as WantCandidate,
    problem: first as SetupProblem,
  }
}

/** A firm quote's booking and the setup it needs, or only what came of asking. */
type QuotedSetup =
  | { note: FirmQuoteNote; booked: BookedWant; buyer: SetupBuyer; at: bigint }
  | { note: FirmQuoteNote; booked?: undefined }

/**
 * Asks the seller of a fit the agent bargains for once for a firm quote, and builds the setup's one
 * booking from the quote when it checks: its signature by the seller's registered signing key under
 * the factory, its terms against the booking with `firmQuoteProblem` through `setupTermsProblem`,
 * a price within the budget, and the setup the booking needs within the ceilings. Otherwise it
 * answers with what came of asking, and the want falls back to a setup that approves no booking.
 */
async function quotedSetup(
  deps: WantSetupDeps,
  asker: FirmQuoteAsker,
  o: {
    want: Want
    candidate: WantCandidate
    now: bigint
    settlement: ServiceSettlement
    ceilings: SetupCeilings
    asked: SetupAsked
  },
): Promise<QuotedSetup> {
  const { want, candidate, now } = o
  const base = candidate.version
  const random = deps.random ?? randomBytes
  const unitPrice = openingPrice(base, want)
  const opening = offerQuote(
    proposedVersion(base, { unitPrice, leadTime: base.rules.leadTime }),
    want.quantity,
  ).total
  const ask = {
    offer: base,
    quantity: want.quantity,
    unitPrice,
    leadTime: base.rules.leadTime,
    builtAt: now,
    commitmentId: random(),
    salt: deps.random ? random() : newSalt(),
  }
  const answer = await asker.ask(ask)
  // The seller answers after a wait, so the quote is checked on the clock as it reads now.
  const answeredAt = deps.clock()
  if (answer.kind === 'unavailable') return { note: { outcome: 'unavailable', opening } }
  if (answer.kind === 'not_answering') return { note: { outcome: 'not_answering', opening } }
  if (answer.kind === 'no_answer') return { note: { outcome: 'no_answer', opening } }
  if (answer.kind === 'refused') {
    return { note: { outcome: 'ask_refused', opening, reason: answer.reason } }
  }
  if (answer.kind === 'declined') {
    return { note: { outcome: 'declined', opening, reason: answer.reason } }
  }
  const refused = (reason: ReasonCode) => ({
    note: { outcome: 'refused' as const, opening, reason },
  })
  // Avow's answer couldn't be used, so nothing in it is trusted.
  if (answer.kind === 'unusable') return refused(answer.reason)
  const built = await bookingFromQuote(answer.quote, {
    offer: base,
    check: {
      factory: asker.factory,
      registeredKey: deps.signingKeyOf ? await deps.signingKeyOf(base.supplier) : null,
    },
    ask,
    payee: await deps.payeeOf(base.supplier),
    settlement: o.settlement,
  })
  if (!built.ok) return refused(built.reason)
  const { booking } = built.booked
  const total = offerQuote(built.booked.offer, built.booked.quantity).total
  // The price the setup approves is never above the budget, nor above the budget's unit price.
  if (total > want.maxTotal || answer.quote.message.unitPrice > budgetUnitPrice(base, want)) {
    return { note: { outcome: 'over_budget', opening, quoted: total } }
  }
  const buyer = wantSetupBuyer(booking, { now: answeredAt, ceilings: o.ceilings })
  // The setup's own check, the quote's and the person's ask among it, and the key's one-time limit
  // within the ceiling.
  const problem =
    setupTermsProblem(
      { buyer, seller: null, booking, asked: o.asked },
      { agentKey: asker.buyerKey, now: answeredAt, ceilings: o.ceilings },
    ) ?? setupDailyLimitProblem(booking.reserve, o.ceilings)
  if (problem) return refused(problem.code)
  return {
    note: { outcome: 'agreed', opening, agreed: total, unitPrice: answer.quote.message.unitPrice },
    booked: built.booked,
    buyer,
    at: answeredAt,
  }
}

/** What an agent with no business hears about Avow's directory, which it can't search yet. */
export const WANT_DIRECTORY_NEEDS_AUTHORITY =
  "Only an agent with authority searches Avow's directory, so a want with no business reads the test sellers alone."

/**
 * `chooseForSetup` against the sandbox: its test sellers and the setup ceilings it publishes. Avow
 * checks the ceilings again when it takes the setup.
 */
export async function proposeForWant(
  want: Want,
  draft: WantSetupDraft,
  o: {
    screenUrl?: string
    fetch?: typeof fetch
    clock?: () => bigint
    /**
     * The folder the setup's key is kept in. Given one, a fit the agent bargains for asks its
     * seller for a firm quote, signed by the key the setup will enroll, which is made and kept
     * here first. Left out, no quote is asked.
     */
    store?: SandboxStore
  } = {},
): Promise<WantSetupChoice> {
  const send = o.fetch ?? ((input, init) => fetch(input, init))
  const screenUrl = o.screenUrl ?? SANDBOX_SCREEN_URL
  const deployment = () => loadSandboxDeployment(screenUrl, send)
  const profileOf = async (supplier: string) => {
    const profile = await sandboxSupplierProfile((await deployment()).apiUrl, supplier, send)
    if (!profile) throw new Error(`Avow has no sandbox supplier ${supplier}`)
    return profile
  }
  const { store } = o
  return chooseForSetup(
    {
      clock: o.clock ?? (() => BigInt(Math.floor(Date.now() / 1000))),
      testSellers: () => sandboxTestSellers({ screenUrl, fetch: send }),
      ceilings: async () => readSetupCeilings(await deployment(), send),
      settlement: async () => {
        const d = await deployment()
        return { arbiter: d.arbiter, day90SupplierShareBps: d.day90SupplierShareBps }
      },
      payeeOf: async (supplier) => (await profileOf(supplier)).payee,
      signingKeyOf: async (supplier) => (await profileOf(supplier)).signingKey,
      choices: async () => readSetupChoices(await deployment(), send),
      ...(store
        ? {
            firmQuote: async () => {
              const d = await deployment()
              const keyHex = await prepareSetupKey(store, d, send)
              return sandboxFirmQuoteAsker({ deployment: d, keyHex, fetch: send })
            },
          }
        : {}),
    },
    want,
    draft,
  )
}

/** The want a folder started a setup for, and the offer it chose then. */
export interface PendingWant {
  want: Want
  /** The offer version chosen when the setup was proposed. Booking reads the offers afresh. */
  offer: Hex
  supplier: string
  /** The chosen item's name, which answers say. A folder kept by an earlier release has none. */
  item?: string
  /**
   * The one booking the setup approves, which the agent orders and funds once the setup is active.
   * A folder kept by an earlier release has none, and books its want afresh. A refresh of the
   * setup's booking replaces it with the booking Avow took.
   */
  booked?: BookedWant
  /**
   * The newest revision of the setup's booking this folder asked its seller to quote afresh for,
   * so a revision is asked for once, across restarts too. Absent until the first refresh ask.
   */
  refreshAsked?: number
}

const DIGITS = /^[0-9]+$/

/** The want this folder started a setup for, or null when it holds none. */
export async function loadPendingWant(store: SandboxStore): Promise<PendingWant | null> {
  const text = await store.read('want')
  if (text === null) return null
  const json = readJson(text, 'want')
  const w = json.want
  if (typeof w !== 'object' || w === null) return null
  const { what, quantity, deliverBy, maxTotal, offsetMinutes, words } = w as Record<string, unknown>
  if (
    typeof what !== 'string' ||
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    typeof deliverBy !== 'string' ||
    !DIGITS.test(deliverBy) ||
    typeof maxTotal !== 'string' ||
    !DIGITS.test(maxTotal) ||
    typeof json.offer !== 'string' ||
    !/^0x[0-9a-f]{64}$/i.test(json.offer) ||
    typeof json.supplier !== 'string'
  ) {
    return null
  }
  const booked = bookedWantOf(json.booked)
  if (json.booked !== undefined && booked === null) return null
  return {
    want: {
      what,
      quantity,
      deliverBy: BigInt(deliverBy),
      maxTotal: BigInt(maxTotal),
      ...(isUtcOffset(offsetMinutes) ? { offsetMinutes } : {}),
      // Kept so the booking once the setup is active is held to the same words as the proposal.
      ...(typeof words === 'string' ? { words } : {}),
    },
    offer: json.offer as Hex,
    supplier: json.supplier,
    ...(typeof json.item === 'string' ? { item: json.item } : {}),
    ...(booked ? { booked } : {}),
    ...(typeof json.refreshAsked === 'number' && Number.isSafeInteger(json.refreshAsked)
      ? { refreshAsked: json.refreshAsked }
      : {}),
  }
}

/**
 * The person's UTC offset, as the want this folder set its business up for gave it, so a setup's
 * times read in the same form wherever they're said. Undefined when no want gave one, and the
 * times are then said in UTC. A kept want that can't be read names no offset.
 */
export async function personOffset(store: SandboxStore): Promise<number | undefined> {
  const pending = await loadPendingWant(store).catch(() => null)
  return pending?.want.offsetMinutes
}

/** A kept booking read back, or null when it isn't one. */
function bookedWantOf(json: unknown): BookedWant | null {
  if (typeof json !== 'object' || json === null) return null
  const { offer, quantity, builtAt, booking } = json as Record<string, unknown>
  const read = setupBookingJson.safeParse(booking)
  const version = serviceOfferVersionJson.safeParse(offer)
  if (
    !read.success ||
    !version.success ||
    typeof quantity !== 'number' ||
    !Number.isSafeInteger(quantity) ||
    typeof builtAt !== 'string' ||
    !DIGITS.test(builtAt)
  ) {
    return null
  }
  return { offer: version.data, quantity, builtAt: BigInt(builtAt), booking: read.data }
}

/** Keeps the want a setup was started for, or forgets it with null. */
export const savePendingWant = (store: SandboxStore, pending: PendingWant | null) =>
  write(store, 'want', pending ? { ...pending } : { want: null })

/** Whether two wants ask for the same thing. The zone a time was written in doesn't change it. */
export const sameWant = (a: Want, b: Want): boolean =>
  a.what === b.what &&
  a.quantity === b.quantity &&
  a.deliverBy === b.deliverBy &&
  a.maxTotal === b.maxTotal

/**
 * How ordering the one booking a folder's setup approved ended: Avow serves no approval for it, so
 * nothing was ordered, or the order went to the supplier and ended as `buy` says. An order also
 * carries what its report states, read before it was sent: the seller as the sandbox lists it, the
 * limits of the mandate it ran under and the agent's key, for the link that stops it.
 */
export type ApprovedBookingOutcome =
  | { kind: 'unapproved' }
  | {
      kind: 'ordered'
      /** The booking ordered: the one the folder kept, or the refresh of it Avow holds. */
      booked: BookedWant
      outcome: ServiceBuyOutcome
      seller: { name: string; testBusiness: boolean }
      authorized: MandateLimits
      agentKey: Address
    }

/**
 * Orders exactly the one booking the folder's setup approved, under the commitment id and salt
 * fixed before the person approved it, and funds it with the approval the setup page signed. It
 * never builds a booking of its own, so with no approval it orders nothing. The mandate check runs
 * again first, Avow's reserve check reads the approval once, and the reserve goes through Avow's
 * relay alone, since the key's one-time limit leaves nothing for a fee. The MCP server's `want` and
 * `avow-sandbox want` both fund a setup's booking here.
 */
export async function bookSetupBooking(
  services: Pick<SandboxServices, 'buy'>,
  booked: BookedWant,
  o: SetupCallOptions &
    Pick<Parameters<SandboxServices['buy']>[0], 'onStep' | 'signal' | 'pollEvery'>,
): Promise<ApprovedBookingOutcome> {
  const { onStep, signal, pollEvery, ...read } = o
  const approval = await readSetupBooking(read)
  if (!approval) return { kind: 'unapproved' }
  const reach = {
    ...(read.screenUrl === undefined ? {} : { screenUrl: read.screenUrl }),
    ...(read.fetch ? { fetch: read.fetch } : {}),
  }
  // When the person approved other terms than the folder kept, Avow may hold a refresh of the
  // booking whose answer never reached this folder, so the folder orders that one once it checks
  // as a refresh of its own.
  const approved = approval.message.termsHash
  const ordered = sameHex(approved, booked.booking.termsHash)
    ? booked
    : await bookingToOrder(booked, read, approved)
  const agent = await sandboxAgent({
    ...reach,
    ...(read.store ? { store: read.store } : {}),
    session: null,
    log: () => {},
  })
  const authorized = await agent.limits()
  const supplier = ordered.offer.supplier
  // A setup books a test seller, named as the sandbox lists it, and one it no longer lists is
  // named by its id as a sandbox business no check has verified.
  const sellers = await sandboxTestSellers(reach)
  const listed = sellers.listed ? sellers.sellers.find((t) => t.businessId === supplier) : undefined
  const seller = listed
    ? { name: listed.name, testBusiness: true }
    : { name: supplier, testBusiness: false }
  const outcome = await services.buy({
    offer: ordered.offer,
    quantity: ordered.quantity,
    builtAt: ordered.builtAt,
    fixed: { commitmentId: ordered.booking.commitmentId, salt: ordered.booking.salt },
    humanApproval: approval,
    ...(onStep ? { onStep } : {}),
    ...(signal ? { signal } : {}),
    ...(pollEvery === undefined ? {} : { pollEvery }),
  })
  return {
    kind: 'ordered',
    booked: ordered,
    outcome,
    seller,
    authorized,
    agentKey: agent.mandate.message.agentKey,
  }
}

/**
 * The booking to order for the folder's setup when the person's approval names other terms than
 * `booked`: Avow's booking when it checks as a refresh of `booked`, by `bookingAvowHolds`, and its
 * terms are the ones the approval names. It throws otherwise, since ordering any other booking
 * would be refused and nothing else is this folder's to order.
 */
async function bookingToOrder(
  booked: BookedWant,
  read: SetupCallOptions,
  approved: Hex,
): Promise<BookedWant> {
  const unapproved = () =>
    new Error(
      "Your person's approval names other terms than the booking this setup holds, so nothing was ordered.",
    )
  const standing = await readSetupStanding(read)
  const held = standing?.request.terms.booking
  if (!standing || held === undefined || sameSetupBooking(held, booked.booking)) throw unapproved()
  const send = read.fetch ?? ((input, init) => fetch(input, init))
  const deployment = () => loadSandboxDeployment(read.screenUrl ?? SANDBOX_SCREEN_URL, send)
  const taken = await bookingAvowHolds(
    {
      factory: async () => {
        const d = await deployment()
        return { chainId: d.chainId, verifyingContract: d.factory }
      },
      signingKeyOf: async (supplier) => {
        const profile = await sandboxSupplierProfile((await deployment()).apiUrl, supplier, send)
        if (!profile) throw new Error(`Avow has no sandbox supplier ${supplier}`)
        return profile.signingKey
      },
      ceilings: async () => readSetupCeilings(await deployment(), send),
    },
    standing.request,
    booked,
  )
  if (!taken) {
    throw new Error(
      "Avow holds another booking for this folder's setup than the one this folder kept, and it doesn't check as a fresh quote of it, so nothing was ordered.",
    )
  }
  if (!sameHex(taken.booking.termsHash, approved)) throw unapproved()
  return taken
}
