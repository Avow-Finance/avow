import {
  bookingTotal,
  CHAT_CONFIRMATION_ENFORCEMENT,
  describeReason,
  formatUsd,
  GPU_RESERVATION,
  type GpuBookingRequest,
  JOB,
  REFUSED_BY,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  refusalSentence,
  SERVICE,
  type ServiceBookingRequest,
  type Terms,
} from '@avow-finance/spec'
import type { CardQuote, PendingBooking } from './pending-bookings.js'

/**
 * What a booking card and its text say: the request as the agent understood it, each quote's
 * rows, and the sentences for a card, a refusal and a request nothing carried out. Every row comes
 * from the request or from the terms the agent would sign.
 */

/** A moment in the person's zone and in UTC, as the card and the text say it back. */
export function bothZones(unix: bigint, zone: string): { local: string; utc: string } {
  const at = new Date(Number(unix) * 1000)
  const say = (timeZone: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(at)
  return { local: `${say(zone)} (${zone})`, utc: say('UTC') }
}

/** A moment as a tool's structured answer gives it: unix seconds, in the person's zone and in UTC. */
export const momentOf = (unix: bigint, zone: string) => ({
  unix: Number(unix),
  ...bothZones(unix, zone),
})

const length = (seconds: bigint) => {
  const minutes = Number(seconds / 60n)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? `${h} hour${h === 1 ? '' : 's'}` : '', m ? `${m} minute${m === 1 ? '' : 's'}` : '']
    .filter(Boolean)
    .join(' ')
}

export interface CardRow {
  label: string
  value: string
}

const when = (unix: bigint, zone: string) => {
  const t = bothZones(unix, zone)
  return zone === 'UTC' ? t.utc : `${t.local}, ${t.utc}`
}

const atMost = (micros: bigint | undefined) =>
  micros === undefined ? 'No limit' : `At most ${formatUsd(micros)}`

/** What the person asked for, as the agent understood it, row by row. */
export function askedRows(r: GpuBookingRequest | ServiceBookingRequest, zone: string): CardRow[] {
  if (r.template === SERVICE) {
    return [
      { label: 'Quantity', value: String(r.quantity) },
      {
        label: 'Delivery by',
        value: r.deliverBy === undefined ? 'Any time' : `At the latest ${when(r.deliverBy, zone)}`,
      },
      { label: 'Price per unit', value: atMost(r.maxUnitPrice) },
      { label: 'Total price', value: atMost(r.maxTotal) },
    ]
  }
  return [
    { label: 'GPU models accepted', value: r.gpus.join(', ') },
    { label: 'Count', value: String(r.count) },
    { label: 'Memory', value: 'Not stated in the terms, so it rests on the models accepted' },
    { label: 'Starts', value: when(r.startAt, zone) },
    { label: 'Length', value: `At least ${length(r.duration)}` },
    { label: 'Region', value: r.region ?? 'Any' },
    { label: 'Price per GPU-hour', value: atMost(r.maxPricePerGpuHour) },
    { label: 'Total price', value: atMost(r.maxTotal) },
  ]
}

/**
 * The rows a card shows for one quote's terms, under any template, in the person's zone, as they
 * stood at `now`. Every row comes from the terms the agent would sign, so the card shows what would
 * be booked.
 */
export function termsRows(
  t: Terms,
  zone: string,
  extra: { supplier: string; now: bigint },
): CardRow[] {
  const charge = (kind: string) => t.remedies.charges.find((c) => c.kind === kind)
  const late = charge('lateCancellation')
  const noShow = charge('noShow')
  const freeUntil = t.remedies.freeCancelBy
  const cancellation = [
    freeUntil <= extra.now ? 'No free cancellation' : `Free until ${when(freeUntil, zone)}`,
    late ? `then ${formatUsd(late.amount)} to cancel` : '',
    noShow ? `${formatUsd(noShow.amount)} if not used` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const common = [
    { label: 'Total price', value: formatUsd(bookingTotal(t)) },
    { label: 'Reserve', value: `${formatUsd(t.backing.amount)}, held in your business's lock` },
    { label: 'Supplier', value: extra.supplier },
    { label: 'Cancellation', value: cancellation },
  ]
  switch (t.template) {
    case GPU_RESERVATION: {
      const { resource, windowStart, windowDuration } = t.subject
      return [
        { label: 'GPU', value: resource.gpu },
        { label: 'Count', value: String(resource.count) },
        { label: 'Memory', value: 'Not stated in the terms' },
        { label: 'Starts', value: when(windowStart, zone) },
        { label: 'Length', value: length(windowDuration) },
        { label: 'Region', value: resource.region },
        { label: 'Price per GPU-hour', value: formatUsd(t.consideration.amount) },
        ...common,
      ]
    }
    case SERVICE:
      return [
        { label: 'Item', value: `"${t.subject.item.name}"` },
        { label: 'Quantity', value: String(t.subject.quantity) },
        { label: 'Delivery by', value: when(t.subject.delivery.by, zone) },
        { label: 'Price per unit', value: formatUsd(t.consideration.amount) },
        ...common,
      ]
    case JOB:
      return [
        { label: 'Work', value: `"${t.subject.work.kind}"` },
        { label: 'Starts', value: when(t.subject.startsAt, zone) },
        { label: 'Delivery by', value: when(t.subject.deliverBy, zone) },
        ...common,
      ]
  }
}

/** One option on a card, numbered from 1 as the person picks it. */
export interface CardOption {
  choice: number
  supplier: string
  offer: string
  rows: (CardRow & { differs: boolean })[]
  /** Whether the mandate check passes it now, and the reason when it doesn't. */
  passes: boolean
  refusal: { code: string; sentence: string } | null
}

/**
 * What a card or an answer says of a reserve the mandate hands to a person. Nothing lets a person
 * approve one booking yet, so the agent can't book it, and the card says that plainly.
 */
export const HANDED_TO_PERSON =
  "Your mandate hands a reserve this size to a person, and nothing lets a person approve one booking yet, so your agent can't book it. A booking with a smaller reserve can pass, or your administrator can change the mandate."

/** A refusal as a card or an answer says it. */
export function refusalWords(r: {
  code: ReasonCode
  layer: RefusalLayer
  amounts: RefusalAmounts | null
}): string {
  if (r.code === 'approval.human_required') return HANDED_TO_PERSON
  return r.amounts
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts })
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
      refusal: p.passes ? null : { code: p.code, sentence: refusalWords(p) },
    }
  })
}

/** One option in a sentence, for text a model reads. */
export const optionSentence = (o: CardOption): string =>
  `Option ${o.choice}: ${o.rows.map((r) => `${r.label}: ${r.value}`).join('; ')}.${
    o.passes ? '' : ` It wouldn't pass now: ${o.refusal?.sentence}`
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
    asked: askedRows(p.request, p.zone),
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
