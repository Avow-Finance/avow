import {
  APPROVAL_DECLINE_COOLDOWN,
  type ApprovalRequest,
  type BookingTerms,
  formatUsd,
  GPU_RESERVATION,
  gpuGoods,
  purchaseTextKey,
  quotedText,
  type SameItemAsk,
  SERVICE,
  termsPrice,
} from '@avow-finance/spec'
import { AvowApiError } from '../http.js'
import type { WithdrawalUnconfirmed } from '../sandbox/dropped.js'
import { type HeldMoney, isOver } from '../sandbox/held-money.js'
import type { AskedChange } from '../sandbox/requests.js'
import { nearMomentWords, type OffsetAt, offsetsOf } from '../sandbox/time-words.js'
import {
  type BusinessNamer,
  maybeTestBusiness,
  namerFrom,
  type TestBusinesses,
} from './business-words.js'
import { endedWords } from './held-words.js'
import { commandZone } from './local-time.js'

/**
 * What an answer says of a booking its person decides, while it waits and once it ended. What was
 * asked about is read from Avow's own copy of the request, and the item is its seller's words, so it
 * stands in quotes.
 */

/** How an answer reaches its person: what each business is called, and the time where they are. */
export interface Telling {
  name: BusinessNamer
  now: bigint
  /** The minutes from UTC where the person is, or left out where nobody knows, and then it's UTC. */
  offsetAt?: OffsetAt
  /** Whether the person's own passkey pays for each booking, since the agent's key only signs. */
  passkeyPays?: boolean
}

/**
 * How a command tells it where it reads no list of test businesses: by business id, saying that it
 * may be one, and in this computer's own time.
 */
export function inTerminal(): Telling {
  const zone = commandZone({ platform: process.platform, env: process.env })
  return {
    name: maybeTestBusiness,
    now: BigInt(Math.floor(Date.now() / 1000)),
    ...(zone === null ? {} : { offsetAt: offsetsOf(zone) }),
  }
}

/** The same with each test business by its name and label, from a read of their list. */
export async function readInTerminal(read: () => Promise<TestBusinesses>): Promise<Telling> {
  const { aloud, unread } = await namerFrom(read)
  return unread ? inTerminal() : { ...inTerminal(), name: aloud }
}

/** A moment near now as the person reads it, such as "2:21 pm today (UTC+9)". */
export const nearWords = (unix: bigint, { now, offsetAt }: Telling): string =>
  nearMomentWords(unix, now, offsetAt?.(unix))

/** What a booking put to a person is for. */
export interface AskedBooking {
  /** What's bought in its seller's words, and how many, or null for terms that name neither. */
  goods: { item: string; quantity: number } | null
  /** What it costs, in micros. */
  price: bigint
  supplier: string
}

/** What a request asked a person to book, from the terms Avow holds, or null for any other kind. */
export function askedBooking(request: ApprovalRequest): AskedBooking | null {
  return request.kind === 'booking' ? bookingOf(request.terms) : null
}

function bookingOf({ supplier, terms }: BookingTerms): AskedBooking {
  const price = termsPrice(terms)
  if (!('template' in terms)) return { goods: null, price, supplier }
  if (terms.template === SERVICE) {
    const { item, quantity } = terms.subject
    return { goods: { item: item.name, quantity }, price, supplier }
  }
  if (terms.template === GPU_RESERVATION) {
    const { item, quantity } = gpuGoods(supplier, terms)
    return { goods: { item, quantity }, price, supplier }
  }
  return { goods: null, price, supplier }
}

/** A booking in words, such as `24 units of "H100 hour" at $52.80 from "Tinderbrook" (test business)`. */
export function askedBookingWords(b: AskedBooking, name: BusinessNamer): string {
  const what = b.goods
    ? `${b.goods.quantity} unit${b.goods.quantity === 1 ? '' : 's'} of ${quotedText(b.goods.item)}`
    : 'a booking'
  return `${what} at ${formatUsd(b.price)} from ${name(b.supplier)}`
}

/**
 * Why a booking put to a person ended without their approval, naming the booking Avow was asked
 * about, with what its commitment holds, since a passkey can fund one the request calls declined.
 */
export function unapprovedSentence(
  { request }: AskedChange,
  money: HeldMoney,
  told: Telling = inTerminal(),
): string {
  const asked = askedBooking(request)
  const it = asked ? askedBookingWords(asked, told.name) : 'this booking'
  const why: Partial<Record<ApprovalRequest['status']['state'], string>> = {
    declined: `Your person turned down ${it}`,
    expired: `Nobody approved ${it} in time`,
    stale: `Your agent's mandate changed after it asked about ${it}`,
    failed: `The reserve for ${it} never reached the lock`,
  }
  const ended = endedWords(
    why[request.status.state] ?? `The approval doesn't cover ${it} any more`,
    money,
    ', so ',
  )
  return isOver(money) ? `${ended} Ask your person before you try again.` : ended
}

