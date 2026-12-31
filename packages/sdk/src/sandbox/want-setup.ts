import {
  type DeclineReason,
  enforceableTerms,
  formatUsd,
  lengthOf,
  NO_SETUP_CHOICES,
  newSalt,
  type OfferQuote,
  offerDeliveryAfter,
  offerQuote,
  proposedVersion,
  purchaseIdOf,
  type ReasonCode,
  SERVICE_CATEGORY,
  SERVICE_CHARGE_AFTER,
  SETUP_BOOKING_REFRESH_HEADROOM,
  SETUP_LIFETIME,
  SETUP_SUPPLIERS_MAX,
  type ServiceOfferVersion,
  type ServiceSettlement,
  type SetupAsked,
  type SetupBooking,
  type SetupBudget,
  type SetupBuyer,
  type SetupBuyerReasons,
  type SetupCeilings,
  type SetupChoices,
  type SetupDraftBusiness,
  type SetupProblem,
  type SetupRequest,
  type SupplierProfile,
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
  setupCountryProblem,
  setupDailyLimitProblem,
  setupOfferedBudgetProblem,
  setupOptionsOf,
  setupReasonJson,
  setupTermsProblem,
  shownText,
  termsHash,
} from '@avow-finance/spec'
import { type Address, type Hex, isHash, toHex } from 'viem'
import { sandboxAgent } from './agent.js'
import { setupChosenWords } from './choice-words.js'
import { DEPLOYMENT_FILE_LASTS_MS, loadSandboxDeployment, processFetch } from './deployment.js'
import {
  type FirmQuoteAsker,
  type FirmQuoteWithdrawn,
  sandboxFirmQuoteAsker,
} from './firm-quote-buying.js'
import type { BuyingIntent } from './intents.js'
import type { MandateLimits } from './mandate-limits.js'
import type { OrderClaim } from './order-claim.js'
import { bookingAvowHolds, bookingFromQuote } from './quoted-booking.js'
import { roundedUpLimit, roundedUpWithin } from './rounded-limit.js'
import type { SandboxServices, ServiceBuyOutcome } from './services.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import {
  type BuyingSetupProposal,
  cancelSetup,
  prepareSetupKey,
  readSetupBooking,
  readSetupCeilings,
  readSetupChoices,
  readSetupStanding,
  type SetupCallOptions,
  SetupProposalRefused,
  type SetupStanding,
  savedSetup,
  setupAskingKey,
  setupEndedSentence,
  setupMoved,
} from './setup-request.js'
import { loadAgentItem, readJson, type SandboxStore, whileSending, write } from './store.js'
import { sandboxSupplierProfile } from './supplier-profile.js'
import { type SandboxTestSellers, sandboxTestSellers, testSellerIds } from './test-sellers.js'
import { isUtcOffset, momentWords } from './time-words.js'
import { discoverForWant, WANT_CHECKS_MAX, type Want, type WantCandidate } from './want.js'
import { plainPlural } from './want-numbers.js'
import { bargainPrices, bargainSecret, budgetUnitPrice, budgetVersion } from './want-opening.js'
import {
  leftStandingWords,
  offerOptions,
  pickedWords,
  WANT_BARGAINS_MAX,
  type WantOption,
  type WantPicked,
  type WantWithdrawal,
  wantOption,
  withdrawnWords,
  withdrawOptions,
  withWords,
} from './want-options.js'
import { isWantPick } from './want-pick.js'
import { setupWantReport, type WantTrace } from './want-report.js'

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
 * for a firm quote, signed by the key the setup will enroll: the units, the moment it builds the
 * terms at, the commitment id and salt it fixes, and its opening price, below the listing as a
 * thread's opening is. The seller's agent answers each ask once, and one whose first quote is over
 * the budget is asked once more, at a thread's last price. Its answer is a quote at the price its
 * bargaining rule picks, signed over the exact terms hash, or a decline. When its signature and terms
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

