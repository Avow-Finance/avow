import {
  bothZones,
  type CardRow,
  CHAT_CONFIRMATION_ENFORCEMENT,
  describeReason,
  formatUsd,
  type GpuBookingRequest,
  lengthOf,
  nextStepNow,
  REFUSED_BY,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  refusalSentence,
  SERVICE,
  type ServiceBookingRequest,
  termsRows,
  whenIn,
  whenRetryPasses,
} from '@avow-finance/spec'
import type { AskedChange } from '../sandbox/requests.js'
import type { CardQuote, PendingBooking } from './pending-bookings.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * What a booking card and its text say: the request as the agent understood it, each quote's
 * rows from the spec's `termsRows`, and the sentences for a card, a refusal and a request nothing
 * carried out. Every row comes from the request or from the terms the agent would sign.
 */

/** A moment as a tool's structured answer gives it: unix seconds, in the person's zone and in UTC. */
export const momentOf = (unix: bigint, zone: string) => ({
  unix: Number(unix),
  ...bothZones(unix, zone),
})

const atMost = (micros: bigint | undefined) =>
  micros === undefined ? 'No limit' : `At most ${formatUsd(micros)}`

/** What the person asked for, as the agent understood it, row by row. */
export function askedRows(r: GpuBookingRequest | ServiceBookingRequest, zone: string): CardRow[] {
  if (r.template === SERVICE) {
    return [
      { label: 'Quantity', value: String(r.quantity) },
      {
        label: 'Delivery by',
        value:
          r.deliverBy === undefined ? 'Any time' : `At the latest ${whenIn(r.deliverBy, zone)}`,
      },
      { label: 'Price per unit', value: atMost(r.maxUnitPrice) },
      { label: 'Total price', value: atMost(r.maxTotal) },
    ]
  }
  return [
    { label: 'GPU models accepted', value: r.gpus.join(', ') },
    { label: 'Count', value: String(r.count) },
    { label: 'Memory', value: 'Not stated in the terms, so it rests on the models accepted' },
    { label: 'Starts', value: whenIn(r.startAt, zone) },
    { label: 'Length', value: `At least ${lengthOf(r.duration)}` },
    { label: 'Region', value: r.region ?? 'Any' },
    { label: 'Price per GPU-hour', value: atMost(r.maxPricePerGpuHour) },
    { label: 'Total price', value: atMost(r.maxTotal) },
  ]
}

/** One option on a card, numbered from 1 as the person picks it. */
export type CardOption = {
  choice: number
  supplier: string
  offer: string
  rows: (Pick<CardRow, keyof CardRow> & { differs: boolean })[]
  /** Whether the mandate check passes it now, and the reason when it doesn't. */
  passes: boolean
  /** Whether the mandate hands it to the administrator, who approves it before it's booked. */
  needsAdministrator: boolean
  refusal: { code: string; sentence: string } | null
}

/**
 * What a card or an answer says of a reserve the mandate hands to a person that reached no person,
 * as with an order of a service, which can't be put to one yet. A GPU booking goes to the
 * administrator instead, and this is what's said when one arrives without their approval.
 */
export const HANDED_TO_PERSON =
  "Your mandate asks your administrator before a reserve this size, and this one wasn't put to them, so nothing was booked. A smaller reserve can pass, a GPU booking can be confirmed again to ask them, or your administrator can change the mandate."

/** What a card says of an option the mandate hands to the administrator. */
export const ASKS_ADMINISTRATOR =
  'Your mandate asks your administrator before a reserve this size. Confirming sends this one booking to them, and it is booked only once they approve it with their passkey. Their approval changes none of your limits.'

/**
 * What the agent says when a booking waits on the administrator: nothing is booked, where they
 * decide it, and how the agent funds it once they approve.
 */
export function awaitingSentence(link: string, requestId: string): string {
  return `Nothing is booked yet. Your mandate asks your administrator before this booking, so your agent asked them about this one booking. Send your person this link to review it on Avow, where the administrator approves or declines it with their passkey: ${link}. Once request_status says request ${requestId} is approved, call confirm_booking with request ${requestId} to book it. The approval changes none of your agent's limits and lasts an hour at most.`
}