/**
 * What an answer about an earlier purchase adds when the person turned down the same item from the
 * same seller in the last day, in any quantity, or null when none of `requests` says so. An item is
 * the same by its seller's name for it, whatever its spacing and case.
 */
export function turnedDownSentence(
  requests: readonly ApprovalRequest[],
  bought: { supplier: string; item: string },
  told: Telling,
): string | null {
  const item = purchaseTextKey(bought.item)
  const found = requests.flatMap((r) => {
    const asked = askedBooking(r)
    const no = r.status.state === 'declined' ? r.status.at : null
    return asked?.goods &&
      no !== null &&
      no + APPROVAL_DECLINE_COOLDOWN > told.now &&
      asked.supplier === bought.supplier &&
      purchaseTextKey(asked.goods.item) === item
      ? [{ asked, no }]
      : []
  })
  const last = found.reduce<(typeof found)[number] | null>(
    (a, b) => (a === null || b.no > a.no ? b : a),
    null,
  )
  return (
    last &&
    `Your person turned down ${askedBookingWords(last.asked, told.name)} ${nearWords(last.no, told)}, so tell them that when you ask.`
  )
}

/** Why a person decides a booking: what it costs or holds, or the same item a moment ago. */
function whyAsked(because: SameItemAsk | undefined, told: Telling): string {
  if (because === undefined) return "your agent's mandate asks them before a booking like it"
  if (because.because === 'turned_down') {
    return because.at === null
      ? 'the same thing was turned down for your business in the last day'
      : `they turned the same thing down at ${nearWords(because.at, told)}`
  }
  const above = `the ${formatUsd(because.above)} it asks them above`
  return because.total === null
    ? `your business booked the same thing in the last hour, and together they pass ${above}`
    : `this makes ${formatUsd(because.total)} of the same thing in the last hour, over ${above}`
}

/**
 * What a booking says while a person decides it, for an order or a thread alike. An approval books
 * this one booking and changes no limit. The agent funds it by itself once it comes, unless the
 * person's passkey pays, which reserves the money in the same touch.
 */
export const awaitingPersonSentence = (
  { request, because }: AskedChange,
  told: Telling = inTerminal(),
): string =>
  `Nothing is booked yet. Your person decides this one booking, since ${whyAsked(because, told)}. They have until ${nearWords(request.expiresAt, told)}. ${told.passkeyPays ? "Approving reserves the money with their own passkey, and it's booked once the seller accepts. None of this app's limits change." : 'Your agent books it by itself once they approve, and none of its limits change.'}`

/** What a terminal prints once a booking is put to a person, while the command waits on them. */
export const askedLine = (asked: AskedChange, told: Telling = inTerminal()): string =>
  `${awaitingPersonSentence(asked, told)} They approve or decline it with their passkey here, and the link grants nothing by itself: ${asked.link}`

/** When the agent can ask its person again, for an ask Avow refused as too soon. */
export const askAgainWords = (
  { askAgainAt }: { askAgainAt?: bigint },
  told: Telling = inTerminal(),
): string =>
  askAgainAt === undefined
    ? ''
    : ` This agent can ask your person about a booking like it again after ${nearWords(askAgainAt, told)}.`

/** A booking's request as an answer's JSON carries it, while it waits and after. */
export function personFacts({ request, link }: AskedChange) {
  const asked = askedBooking(request)
  return {
    request: request.id,
    state: request.status.state,
    link,
    expiresAt: Number(request.expiresAt),
    booking: asked && {
      item: asked.goods?.item ?? null,
      quantity: asked.goods?.quantity ?? null,
      price: Number(asked.price) / 1_000_000,
      supplier: asked.supplier,
    },
  }
}

/** When Avow says a withdrawal it didn't confirm can be asked for again, or null where it doesn't. */
export const withdrawableAt = ({ cause }: WithdrawalUnconfirmed): bigint | null =>
  cause instanceof AvowApiError && cause.reason === 'order.out_of_step' ? cause.retryAt : null

/** What a person hears of a withdrawal Avow didn't confirm, with when to ask again where it says. */
export function unconfirmedSentence(error: WithdrawalUnconfirmed, told: Telling): string {
  const at = withdrawableAt(error)
  const until = at && ` It can't be withdrawn until ${nearWords(at, told)}.`
  // Avow's own words name a field of its answer, which the time here takes the place of.
  return `${error.message.replaceAll(' until `retryAt`', ' yet')}${until ?? ''}`
}