/** What a want with no business drafts of the business and the agent. */
export interface WantSetupDraft {
  /** The name and country the person gave, each left out when they gave none. */
  business: SetupDraftBusiness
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
      /** Every seller the agent asked for a firm quote, best fit first, with what came of it. */
      bargains: { candidate: WantCandidate; note: FirmQuoteNote | null }[]
      /** What came of withdrawing every firm quote the setup doesn't carry, as the agent chose. */
      withdrawn: WantWithdrawal[]
    } & (
      | {
          /** A budget rides only beside a booking, as `budget` on the proposal when one is offered. */
          proposal: BuyingSetupProposal & { booking: SetupBooking }
          /** The booking's order, which the agent sends once the setup is active. */
          booked: BookedWant
          /**
           * Every booking the setup carries, its own first. Several are the person's to pick from
           * on the page, and one is the agent's best or its pick.
           */
          options: WantOption[]
          /** Why the agent picked one booking alone, with what it passed over, or null when the person picks. */
          picked: WantPicked | null
        }
      | {
          proposal: BuyingSetupProposal & {
            booking?: undefined
            budget?: undefined
            alternatives?: undefined
          }
          booked: null
          options: []
          picked: null
        }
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
export type FirmQuoteNote = FirmQuoteCame & {
  /**
   * The agent's second and last ask, where the seller's first quote was over the budget: what it
   * totalled and how it ended. `opening` is always the first ask's, and `quoted` is the newest quote
   * over the budget, the first's unless the second ended `over_budget` too. Absent when it asked once.
   */
  again?: { asked: bigint; outcome: FirmQuoteCame['outcome'] }
}

type FirmQuoteCame =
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
   * Asks a seller for a firm quote, signed by the key the setup enrolls. Left out, a fit the
   * agent bargains for asks nothing and its setup approves no booking.
   */
  firmQuote?: () => Promise<FirmQuoteAsker>
  /**
   * The folder's own secret for where the agent opens, as `bargainSecret` keeps it, so the same want
   * asks every seller at the same share of its budget. Left out, one is made for this ask alone.
   */
  bargainSecret?: () => Promise<Hex>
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
      ? [lines(candidate.supplier.name, ` from ${shownText(candidate.supplier.name)}`)]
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
 * Finds what a want with no business would book and the setup it needs, at `clock()`. It ranks the
 * test sellers' fits as `discoverForWant` does, at most `WANT_CHECKS_MAX` of them. A fit at its
 * listed price is booked at that price, and the agent asks up to `WANT_BARGAINS_MAX` sellers whose
 * fits it bargains for for a firm quote, all at once and one fit for each seller. Every booking
 * that stands within the ceilings is an option, kept best per seller and ranked on what was agreed,
 * and `offerOptions` says whether the person picks from the best `SETUP_OPTIONS_MAX` on the setup
 * page or the agent picks alone. Only a deployment whose setup choices say `options` takes several
 * bookings in one setup, so anywhere else the setup carries the best alone. The setup's booking is
 * the best option or the one picked, and the others ride beside it as `alternatives`. Every firm
 * quote the agent won't offer is withdrawn at once.
 *
 * When no booking stands, the best fit it bargains for that the ceilings allow gets a setup of
 * ongoing authority, as before. It sends no setup. When it fails after a seller gave a quote, it
 * withdraws every quote it still holds, and the error says what came of each.
 */
export async function chooseForSetup(
  deps: WantSetupDeps,
  want: Want,
  draft: WantSetupDraft,
): Promise<WantSetupChoice> {
  const { firmQuote } = deps
  if (!firmQuote) return choose(deps, want, draft)
  const quotes: HeldQuotes = { asker: null, standing: [], withdrawn: [] }
  try {
    return await choose(
      {
        ...deps,
        firmQuote: async () => {
          quotes.asker = await firmQuote()
          return keepingQuotes(quotes.asker, quotes)
        },
      },
      want,
      draft,
    )
  } catch (error) {
    const now = await withdrawOptions(quotes.asker, quotes.standing)
    throw withWords(error, withdrawnWords([...quotes.withdrawn, ...now]))
  }
}

/** The asks sellers quoted while a want chooses: the ones still standing and the ones withdrawn. */
interface HeldQuotes {
  asker: FirmQuoteAsker | null
  standing: StandingAsk[]
  withdrawn: WantWithdrawal[]
}

/** `asker`, keeping in `held` each ask a seller quoted and what came of withdrawing it. */
function keepingQuotes(asker: FirmQuoteAsker, held: HeldQuotes): FirmQuoteAsker {
  return {
    buyerKey: asker.buyerKey,
    factory: asker.factory,
    async ask(ask, how) {
      const answer = await asker.ask(ask, how)
      if (answer.kind === 'quoted' && answer.askId !== undefined) {
        held.standing.push({ askId: answer.askId, supplier: ask.offer.supplier })
      }
      return answer
    },
    ...(asker.withdraw
      ? {
          async withdraw(askId: string) {
            // Checked above, and called on the asker so it keeps its own `this`.
            const outcome = await (asker as Required<FirmQuoteAsker>).withdraw(askId)
            const ask = held.standing.find((s) => s.askId === askId)
            if (ask) {
              held.standing = held.standing.filter((s) => s !== ask)
              held.withdrawn.push({ ...ask, outcome })
            }
            return outcome
          },
        }
      : {}),
  }
}

/** Every value once all have settled, or the first failure, so none is still on its way then. */
async function allSettled<T>(all: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(all)
  return settled.map((s) => {
    if (s.status === 'rejected') throw s.reason
    return s.value
  })
}

/** `chooseForSetup`, which withdraws the quotes this leaves standing when it fails. */
async function choose(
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
  const [best] = found.candidates
  if (best === undefined) return { kind: 'no_fit', testSellers: found.testSellers }
  const ceilings = await deps.ceilings()
  const settlement = await deps.settlement()
  const overCeiling: WantCandidate[] = []
  let firstProblem: SetupProblem | null = null
  const options: WantOption[] = []
  const toBargain: WantCandidate[] = []
  for (const candidate of found.candidates.slice(0, WANT_CHECKS_MAX)) {
    if (candidate.bargain) {
      // A fit the agent bargains for is sized for a booking within the budget until a quote fixes it.
      const buyer = bargainSetupBuyer(want, candidate, ceilings)
      const problem = setupCeilingProblem({ buyer, seller: null }, { now, ceilings })
      const asking = toBargain.some((c) => c.version.supplier === candidate.version.supplier)
      if (problem) {
        firstProblem ??= problem
        overCeiling.push(candidate)
      } else if (!asking && toBargain.length < WANT_BARGAINS_MAX) {
        // One ask for each seller, its best fit, since a setup carries one booking a seller.
        toBargain.push(candidate)
      }
      continue
    }
    const booked = wantBooking(want, candidate, {
      builtAt: now,
      settlement,
      payee: await deps.payeeOf(candidate.version.supplier),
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
      firstProblem ??= problem
      overCeiling.push(candidate)
      continue
    }
    options.push(wantOption({ candidate, booked, buyer, firmQuote: null, askId: null }))
  }
  // Every seller the agent bargains with is asked at once, each under its own commitment and salt,
  // and one whose quote is over the budget is asked again beside the others, waiting on none of them.
  const asker = deps.firmQuote && toBargain.length > 0 ? await deps.firmQuote() : null
  const bargains = await allSettled(
    toBargain.map(async (candidate) => ({
      candidate,
      quoted: asker
        ? await quotedSetup(deps, asker, { want, candidate, now, settlement, ceilings, asked })
        : null,
    })),
  )
  const unoffered: { askId: string | null; supplier: string }[] = []
  /** The first quotes withdrawn to ask again. */
  const before = bargains.flatMap(({ quoted }) => quoted?.withdrawn ?? [])
  for (const { candidate, quoted } of bargains) {
    if (quoted?.booked) {
      options.push(
        wantOption({
          candidate,
          booked: quoted.booked,
          buyer: quoted.buyer,
          firmQuote: quoted.note,
          askId: quoted.askId,
        }),
      )
    } else if (quoted?.askId) {
      // A quote the agent can't use, over the budget or one that didn't check, is withdrawn too.
      unoffered.push({ askId: quoted.askId, supplier: candidate.version.supplier })
    }
  }
  const asks = bargains.map(({ candidate, quoted }) => ({ candidate, note: quoted?.note ?? null }))
  if (options.length === 0) {
    const withdrawn = [...before, ...(await withdrawOptions(asker, unoffered))]
    const [first] = bargains
    if (!first) {
      // Every fit was passed over for a ceiling, so a problem was kept for the best of them.
      return {
        kind: 'over_ceiling',
        best,
        problem: firstProblem ?? {
          code: 'setup.over_ceiling',
          detail: 'No fit stands within the setup ceilings',
        },
      }
    }
    // No booking stands, so the best fit to bargain for gets ongoing authority sized for a booking
    // within the budget, and the agent bargains once the setup is active.
    const { candidate } = first
    const buyer = bargainSetupBuyer(want, candidate, ceilings)
    return {
      kind: 'propose',
      candidate,
      overCeiling,
      firmQuote: first.quoted ? first.quoted.note : null,
      bargains: asks,
      options: [],
      picked: null,
      withdrawn,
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
  const choices = deps.choices ? await deps.choices() : NO_SETUP_CHOICES
  const offer = offerOptions(options, { asked: want.pick, several: choices.options })
  const offered = offer.kind === 'picked' ? [offer.picked.option] : offer.options
  const lead = offered[0] as WantOption
  const others = offered.slice(1)
  // Every option the setup doesn't carry is withdrawn now, and the ones it carries once the person
  // picks.
  const withdrawn = [
    ...before,
    ...(await withdrawOptions(asker, [
      ...unoffered,
      ...options
        .filter((o) => !offered.includes(o))
        .map((o) => ({ askId: o.askId, supplier: o.candidate.version.supplier })),
    ])),
  ]
  const budget = choices.budget
    ? await offeredBudget(deps, want, offered, {
        ceilings,
        testSellers: async () => testSellerIds(await testSellers()),
      })
    : null
  const reasonsOf = (o: WantOption) =>
    wantSetupReasons(want, o.candidate, o.buyer, o.firmQuote ? o.booked : undefined)
  return {
    kind: 'propose',
    candidate: lead.candidate,
    overCeiling,
    firmQuote: lead.firmQuote,
    bargains: asks,
    options: offered,
    picked: offer.kind === 'picked' ? offer.picked : null,
    withdrawn,
    booked: lead.booked,
    proposal: {
      business: draft.business,
      label: draft.label,
      buyer: lead.buyer,
      seller: null,
      reasons: { buyer: reasonsOf(lead), seller: null },
      booking: lead.booked.booking,
      asked,
      ...(budget ? { budget } : {}),
      ...(others.length > 0
        ? {
            alternatives: others.map((o) => ({
              booking: o.booked.booking,
              buyer: o.buyer,
              reasons: reasonsOf(o),
            })),
          }
        : {}),
    },
  }
}

/**
 * The budget a setup offers beside its bookings, or null: built by `wantBudget` beside the first
 * booking now, and offered only when it stands beside every booking the person may pick, since the
 * person may pick any of them with it. The caller offers one only where Avow says it takes one.
 */
async function offeredBudget(
  deps: Pick<WantSetupDeps, 'clock'>,
  want: Want,
  offered: readonly WantOption[],
  c: { ceilings: SetupCeilings; testSellers: () => Promise<string[]> },
): Promise<SetupBudget | null> {
  const lead = offered[0]
  if (lead === undefined) return null
  const at = deps.clock()
  const budget = wantBudget(want, lead.booked.booking, {
    now: at,
    ceilings: c.ceilings,
    testSellers: await c.testSellers(),
  })
  if (budget === null) return null
  const standsBesideAll = offered.every(
    (o) =>
      budget.suppliers.includes(o.booked.booking.supplier) &&
      setupOfferedBudgetProblem(budget, o.booked.booking, { now: at, ceilings: c.ceilings }) ===
        null,
  )
  return standsBesideAll ? budget : null
}

/** A firm quote's booking and the setup it needs, or only what came of asking. */
type QuotedSetup =
  | { note: FirmQuoteNote; booked: BookedWant; buyer: SetupBuyer; askId: string | null }
  | { note: FirmQuoteNote; booked?: undefined; askId: string | null }

/** What asking one seller for a firm quote reads. */
interface QuotedSetupAsk {
  want: Want
  candidate: WantCandidate
  now: bigint
  settlement: ServiceSettlement
  ceilings: SetupCeilings
  asked: SetupAsked
}

/** How long the agent waits on a seller's answer to its second ask, since its person waits too. */
export const FIRM_QUOTE_AGAIN_WAIT_MS = 10_000

/**
 * Asks the seller of a fit the agent bargains for where a thread opens, and once more, at the last
 * price a thread names, when its first quote checks and is over the budget. Both prices come from
 * `bargainPrices`, so neither names the budget. The first quote is withdrawn before the second ask
 * goes, so the seller never holds two of them, and where Avow didn't take that withdrawal there's no
 * second ask. There's never a third. `withdrawn` says what came of the first quote's withdrawal.
 */
async function quotedSetup(
  deps: WantSetupDeps,
  asker: FirmQuoteAsker,
  o: QuotedSetupAsk,
): Promise<QuotedSetup & { withdrawn: WantWithdrawal[] }> {
  const { want } = o
  const base = o.candidate.version
  // Asked where a thread opens, under the budget at any listing, so no seller is shown the budget.
  const secret = await (deps.bargainSecret?.() ?? randomBytes())
  const { opening, last } = bargainPrices(base, want, secret)
  const first = await askedSetup(deps, asker, o, { unitPrice: opening })
  const { note, askId } = first
  // A budget of a few steps can round the last price onto the opening or the budget itself.
  const raises = last > opening && last < budgetUnitPrice(base, want)
  // A first ask the seller never answered is left to lapse, as it holds no quote.
  if (note.outcome === 'no_answer') return { note, askId: null, withdrawn: [] }
  if (note.outcome !== 'over_budget' || askId === null || !raises)
    return { ...first, withdrawn: [] }
  const withdrawn = await withdrawOptions(asker, [{ askId, supplier: base.supplier }])
  if (withdrawn[0]?.outcome.kind !== 'withdrawn') return { note, askId: null, withdrawn }
  const second = await askedSetup(
    deps,
    asker,
    { ...o, now: deps.clock() },
    { unitPrice: last, waitMs: FIRM_QUOTE_AGAIN_WAIT_MS },
  )
  const again = { asked: second.note.opening, outcome: second.note.outcome }
  if (second.booked) {
    return { ...second, note: { ...second.note, opening: note.opening, again }, withdrawn }
  }
  // One the seller hasn't answered would keep its place, and nothing of it was ever quoted.
  if (second.note.outcome === 'no_answer' && second.askId !== null) {
    await withdrawOptions(asker, [{ askId: second.askId, supplier: base.supplier }])
  }
  const quoted = second.note.outcome === 'over_budget' ? second.note.quoted : note.quoted
  return {
    note: { ...note, quoted, again },
    askId: second.note.outcome === 'no_answer' ? null : second.askId,
    withdrawn,
  }
}

/**
 * Asks once at `unitPrice`, and builds the setup's one booking from the quote when it checks: its
 * signature by the seller's registered signing key under the factory, its terms against the booking
 * with `firmQuoteProblem` through `setupTermsProblem`, a price within the budget, and the setup the
 * booking needs within the ceilings. Otherwise it answers with what came of asking, and the want
 * falls back to a setup that approves no booking.
 */
async function askedSetup(
  deps: WantSetupDeps,
  asker: FirmQuoteAsker,
  o: QuotedSetupAsk,
  { unitPrice, waitMs }: { unitPrice: bigint; waitMs?: number },
): Promise<QuotedSetup> {
  const { want, candidate, now } = o
  const base = candidate.version
  const random = deps.random ?? randomBytes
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
  const answer = await asker.ask(ask, waitMs === undefined ? {} : { waitMs })
  // The seller answers after a wait, so the quote is checked on the clock as it reads now.
  const answeredAt = deps.clock()
  const askId =
    answer.kind === 'quoted' || answer.kind === 'no_answer' ? (answer.askId ?? null) : null
  if (answer.kind === 'unavailable') return { note: { outcome: 'unavailable', opening }, askId }
  if (answer.kind === 'not_answering') {
    return { note: { outcome: 'not_answering', opening }, askId }
  }
  if (answer.kind === 'no_answer') return { note: { outcome: 'no_answer', opening }, askId }
  if (answer.kind === 'refused') {
    return { note: { outcome: 'ask_refused', opening, reason: answer.reason }, askId }
  }
  if (answer.kind === 'declined') {
    return { note: { outcome: 'declined', opening, reason: answer.reason }, askId }
  }
  const refused = (reason: ReasonCode) => ({
    note: { outcome: 'refused' as const, opening, reason },
    askId,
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
    return { note: { outcome: 'over_budget', opening, quoted: total }, askId }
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
    askId,
  }
}

/** What an agent with no business hears about Avow's directory, which it can't search yet. */
export const WANT_DIRECTORY_NEEDS_AUTHORITY =
  "Only an agent with authority searches Avow's directory, so a want with no business reads the test sellers alone."

/**
 * `chooseForSetup` against the sandbox: its test sellers and the setup ceilings it publishes. Avow
 * checks the ceilings again when it takes the setup. A draft that names no real country is refused
 * first, before a key is made or a seller is asked.
 */
export async function proposeForWant(
  want: Want,
  draft: WantSetupDraft,
  o: {
    screenUrl?: string
    fetch?: typeof fetch
    clock?: () => bigint
    /** The deployment's setup choices, when the caller read them already. Left out, they're read. */
    choices?: SetupChoices
    /**
     * The folder the setup's key is kept in. Given one, a fit the agent bargains for asks its
     * seller for a firm quote, signed by the key the setup will enroll, which is made and kept
     * here first. Left out, no quote is asked.
     */
    store?: SandboxStore
  } = {},
): Promise<WantSetupChoice> {
  const country = setupCountryProblem(draft.business)
  if (country) throw new SetupProposalRefused(country)
  const send = o.fetch ?? processFetch
  const screenUrl = o.screenUrl ?? SANDBOX_SCREEN_URL
  const deployment = () => loadSandboxDeployment(screenUrl, send)
  const profileOf = async (supplier: string) => {
    const profile = await sandboxSupplierProfile((await deployment()).apiUrl, supplier, send)
    if (!profile) throw new Error(`Avow has no sandbox supplier ${supplier}`)
    return profile
  }
  // The key a seller's quote is checked against is read once the quote is in, and the payee its
  // booking names comes from that same answer. Avow checks both again when it takes the setup.
  const checked = new Map<string, SupplierProfile>()
  const signingKeyOf = async (supplier: string) => {
    const profile = await profileOf(supplier)
    checked.set(supplier, profile)
    return profile.signingKey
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
      payeeOf: async (supplier) => (checked.get(supplier) ?? (await profileOf(supplier))).payee,
      signingKeyOf,
      choices: async () => o.choices ?? readSetupChoices(await deployment(), send),
      ...(store
        ? {
            bargainSecret: () => bargainSecret(store),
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
   * The newest revision of the setup this folder asked for a fresh quote at, for each booking by its
   * commitment id in lower case, so each booking is asked for once a revision, across restarts too,
   * and one seller's silence never stops another booking's refresh. Absent until the first ask.
   */
  refreshAsked?: Record<string, number>
  /**
   * Every booking the setup offers its person to pick from, its own first, each with the id of the
   * firm quote ask it rests on, or none at its listed price. Absent for a setup that offers one
   * booking at its listed price. Once the person picks, the agent orders the picked one and
   * withdraws every other, and cancelling the setup withdraws them all.
   */
  options?: KeptOption[]
  /** What the agent passed over when it picked alone, in the words its receipt names it with. */
  passedOver?: string
  /**
   * What came of withdrawing the options' quotes once the setup could never land, kept in the place
   * of `options`, so each is withdrawn once and an answer can still say so later.
   */
  withdrawnQuotes?: WantWithdrawal[]
  /**
   * Which setup the want was kept for, so what's kept is withdrawn or forgotten for that setup
   * alone. Absent in a folder kept from before setups were named, whose quotes are left to lapse.
   */
  setup?: KeptSetup
  /**
   * Set once its person moved the setup to a business they already have, which approved no booking.
   * The want then books within the mandate that business signs.
   */
  moved?: true
  /**
   * The order the approved booking went out as, kept until that order ended, so a failed read, a
   * closed app or a restart carries the same order on with the approval and never sends a second.
   */
  order?: KeptOrder
  /**
   * The request a person decides this want's booking by while its seller holds the price. The run
   * that orders the booking reads it, after a restart too, and lets the want go.
   */
  heldRequest?: string
  /**
   * Wants kept before this one whose setups the folder never heard Avow's answer to, newest first,
   * each while Avow may still hold its setup. When Avow says one is open, it's the want kept again.
   */
  earlier?: PendingWant[]
}

/** The setup a kept want was proposed in. */
export interface KeptSetup {
  /** Names this one proposal in the folder, 32 random bytes made when it was kept. */
  proposal: Hex
  /** The id Avow holds the setup under, or null until the folder hears it. */
  requestId: string | null
  /** When it was kept, in milliseconds, which says how long it may still be on its way. */
  keptAt: number
  /** The process sending it, as the store names it, so the next one can tell when it ended. */
  sender?: string
}

/** The order a kept booking went out as, and the process seeing it through. */
export interface KeptOrder {
  id: string
  /** When a process last took it up, in milliseconds. */
  at: number
  /** That process, as the store names it. Absent once it stopped, so any may carry the order on. */
  by?: string
}

/** One booking a setup offers, as the folder keeps it. */
export interface KeptOption {
  /** The id of the ask whose quote `booked` rests on, or null at a listed price or with none known. */
  askId: string | null
  booked: BookedWant
  /**
   * Fresh quotes for this booking the folder sent Avow and hasn't read back in its place, each with
   * the terms it fixes, kept before it's sent. Avow may hold one, and its ask is withdrawn with the
   * booking's own otherwise. Absent when none is on its way.
   */
  sent?: SentQuote[]
}

/** A fresh quote sent to Avow, by the terms it fixes and the ask it answered. */
export interface SentQuote {
  termsHash: Hex
  askId: string
}

/** A firm quote ask to withdraw, by the seller it went to. */
interface StandingAsk {
  askId: string
  supplier: string
}

/** Every ask an option holds, the one it rests on and any fresh quote's on its way. */
const optionAsks = (k: KeptOption): StandingAsk[] =>
  [k.askId, ...(k.sent ?? []).map((q) => q.askId)]
    .filter((askId) => askId !== null)
    .map((askId) => ({ askId, supplier: k.booked.booking.supplier }))

/** The ask whose quote fixes the terms hashing to `termsHash`, or null when the option knows none. */
const askFor = (k: KeptOption, termsHash: Hex): string | null =>
  sameHex(k.booked.booking.termsHash, termsHash)
    ? k.askId
    : (k.sent?.find((q) => sameHex(q.termsHash, termsHash))?.askId ?? null)

/** The kept option whose commitment `booking` keeps, the setup's own among them, or null. */
export function keptOptionFor(pending: PendingWant, commitmentId: Hex): KeptOption | null {
  const same = (b: BookedWant) => sameHex(b.booking.commitmentId, commitmentId)
  const option = pending.options?.find((k) => same(k.booked))
  if (option) return option
  // A setup of one booking whose ask the folder doesn't know keeps no options.
  return pending.booked && same(pending.booked) ? { askId: null, booked: pending.booked } : null
}

/** The kept want with `option` in the place of the one whose commitment it keeps. */
function withKeptOption(pending: PendingWant, option: KeptOption): PendingWant {
  const same = (b: BookedWant) =>
    sameHex(b.booking.commitmentId, option.booked.booking.commitmentId)
  const known = option.askId !== null || option.sent !== undefined
  return {
    ...pending,
    ...(pending.booked && same(pending.booked) ? { booked: option.booked } : {}),
    ...(pending.options
      ? { options: pending.options.map((k) => (same(k.booked) ? option : k)) }
      : known
        ? { options: [option] }
        : {}),
  }
}

/** The kept want once a fresh quote for the option `booked` refreshes is about to be sent. */
export function withSentQuote(
  pending: PendingWant,
  booked: BookedWant,
  askId: string,
): PendingWant {
  const option = keptOptionFor(pending, booked.booking.commitmentId)
  if (!option) return pending
  const quote = { termsHash: booked.booking.termsHash, askId }
  return withKeptOption(pending, { ...option, sent: [...(option.sent ?? []), quote] })
}

/**
 * The kept want once Avow holds `booked` in the place of the option whose commitment it keeps, with
 * the id of the ask its quote answered, and every other ask that option held, whose quotes nobody
 * can take any more.
 */
export function withRefreshed(
  pending: PendingWant,
  booked: BookedWant,
): { pending: PendingWant; replaced: StandingAsk[] } {
  const option = keptOptionFor(pending, booked.booking.commitmentId)
  if (!option) return { pending, replaced: [] }
  const askId = askFor(option, booked.booking.termsHash)
  return {
    pending: withKeptOption(pending, { askId, booked }),
    replaced: optionAsks(option).filter((a) => a.askId !== askId),
  }
}

/**
 * The options a want's choice carries, as the folder keeps them: every one when the person picks,
 * and the one it carries when that rests on a firm quote, so cancelling withdraws it. None for one
 * booking at its listed price.
 */
export const keptOptions = (options: readonly WantOption[]): KeptOption[] | undefined =>
  options.length > 1 || options.some((o) => o.askId !== null)
    ? options.map((o) => ({ askId: o.askId, booked: o.booked }))
    : undefined

/** A seller as a pick's words name it: a test seller by its listed name, any other by its id. */
const optionSeller = (o: WantOption) =>
  o.candidate.testBusiness
    ? shownText(o.candidate.supplier.name)
    : `business ${o.candidate.version.supplier}`

/**
 * What the folder keeps of a want's choice beside its booking: every option when the person picks
 * on the page, and the words naming what the agent passed over when it picked alone, which its
 * receipt says once the booking lands.
 */
export function keptChoice(
  choice: Extract<WantSetupChoice, { kind: 'propose' }>,
): Pick<PendingWant, 'options' | 'passedOver'> {
  const options = keptOptions(choice.options)
  const passed = choice.picked ? pickedWords(choice.picked, optionSeller) : null
  return { ...(options ? { options } : {}), ...(passed ? { passedOver: passed } : {}) }
}

const DIGITS = /^[0-9]+$/

/** The want this folder started a setup for, or null when it holds none. */
export async function loadPendingWant(store: SandboxStore): Promise<PendingWant | null> {
  const text = await store.read('want')
  return text === null ? null : pendingWantOf(readJson(text, 'want'))
}

/** A kept want read back, or null when it isn't one. */
export function pendingWantOf(json: Record<string, unknown>): PendingWant | null {
  const w = json.want
  if (typeof w !== 'object' || w === null) return null
  const { what, quantity, deliverBy, maxTotal, offsetMinutes, words, pick, seller } = w as Record<
    string,
    unknown
  >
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
  const options = keptOptionsOf(json.options)
  const withdrawnQuotes = Array.isArray(json.withdrawnQuotes)
    ? json.withdrawnQuotes.filter(isWithdrawal)
    : []
  if (json.options !== undefined && options === null) return null
  const earlier = (Array.isArray(json.earlier) ? json.earlier : []).flatMap((one: unknown) => {
    const read =
      typeof one === 'object' && one !== null ? pendingWantOf(one as Record<string, unknown>) : null
    return read ? [read] : []
  })
  return {
    want: {
      what,
      quantity,
      deliverBy: BigInt(deliverBy),
      maxTotal: BigInt(maxTotal),
      ...(isUtcOffset(offsetMinutes) ? { offsetMinutes } : {}),
      // Kept so the booking once the setup is active is held to the same words as the proposal.
      ...(typeof words === 'string' ? { words } : {}),
      ...(isWantPick(pick) ? { pick } : {}),
      // Kept so a want booked once its setup is active stays with the seller its person named.
      ...(typeof seller === 'string' ? { seller } : {}),
      ...((w as Record<string, unknown>).ignoreKeptPick === true
        ? { ignoreKeptPick: true as const }
        : {}),
    },
    offer: json.offer as Hex,
    supplier: json.supplier,
    ...(typeof json.item === 'string' ? { item: json.item } : {}),
    ...(booked ? { booked } : {}),
    ...refreshAskedOf(json.refreshAsked, booked),
    ...(options ? { options } : {}),
    ...(typeof json.passedOver === 'string' ? { passedOver: json.passedOver } : {}),
    ...(withdrawnQuotes.length > 0 ? { withdrawnQuotes } : {}),
    ...(isKeptSetup(json.setup) ? { setup: json.setup } : {}),
    ...(json.moved === true ? { moved: true as const } : {}),
    ...(isKeptOrder(json.order) ? { order: json.order } : {}),
    ...(typeof json.heldRequest === 'string' ? { heldRequest: json.heldRequest } : {}),
    ...(earlier.length > 0 ? { earlier } : {}),
  }
}

/**
 * The revisions asked for, read back. A folder kept by an earlier release holds one number, which
 * was always the setup's own booking's.
 */
function refreshAskedOf(
  json: unknown,
  booked: BookedWant | null,
): Pick<PendingWant, 'refreshAsked'> {
  if (typeof json === 'number' && Number.isSafeInteger(json) && booked) {
    return { refreshAsked: { [booked.booking.commitmentId.toLowerCase()]: json } }
  }
  if (typeof json !== 'object' || json === null) return {}
  const asked = Object.entries(json).filter(
    (e): e is [string, number] => typeof e[1] === 'number' && Number.isSafeInteger(e[1]),
  )
  return { refreshAsked: Object.fromEntries(asked) }
}

/** Kept options read back, or null when any isn't one. */
function keptOptionsOf(json: unknown): KeptOption[] | null {
  if (!Array.isArray(json)) return null
  const read: KeptOption[] = []
  for (const item of json) {
    if (typeof item !== 'object' || item === null) return null
    const { askId, booked, sent } = item as Record<string, unknown>
    const b = bookedWantOf(booked)
    if (b === null || (askId !== null && typeof askId !== 'string')) return null
    if (sent !== undefined && !(Array.isArray(sent) && sent.every(isSentQuote))) return null
    read.push({ askId, booked: b, ...(sent === undefined ? {} : { sent }) })
  }
  return read
}

/** Whether a kept value names the setup a want was kept for. */
const isKeptSetup = (v: unknown): v is KeptSetup => {
  if (typeof v !== 'object' || v === null) return false
  const { proposal, requestId, keptAt, sender } = v as Record<string, unknown>
  return (
    (sender === undefined || typeof sender === 'string') &&
    typeof proposal === 'string' &&
    isHash(proposal) &&
    (requestId === null || typeof requestId === 'string') &&
    Number.isSafeInteger(keptAt)
  )
}

const WITHDRAWN_KINDS: readonly unknown[] = [
  'withdrawn',
  'unavailable',
  'failed',
] satisfies FirmQuoteWithdrawn['kind'][]

/** Whether a kept value says what came of withdrawing a quote. */
const isWithdrawal = (v: unknown): v is WantWithdrawal => {
  if (typeof v !== 'object' || v === null) return false
  const { supplier, askId, outcome } = v as Record<string, unknown>
  return (
    typeof supplier === 'string' &&
    typeof askId === 'string' &&
    typeof outcome === 'object' &&
    outcome !== null &&
    WITHDRAWN_KINDS.includes((outcome as Record<string, unknown>).kind)
  )
}

/** Whether a kept value is the order a booking went out as. */
const isKeptOrder = (v: unknown): v is KeptOrder => {
  if (typeof v !== 'object' || v === null) return false
  const { id, at, by } = v as Record<string, unknown>
  return (
    typeof id === 'string' && typeof at === 'number' && (by === undefined || typeof by === 'string')
  )
}

/** Whether a kept value is a fresh quote sent to Avow. */
const isSentQuote = (v: unknown): v is SentQuote => {
  if (typeof v !== 'object' || v === null) return false
  const { termsHash, askId } = v as Record<string, unknown>
  return typeof termsHash === 'string' && isHash(termsHash) && typeof askId === 'string'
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

/**
 * How long a proposal with no request id yet counts as on its way, in milliseconds. It covers every
 * read and send between keeping it and hearing Avow's answer, and frees a folder whose process
 * stopped in between.
 */
const ON_ITS_WAY_MS = 300_000

/**
 * Whether a kept want's setup may still be on its way to Avow, from this process or another. One
 * whose process is known to have ended isn't, and the folder waits out the rest.
 */
export const setupOnItsWay = (store: SandboxStore, pending: PendingWant | null): boolean => {
  const setup = pending?.setup
  if (!setup || setup.requestId !== null || Date.now() - setup.keptAt >= ON_ITS_WAY_MS) return false
  return !(setup.sender !== undefined && store.process?.ended(setup.sender))
}

/**
 * Whether the folder never heard Avow's answer to a kept want's setup and no longer waits for it,
 * so nobody was given its link and the want can be proposed afresh.
 */
export const setupUnheard = (store: SandboxStore, pending: PendingWant | null): boolean =>
  pending?.setup?.requestId === null && !setupOnItsWay(store, pending)

/**
 * Whether Avow may still hold a setup the folder never heard of: one lapses `SETUP_LIFETIME` after
 * Avow takes it, which is at most `ON_ITS_WAY_MS` after the want was kept.
 */
export const mayStillBeOpen = (pending: PendingWant | null): boolean =>
  pending?.setup !== undefined &&
  Date.now() - pending.setup.keptAt < Number(SETUP_LIFETIME) * 1000 + ON_ITS_WAY_MS

/**
 * When to try again while a kept want's setup is on its way: in a few seconds, and by the minute
 * the folder stops waiting for it at the latest, in the person's own time where the want gave it.
 */
export function tryAgainWords(pending: PendingWant | null): string {
  const kept = pending?.setup
  if (!kept) return 'Try again in a few seconds.'
  const minute = 60_000
  const until = Math.ceil((kept.keptAt + ON_ITS_WAY_MS) / minute) * (minute / 1000)
  return `Try again in a few seconds. This folder stops waiting for it at ${momentWords(BigInt(until), pending.want.offsetMinutes)}, or as soon as it can tell the app sending it has closed.`
}

/** What a want hears while another want's setup is on its way from the same folder. */
export const onItsWayWords = (pending: PendingWant | null): string =>
  `A setup for a want from this folder is on its way to Avow, so nothing was sent, withdrawn or booked for this one. ${tryAgainWords(pending)}`

/**
 * Keeps a want whose setup is about to be sent, and answers the name its proposal is kept under. It
 * takes the folder's buying lock, which a withdrawal takes too, and refuses to replace a want whose
 * setup is still on its way. A want it replaces whose setup Avow may hold unheard stays beside it.
 */
export const keepProposedWant = (
  store: SandboxStore,
  pending: Omit<PendingWant, 'setup' | 'earlier'>,
): Promise<Hex> =>
  whileSending(store, async () => {
    const before = await loadPendingWant(store)
    if (setupOnItsWay(store, before)) throw new Error(onItsWayWords(before))
    const proposal = randomBytes()
    const sender = store.process?.name()
    const setup: KeptSetup = {
      proposal,
      requestId: null,
      keptAt: Date.now(),
      ...(sender ? { sender } : {}),
    }
    const { earlier: older = [], ...last } = before ?? {}
    const earlier = (setupUnheard(store, before) ? [last as PendingWant, ...older] : older).filter(
      mayStillBeOpen,
    )
    await savePendingWant(store, { ...pending, setup, ...(earlier.length > 0 ? { earlier } : {}) })
    return proposal
  })

/** Names the request Avow holds the want kept as `proposal` under, unless another want replaced it. */
export const nameKeptSetup = (
  store: SandboxStore,
  proposal: Hex,
  requestId: string,
): Promise<void> =>
  whileSending(store, async () => {
    const pending = await loadPendingWant(store)
    if (pending?.setup?.proposal !== proposal) return
    // Avow holds one setup at a time from a key, so none kept before this one is open any more.
    const { earlier: _, ...named } = pending
    await savePendingWant(store, { ...named, setup: { ...pending.setup, requestId } })
  })

/**
 * Keeps again the want whose setup `open` is, in the place of the one kept as `proposal`, which Avow
 * refused since `open` is still open, and answers whether the two ask for the same thing. The want
 * kept again has exactly the bookings `open` carries, so approving it books one of them. False, with
 * nothing changed, when the folder kept no such want.
 */
export const keepOpenWant = (
  store: SandboxStore,
  proposal: Hex,
  open: SetupRequest,
): Promise<boolean> =>
  whileSending(store, async () => {
    const pending = await loadPendingWant(store)
    if (pending?.setup?.proposal !== proposal) return false
    const held = pending.earlier?.find((w) => carriesWant(open, w))
    if (!held?.setup) return false
    await savePendingWant(store, { ...held, setup: { ...held.setup, requestId: open.id } })
    return sameWant(held.want, pending.want)
  })

/**
 * Whether a setup carries exactly the bookings a want was kept with, and asks for what it does. A
 * booking's commitment id is no other proposal's, so one booking tells the setup by itself. A setup
 * that carries none is a want's only when it says what its person asked, which a budget never does.
 */
function carriesWant({ terms }: SetupRequest, kept: PendingWant): boolean {
  if (!sameBookings(kept, terms)) return false
  if (!setupOptionsOf(terms).every((option) => isKeptBooking(kept, option.booking))) return false
  const { asked } = terms
  if (!asked) return setupOptionsOf(terms).length > 0
  const { what, quantity, deliverBy, maxTotal } = asked
  // A setup's ask has no field for the seller, whose booking is what `sameBookings` compared.
  const { seller } = kept.want
  return sameWant(
    { what, quantity, deliverBy, maxTotal, ...(seller === undefined ? {} : { seller }) },
    kept.want,
  )
}

/**
 * Whether `request`, a setup still open, is the one a want was kept for: under the id the folder
 * named it by, or while it has heard none, by what it carries, and carrying that want either way.
 * Only then does its link approve what the want says. A folder has one setup at a time and may open
 * another after a want's, such as a budget, so an open setup alone says nothing of the want.
 */
export function isWantSetup(pending: PendingWant, request: SetupRequest): boolean {
  const id = pending.setup?.requestId ?? null
  if (id !== null && id !== request.id) return false
  // Once its person moved it to a business they have, the folder withdrew the quotes it carried, so
  // the id alone still tells it.
  if (setupMoved(request) && id !== null) return true
  return carriesWant(request, pending)
}

/**
 * Whether the authority the folder's agent holds came from the setup a want was kept for. The
 * folder keeps the id of the setup that connected it, and one it never named is read from Avow. It
 * throws when Avow can't be read, since a guess would lose a booking its person approved.
 */
export async function connectedByWant(
  pending: PendingWant,
  o: { store: SandboxStore; screenUrl?: string; fetch?: typeof fetch },
): Promise<boolean> {
  // A folder kept from before setups were named holds one want and the setup it started for it.
  if (!pending.setup) return true
  const { requestId } = pending.setup
  if (requestId !== null) return (await savedSetup(o.store))?.requestId === requestId
  const standing = await readSetupStanding(o)
  return standing !== null && isWantSetup(pending, standing.request)
}

/**
 * Forgets the want kept as `proposal`, unless another want replaced it. One kept before it whose
 * setup Avow may still hold takes its place, so the next want can still carry that one on.
 */
export const forgetProposedWant = (store: SandboxStore, proposal: Hex): Promise<void> =>
  whileSending(store, async () => {
    const pending = await loadPendingWant(store)
    if (pending?.setup?.proposal !== proposal) return
    const [last, ...older] = pending.earlier ?? []
    await savePendingWant(
      store,
      last ? { ...last, ...(older.length > 0 ? { earlier: older } : {}) } : null,
    )
  })

/**
 * Forgets the folder's kept want once its setup is over, and answers whether it did. `over` is the
 * id of the request read to have ended, or null when no request stands. A want whose own setup is
 * still on its way stays, since what was read is the setup before it, and so does one kept under a
 * request the folder heard of after `over` was read.
 */
export const forgetEndedWant = (store: SandboxStore, over: string | null): Promise<boolean> =>
  whileSending(store, async () => {
    const pending = await loadPendingWant(store)
    if (pending === null) return true
    const id = pending.setup?.requestId
    if (setupOnItsWay(store, pending)) return false
    if (over !== null && typeof id === 'string' && id !== over) {
      // The folder's setup moved on since `over` was read, and the want belongs to the newer one.
      if ((await savedSetup(store))?.requestId === id) return false
    }
    await savePendingWant(store, null)
    return true
  })

/**
 * Whether a want was kept for the setup `request` is: under its id once the folder heard it, and
 * until then by the exact bookings proposed, whose commitment ids no other proposal holds.
 */
function keptFor(pending: PendingWant, request: SetupRequest): boolean {
  if (!pending.setup) return false
  if (pending.setup.requestId !== null) return pending.setup.requestId === request.id
  return pending.options !== undefined && sameBookings(pending, request.terms)
}

/** Whether a kept want carries exactly the bookings a setup does, none for one that approves none. */
function sameBookings(pending: PendingWant, terms: SetupRequest['terms']): boolean {
  const ids = (bookings: readonly { commitmentId: Hex }[]) =>
    bookings
      .map((b) => b.commitmentId.toLowerCase())
      .sort()
      .join()
  const kept = keptBookings(pending).map((b) => b.booking)
  return ids(kept) === ids(setupOptionsOf(terms).map((option) => option.booking))
}

/**
 * Whether the folder keeps a booking to its last term, or sent Avow the fresh quote that fixes it.
 * One Avow holds that's neither isn't the booking this agent proposed, whatever id it carries.
 */
function isKeptBooking(pending: PendingWant, booking: SetupBooking): boolean {
  const kept = keptOptionFor(pending, booking.commitmentId)
  if (!kept) return false
  return (
    sameSetupBooking(kept.booked.booking, booking) ||
    (kept.sent ?? []).some((q) => sameHex(q.termsHash, booking.termsHash))
  )
}

/**
 * The bookings a kept want's setup approves: the ones `request`, that setup as Avow serves it,
 * carries, or the ones the folder kept where Avow couldn't be read.
 */
export const carriedBookings = (
  pending: PendingWant,
  request?: SetupRequest,
): readonly SetupBooking[] =>
  request
    ? setupOptionsOf(request.terms).map((option) => option.booking)
    : keptBookings(pending).map((kept) => kept.booking)

/** Every booking a kept want's setup offers its person, one unless they pick, none when it has none. */
const keptBookings = (pending: PendingWant): readonly BookedWant[] =>
  pending.options?.map((k) => k.booked) ?? (pending.booked ? [pending.booked] : [])

/** The setup that holds what a kept want asked, or nothing once its person moved it elsewhere. */
export const setupOfWant = ({
  setup,
  moved,
}: Pick<PendingWant, 'setup'> & { moved?: boolean }): string | undefined =>
  moved ? undefined : (setup?.requestId ?? undefined)

/** Whether two wants ask for the same thing. The zone a time was written in doesn't change it. */
export const sameWant = (a: Want, b: Want): boolean =>
  a.what === b.what &&
  a.quantity === b.quantity &&
  a.deliverBy === b.deliverBy &&
  a.maxTotal === b.maxTotal &&
  a.seller === b.seller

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
      /** What came of withdrawing each option the person didn't pick, none for one booking. */
      withdrawn: WantWithdrawal[]
    }

/** Nothing can book what a setup approved any more, for the reason said, so asking again is no use. */
export class SetupBookingOver extends Error {
  override readonly name = 'SetupBookingOver'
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
  services: Pick<SandboxServices, 'buy'> & Partial<Pick<SandboxServices, 'reportWant'>>,
  kept: BookedWant,
  o: SetupCallOptions &
    Pick<Parameters<SandboxServices['buy']>[0], 'onStep' | 'signal' | 'pollEvery'> & {
      /** Every booking the setup offered its person, as the folder kept them, when it offered several. */
      options?: readonly KeptOption[]
      /** What the agent passed over when it picked alone, as the folder kept it with the setup. */
      passedOver?: string
      /** Withdraws the firm quote asks of the options the person didn't pick. */
      withdraw?: Pick<FirmQuoteAsker, 'withdraw'>
      /** The kept want, which is reported to Avow under its setup as it's ordered. */
      reports?: PendingWant
      /** Sends at most one order for the kept want. Left out, whoever calls keeps to that itself. */
      claim?: OrderClaim
      /** The order the booking went out as already, to carry on in place of sending one. */
      resume?: string
      /** What the want says of itself, so asking for it again finds this booking. */
      said?: Pick<BuyingIntent, 'words' | 'asked'>
    },
): Promise<ApprovedBookingOutcome> {
  const {
    onStep,
    signal,
    pollEvery,
    options,
    passedOver,
    withdraw,
    claim,
    resume,
    said,
    reports,
    ...read
  } = o
  const approval = await readSetupBooking(read)
  if (!approval) return { kind: 'unapproved' }
  const reach = {
    ...(read.screenUrl === undefined ? {} : { screenUrl: read.screenUrl }),
    ...(read.fetch ? { fetch: read.fetch } : {}),
  }
  // The person picked one of the bookings the setup offered, which the approval names by its
  // commitment, and every other is withdrawn before anything is ordered.
  const picked =
    options?.find((k) => sameHex(k.booked.booking.commitmentId, approval.message.commitmentId)) ??
    null
  // An approval of a commitment no kept option holds is none this folder offered, so nothing is
  // withdrawn or ordered on it.
  if (options !== undefined && picked === null) {
    throw new SetupBookingOver(
      "Your person's approval names a booking this setup never offered, so nothing was withdrawn or ordered.",
    )
  }
  const booked = picked?.booked ?? kept
  // The picked booking keeps the ask its approved terms rest on, and any other it held, such as a
  // quote a refresh replaced, goes too. With no ask known for those terms, none of its own does.
  const standing = picked && askFor(picked, approval.message.termsHash)
  // The agent's limits and the sellers' names are read while the withdrawals go. All of it is in
  // before anything is ordered.
  const starting = sandboxAgent({
    ...reach,
    ...(read.store ? { store: read.store } : {}),
    session: null,
    log: () => {},
  }).then(async (agent) => ({ agent, authorized: await agent.limits() }))
  // Only the seller's name is taken from the list, never an offer or a price.
  const listing = sandboxTestSellers({ ...reach, maxAge: DEPLOYMENT_FILE_LASTS_MS })
  starting.catch(() => {})
  listing.catch(() => {})
  const withdrawn = await withdrawOptions(
    withdraw ?? null,
    (options ?? []).flatMap((k) =>
      k !== picked
        ? optionAsks(k)
        : standing
          ? optionAsks(k).filter((a) => a.askId !== standing)
          : [],
    ),
  )
  // When the person approved other terms than the folder kept, Avow may hold a refresh of the
  // booking whose answer never reached this folder, so the folder orders that one once it checks
  // as a refresh of its own.
  const approved = approval.message.termsHash
  const ordered = sameHex(approved, booked.booking.termsHash)
    ? booked
    : await bookingToOrder(booked, read, approved)
  const { agent, authorized } = await starting
  const supplier = ordered.offer.supplier
  // A setup books a test seller, named as the sandbox lists it, and one it no longer lists is
  // named by its id as a sandbox business no check has verified.
  const sellers = await listing
  const listed = sellers.listed ? sellers.sellers.find((t) => t.businessId === supplier) : undefined
  const seller = listed
    ? { name: listed.name, testBusiness: true }
    : { name: supplier, testBusiness: false }
  const trace = reports ? reportSetupWant(services, reports, ordered) : null
  const outcome = await services.buy({
    ...(resume === undefined
      ? {
          offer: ordered.offer,
          quantity: ordered.quantity,
          builtAt: ordered.builtAt,
          fixed: { commitmentId: ordered.booking.commitmentId, salt: ordered.booking.salt },
          chosen: setupChosenWords(options?.length ?? 1, passedOver),
          ...(claim ? { claim } : {}),
          // The person approved this one booking, so it's one purchase on every machine that
          // carries it out.
          ...said,
          newPurchase: purchaseIdOf(ordered.booking.commitmentId),
        }
      : { resume }),
    humanApproval: approval,
    ...(onStep ? { onStep } : {}),
    ...(signal ? { signal } : {}),
    ...(pollEvery === undefined ? {} : { pollEvery }),
  })
  await trace?.sent()
  return {
    kind: 'ordered',
    booked: ordered,
    outcome,
    seller,
    authorized,
    agentKey: agent.mandate.message.agentKey,
    withdrawn,
  }
}

/** Reports the want a setup was approved for, with the setup and the booking it led to. */
function reportSetupWant(
  services: Partial<Pick<SandboxServices, 'reportWant'>>,
  kept: PendingWant,
  ordered: BookedWant,
): WantTrace | null {
  const setup = setupOfWant(kept)
  if (setup === undefined) return null
  const report = setupWantReport(setup, kept.want, ordered, keptBookings(kept))
  const trace = report && services.reportWant ? services.reportWant(report) : null
  trace?.followed({ requestId: setup })
  trace?.followed({ commitmentId: ordered.booking.commitmentId })
  return trace
}

/**
 * What withdraws the firm quote asks of a folder's setup: the key that asked them, the agent's own
 * key once the setup is active and the setup's key before, signing under the factory. Null when
 * the folder holds neither.
 */
export async function optionWithdrawer(
  store: SandboxStore,
  o: { screenUrl?: string; fetch?: typeof fetch } = {},
): Promise<Pick<FirmQuoteAsker, 'withdraw'> | null> {
  const keyHex = (await loadAgentItem(store))?.agentKey ?? (await setupAskingKey(store))
  if (!keyHex) return null
  const send = o.fetch ?? processFetch
  const deployment = await loadSandboxDeployment(o.screenUrl ?? SANDBOX_SCREEN_URL, send)
  return sandboxFirmQuoteAsker({ deployment, keyHex, fetch: send })
}

/**
 * The error a want answers with when proposing its setup failed with `error`. When Avow can't hold
 * the setup, since it was refused or never sent, every firm quote it carried is withdrawn. When Avow
 * `mayHold` it, none it carries is, since its person could still approve one. The error says what
 * came of each, and of the quotes withdrawn before the setup was sent.
 */
export async function unproposedError(
  error: unknown,
  choice: Extract<WantSetupChoice, { kind: 'propose' }>,
  o: { store: SandboxStore; mayHold: boolean; screenUrl?: string; fetch?: typeof fetch },
): Promise<unknown> {
  const { store, mayHold, ...reach } = o
  const carried = (keptOptions(choice.options) ?? []).flatMap(optionAsks)
  if (mayHold) {
    return withWords(error, [
      ...withdrawnWords(choice.withdrawn),
      ...leftStandingWords(carried.length),
    ])
  }
  return withWords(error, withdrawnWords(await withdrawChoice(choice, { store, ...reach })))
}

/**
 * Withdraws every firm quote of a choice whose setup Avow doesn't hold, and answers with what came
 * of each, those withdrawn before the setup was sent among them. A withdrawer that can't be reached
 * leaves each quote to lapse.
 */
export async function withdrawChoice(
  choice: Extract<WantSetupChoice, { kind: 'propose' }>,
  o: { store: SandboxStore; screenUrl?: string; fetch?: typeof fetch },
): Promise<WantWithdrawal[]> {
  const { store, ...reach } = o
  const carried = (keptOptions(choice.options) ?? []).flatMap(optionAsks)
  const asker = carried.length > 0 ? await optionWithdrawer(store, reach).catch(() => null) : null
  return [...choice.withdrawn, ...(await withdrawOptions(asker, carried))]
}

/** Reaches the folder's setup, and withdraws through the folder's own key unless a test gives one. */
interface QuoteWithdrawalOptions {
  store: SandboxStore
  screenUrl?: string
  fetch?: typeof fetch
  withdraw?: Pick<FirmQuoteAsker, 'withdraw'>
}

/**
 * Withdraws every firm quote the setup `over` carried, once it can never land, because it ended or
 * its person moved it to a business they already have. It withdraws only what the folder kept for
 * that very setup, as `keptFor` reads it, so a newer want whose setup is on its way or just landed
 * keeps its quotes, and quotes kept from before setups were named are left to lapse. The key that
 * asked signs each, which stays the folder's either way. It holds the folder's buying lock, which a
 * proposal is kept under, so it withdraws once across processes, and it keeps what came of it with
 * the want, so a later call answers the same and sends nothing.
 */
export async function withdrawSetupQuotes(
  over: SetupRequest,
  o: QuoteWithdrawalOptions,
): Promise<WantWithdrawal[]> {
  if (!setupMoved(over) && setupEndedSentence(over) === null) return []
  const { store, withdraw, ...reach } = o
  return whileSending(store, async () => {
    const pending = await loadPendingWant(store)
    if (!pending || !keptFor(pending, over)) return []
    const moved = setupMoved(over) ? { moved: true as const } : {}
    if (!pending.options) {
      if (moved.moved && !pending.moved) await savePendingWant(store, { ...pending, ...moved })
      return pending.withdrawnQuotes ?? []
    }
    const withdrawn = await withdrawOptions(
      // A withdrawer that can't be reached leaves each quote to lapse.
      withdraw ?? (await optionWithdrawer(store, reach).catch(() => null)),
      pending.options.flatMap(optionAsks),
    )
    // Read again, since the want may have been forgotten or replaced while the withdrawals went.
    const now = await loadPendingWant(store)
    if (now?.setup && now.setup.proposal === pending.setup?.proposal) {
      const { options: _, ...rest } = now
      const setup = { ...now.setup, requestId: over.id }
      await savePendingWant(store, { ...rest, setup, withdrawnQuotes: withdrawn, ...moved })
    }
    return withdrawn
  })
}

/**
 * Cancels the folder's setup, as `cancelSetup` does, and once Avow says it's cancelled withdraws
 * every firm quote its want kept, the setup's own booking's among them, so no seller keeps a quote
 * for a setup that will never be approved. It says what came of each withdrawal.
 */
export async function cancelWantSetup(
  o: SetupCallOptions & {
    store: SandboxStore
    /** Withdraws each ask, the folder's own key through Avow unless a test gives one. */
    withdraw?: Pick<FirmQuoteAsker, 'withdraw'>
  },
): Promise<{ standing: SetupStanding; withdrawn: WantWithdrawal[] }> {
  const standing = await cancelSetup(o)
  if (standing.request.status.state !== 'cancelled') return { standing, withdrawn: [] }
  return { standing, withdrawn: await withdrawSetupQuotes(standing.request, o) }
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
    new SetupBookingOver(
      "Your person's approval names other terms than the booking this setup holds, so nothing was ordered.",
    )
  const standing = await readSetupStanding(read)
  const held = standing?.request.terms.booking
  if (!standing || held === undefined || sameSetupBooking(held, booked.booking)) throw unapproved()
  const send = read.fetch ?? processFetch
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
    throw new SetupBookingOver(
      "Avow holds another booking for this folder's setup than the one this folder kept, and it doesn't check as a fresh quote of it, so nothing was ordered.",
    )
  }
  if (!sameHex(taken.booking.termsHash, approved)) throw unapproved()
  return taken
}