/**
 * What an agent hears once it put an order or an agreed thread to its administrator: the order is
 * kept, and the same call carries it on. The reserve may come from the agent or from the person's
 * passkey, so it promises neither.
 */
export const orderAwaitingSentence = (
  link: string,
  requestId: string,
  tool: 'order' | 'negotiate',
  orderId: string,
): string =>
  `Nothing is booked yet. Your mandate asks your administrator before this booking, so your agent asked them about this one booking. Send your person this link to review it on Avow, where the administrator approves or declines it with their passkey: ${link}. Once request_status says request ${requestId} is no longer waiting, call ${tool} with order ${orderId} to carry it on. The approval changes none of your agent's limits, and the seller's terms lapse soon, so your person needs to decide within minutes.`

/** The same as a tool answers it, with the lead that says whether the page opened. */
export const orderAwaitingAnswer = (
  asked: AskedChange,
  told: { lead: string; opened: boolean },
  tool: 'order' | 'negotiate',
  orderId: string,
): ToolAnswer => ({
  text: `${told.lead}\n\n${orderAwaitingSentence(asked.link, asked.request.id, tool, orderId)}`,
  structured: {
    status: 'needs_administrator',
    opened: told.opened,
    order: orderId,
    request: asked.request.id,
    state: asked.request.status.state,
    link: asked.link,
    expiresAt: Number(asked.request.expiresAt),
  },
  isError: false,
})

/**
 * The limit a request for a change would lift, as `request_change` takes it, for the refusals an
 * agent may ask its person about. The key's daily and one-time limits sit on chain and no request
 * lifts them, and a price limit for one commitment changes only when the business signs a new
 * mandate, so those name none.
 */
export function askToLift(code: ReasonCode): Record<string, string> | null {
  switch (code) {
    case 'mandate.over_open_reserves_cap':
      return { tool: 'request_change', kind: 'raise_limit', limit: 'open_reserves' }
    case 'mandate.over_commitment_cap':
      return { tool: 'request_change', kind: 'raise_limit', limit: 'per_commitment' }
    case 'mandate.over_price_period_limit':
      return { tool: 'request_change', kind: 'change', field: 'in_period' }
    default:
      return null
  }
}

/**
 * When a refused booking can pass and what the agent can do now, as a tool's structured answer
 * gives them beside the raw reason code: the sentence, the time in unix seconds and in UTC when a
 * limit names one, the step open to the agent now, and the request that would lift the limit.
 * Every one of them only says, and none approves or widens anything.
 */
export function retryFacts(
  r: { code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts | null },
  resumesAt: bigint | null,
) {
  return {
    retry: whenRetryPasses(r, resumesAt),
    resumesAt:
      resumesAt === null
        ? null
        : { unix: Number(resumesAt), utc: new Date(Number(resumesAt) * 1000).toISOString() },
    nowCan: nextStepNow(r),
    askToLift: askToLift(r.code),
  }
}

/** A refusal as a card or an answer says it. */
export function refusalWords(r: {
  code: ReasonCode
  layer: RefusalLayer
  amounts: RefusalAmounts | null
  resumesAt?: bigint | null
}): string {
  if (r.code === 'approval.human_required') return HANDED_TO_PERSON
  return r.amounts
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts }, r.resumesAt)
    : `${describeReason(r.code)}.`
}

/** Marks the rows whose values differ between options, so the card shows what to choose on. */
export function cardOptions(quotes: readonly CardQuote[], zone: string, now: bigint): CardOption[] {
  const rows = quotes.map((q) => termsRows(q.terms, zone, { supplier: q.supplier, now }))
  return quotes.map((q, i) => {
    const p = q.preflight
    return {
      choice: i + 1,
      supplier: q.supplier,
      offer: q.offer,
      rows: (rows[i] ?? []).map((row, r) => ({
        ...row,
        differs: rows.length > 1 && rows.some((other) => other[r]?.value !== row.value),
      })),
      passes: p.passes,
      needsAdministrator: p.passes && p.needsAdministrator === true,
      refusal: p.passes ? null : { code: p.code, sentence: refusalWords(p) },
    }
  })
}

/** One option in a sentence, for text a model reads. */
export const optionSentence = (o: CardOption): string =>
  `Option ${o.choice}: ${o.rows.map((r) => `${r.label}: ${r.value}`).join('; ')}.${
    o.passes
      ? o.needsAdministrator
        ? ` ${ASKS_ADMINISTRATOR}`
        : ''
      : ` It wouldn't pass now: ${o.refusal?.sentence}`
  }`

/**
 * What the agent's SDK holds a pending booking to. Nothing checks that a person confirmed, since
 * `confirm_booking` is a tool call any caller can make.
 */
export const SDK_HOLDS = [
  'The booked terms carry out the request on the card',
  'A card books at most once, within its time',
] as const

/** What a card carries, as the tool's structured answer gives it. */
export function cardOf(p: PendingBooking) {
  return {
    status: 'needs_confirmation' as const,
    pending: p.id,
    expiresAt: Number(p.expiresAt),
    expires: bothZones(p.expiresAt, p.zone),
    enforcement: CHAT_CONFIRMATION_ENFORCEMENT,
    sdkHolds: SDK_HOLDS,
    confirmationCheckedBy: null,
    asked: askedRows(p.request, p.zone).map((row) => ({ ...row })),
    options: cardOptions(p.quotes, p.zone, p.madeAt),
  }
}

/** What a card says in text, for a client that draws no card, and for the model to say back. */
export function cardSentences(p: PendingBooking): string {
  const card = cardOf(p)
  return [
    `Nothing is booked yet. Show your person this and book only once they confirm. ${CHAT_CONFIRMATION_ENFORCEMENT}`,
    `As understood: ${card.asked.map((r) => `${r.label}: ${r.value}`).join('; ')}.`,
    ...card.options.map(optionSentence),
    card.options.length > 1
      ? `Ask your person which option they want. Never pick one for them. Then call confirm_booking with pending ${p.id} and their choice.`
      : `Once your person confirms, call confirm_booking with pending ${p.id}.`,
    `This stands until ${card.expires.local}, and after that it needs a new card.`,
  ].join(' ')
}

/** What a request nothing carried out found: what missed it, and what the mandate refused. */
export interface NoFit {
  /** Whether the request was for a booking or an order, so the answer says which didn't happen. */
  what: 'booked' | 'ordered'
  seen: number
  fitting: number
  missedBy: ReasonCode | null
  refusedBy: { code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts | null } | null
  unlisted: { supplier: string; why: string | null }[]
}

/**
 * Who refused, in words. The SDK's refusals here come from the mandate check, so they read as the
 * mandate's, and every other layer reads as the spec words it.
 */
export const refuserOf = (layer: RefusalLayer): string =>
  layer === 'sdk' ? 'your mandate' : REFUSED_BY[layer]

/** Why no quote reached the card, in a few sentences. */
export function noFitSentence(found: NoFit): string {
  const unlisted = found.unlisted.map((u) =>
    u.why === null
      ? ` ${u.supplier} listed nothing this agent could read.`
      : ` ${u.supplier} listed nothing for that window, and said "${u.why}".`,
  )
  if (found.fitting > 0 && found.refusedBy) {
    return `${found.fitting} quote${found.fitting === 1 ? '' : 's'} carried out what your person asked for, and ${refuserOf(found.refusedBy.layer)} refuses ${found.fitting === 1 ? 'it' : 'every one'}, so nothing was ${found.what}. ${refusalWords(found.refusedBy)}${unlisted.join('')}`
  }
  const missed = found.missedBy ? ` Most missed by this: ${describeReason(found.missedBy)}.` : ''
  return `No offer carries out what your person asked for, so nothing was ${found.what}. The suppliers gave ${found.seen} quote${found.seen === 1 ? '' : 's'} for that window.${missed}${unlisted.join('')} Tell your person what was missed and ask what to loosen.`
}
