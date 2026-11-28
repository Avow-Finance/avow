import { randomBytes } from 'node:crypto'
import {
  bookingTotal,
  CHAT_CONFIRMATION_ENFORCEMENT,
  describeReason,
  formatUsd,
  GPU_RESERVATION,
  type GpuBookingRequest,
  type GpuReservationTerms,
  JOB,
  PENDING_BOOKING_TTL,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  refusalSentence,
  SERVICE,
  type ServiceBookingRequest,
  type ServiceOfferVersion,
  type ServiceTerms,
  type Terms,
} from '@avow-finance/spec'
import type { CheckedGpuQuote } from '../sandbox/agent.js'
import { micros } from '../sandbox/terms.js'

/**
 * A booking made from what a person typed, held for the person's Confirm. The agent turns words
 * such as "4 H100s under $3 an hour, tomorrow at 6pm JST" into constraints, `book` finds the
 * quotes that carry them out and holds them here under a short-lived id, and `confirm_booking`
 * books exactly the quote the person chose. Nothing here signs anything. A tap in a chat reaches
 * this server as a tool call any caller could make, so the agent's SDK is the only layer that
 * waits for it, and every card says so.
 */

/** The inputs that make a booking one the person has to confirm, beside the plain path's. */
export const CONSTRAINT_INPUTS = [
  'startAt',
  'gpus',
  'region',
  'maxPricePerGpuHour',
  'maxTotal',
] as const

/** Whether a call names any constraint, which takes it down the confirmation path. */
export const namesConstraints = (args: Record<string, unknown>): boolean =>
  CONSTRAINT_INPUTS.some((k) => args[k] !== undefined)

/** An exact time with its offset, such as 2026-11-30T18:00:00+09:00 or ...Z. */
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

/** A GPU request read from a tool call, and the person's time zone for saying it back. */
export interface ReadRequest {
  request: GpuBookingRequest
  /** An IANA zone such as Asia/Tokyo, or UTC when the call named none. */
  zone: string
}

/**
 * Reads a tool call's constraints into a GPU booking request, refusing anything it can't hold
 * terms to. `startAt` has to be an exact time with its offset, since "tomorrow at 6pm" means
 * nothing without the person's zone, and the agent works that out before it calls.
 */
export function readGpuRequest(args: Record<string, unknown>, now: bigint): ReadRequest {
  if (args.reserve !== undefined) {
    throw new RangeError(
      'Give a reserve for a plain booking, or constraints such as startAt and maxTotal for one your person confirms, not both. A booking with constraints takes the reserve its offer sets.',
    )
  }
  const startAt = exactTime(args.startAt, 'startAt', now)
  const zone = readZone(args)
  // A person who gave no length or count is asked, since a default would choose for them.
  if (args.hours === undefined || args.count === undefined) {
    throw new RangeError(
      'A booking your person confirms needs count and hours. Ask your person how many GPUs and for how long, and never choose either for them',
    )
  }
  const hours = args.hours
  const seconds = typeof hours === 'number' ? Math.round(hours * 3600) : Number.NaN
  if (!Number.isFinite(seconds) || seconds < 60 || seconds > 7 * 24 * 3600) {
    throw new RangeError('hours has to be from a minute to a week, such as 3')
  }
  const count = args.count
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 1024) {
    throw new RangeError('count has to be a whole number of GPUs from 1 to 1024')
  }
  const gpus = gpuList(args)
  const region = args.region
  if (region !== undefined && (typeof region !== 'string' || region.trim() === '')) {
    throw new RangeError('region has to name a region, such as us-east')
  }
  const request: GpuBookingRequest = {
    template: GPU_RESERVATION,
    startAt,
    duration: BigInt(seconds),
    count,
    gpus,
    ...(region === undefined ? {} : { region: region as string }),
  }
  const perHour = dollarsOf(args, 'maxPricePerGpuHour')
  const total = dollarsOf(args, 'maxTotal')
  if (perHour !== undefined) request.maxPricePerGpuHour = perHour
  if (total !== undefined) request.maxTotal = total
  return { request, zone }
}

function gpuList(args: Record<string, unknown>): GpuBookingRequest['gpus'] {
  if (args.gpus === undefined && args.gpu === undefined) {
    throw new RangeError(
      'A booking your person confirms needs the GPU models they accept. Ask them which, and never choose one for them',
    )
  }
  const given = args.gpus ?? [args.gpu]
  if (
    !Array.isArray(given) ||
    given.length === 0 ||
    given.length > 16 ||
    !given.every((g) => typeof g === 'string' && /^[A-Za-z0-9-]{1,32}$/.test(g))
  ) {
    throw new RangeError('gpus has to list one to 16 GPU models, such as ["H100", "H200"]')
  }
  return given as unknown as GpuBookingRequest['gpus']
}

/** A limit in dollars from a tool call, in micros, or undefined when the call gave none. */
function dollarsOf(args: Record<string, unknown>, key: string): bigint | undefined {
  const v = args[key]
  if (v === undefined) return undefined
  if (typeof v !== 'number') throw new RangeError(`${key} has to be dollars, such as 3`)
  return micros(v, key)
}

/** An exact future time from a tool call, with its offset, in unix seconds. */
function exactTime(v: unknown, key: string, now: bigint): bigint {
  if (typeof v !== 'string' || !EXACT_TIME.test(v)) {
    throw new RangeError(
      `${key} has to be an exact time with its offset, such as 2026-11-30T18:00:00+09:00 for 6pm in Tokyo`,
    )
  }
  const ms = Date.parse(v)
  // A date the calendar doesn't hold, such as 2026-02-30 or T24:00, has to read back as written.
  if (!Number.isFinite(ms) || !sameWallClock(v, ms)) {
    throw new RangeError(`${key} ${v} isn't a time the calendar holds`)
  }
  const at = BigInt(Math.floor(ms / 1000))
  if (at <= now) throw new RangeError(`${key} ${v} has already passed`)
  return at
}

/** Whether a moment, shifted by the input's own offset, writes back as the input's date and time. */
function sameWallClock(v: string, ms: number): boolean {
  const m =
    /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(v)
  if (!m) return false
  const offset = m[4] === 'Z' ? 0 : (m[5] === '-' ? -1 : 1) * (Number(m[6]) * 60 + Number(m[7]))
  if (Math.abs(offset) > 18 * 60) return false
  const local = new Date(ms + offset * 60_000).toISOString()
  return (
    local.slice(0, 10) === m[1] &&
    local.slice(11, 16) === m[2] &&
    local.slice(17, 19) === (m[3] ?? '00')
  )
}

/** The person's IANA zone from a tool call, UTC when it named none. */
function readZone(args: Record<string, unknown>): string {
  const zone = args.timeZone === undefined ? 'UTC' : args.timeZone
  if (typeof zone !== 'string' || !isZone(zone)) {
    throw new RangeError('timeZone has to be an IANA time zone, such as Asia/Tokyo')
  }
  return zone
}

function isZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return true
  } catch {
    return false
  }
}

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
    {
      label: 'Price per GPU-hour',
      value:
        r.maxPricePerGpuHour === undefined
          ? 'No limit'
          : `At most ${formatUsd(r.maxPricePerGpuHour)}`,
    },
    {
      label: 'Total price',
      value: r.maxTotal === undefined ? 'No limit' : `At most ${formatUsd(r.maxTotal)}`,
    },
  ]
}

/**
 * The rows a card shows for one quote's terms, under any template, in the person's zone. Every row
 * comes from the terms the agent would sign, so the card shows what would be booked.
 */
export function termsRows(
  t: Terms,
  zone: string,
  extra: { supplier: string; now: bigint },
): CardRow[] {
  const charges = t.remedies.charges
  const charge = (kind: string) => charges.find((c) => c.kind === kind)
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
      const g = t as GpuReservationTerms
      const { resource, windowStart, windowDuration } = g.subject
      return [
        { label: 'GPU', value: resource.gpu },
        { label: 'Count', value: String(resource.count) },
        { label: 'Memory', value: 'Not stated in the terms' },
        { label: 'Starts', value: when(windowStart, zone) },
        { label: 'Length', value: length(windowDuration) },
        { label: 'Region', value: resource.region },
        { label: 'Price per GPU-hour', value: formatUsd(g.consideration.amount) },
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
 * One quote as a card shows it, under any template: the terms the agent would sign, who would
 * accept them, and what the mandate check makes of them now. A check that couldn't price the
 * terms has no amounts.
 */
export interface CardQuote {
  supplier: string
  offer: string
  terms: Terms
  preflight:
    | { passes: true }
    | { passes: false; code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts | null }
}

/**
 * What a card or an answer says of a reserve the mandate hands to a person. Nothing lets a person
 * approve one booking yet, so the agent can't book it, and the card says that plainly.
 */
export const HANDED_TO_PERSON =
  "Your mandate hands a reserve this size to a person, and nothing lets a person approve one booking yet, so your agent can't book it. A booking with a smaller reserve can pass, or your administrator can change the mandate."

/** A refusal as a card shows it, in a sentence. */
export const refusalOf = (p: Extract<CardQuote['preflight'], { passes: false }>) => ({
  code: p.code,
  sentence:
    p.code === 'approval.human_required'
      ? HANDED_TO_PERSON
      : p.amounts
        ? refusalSentence({ code: p.code, layer: p.layer, amounts: p.amounts })
        : `${describeReason(p.code)}.`,
})

/** Marks the rows whose values differ between options, so the card shows what to choose on. */
export function cardOptions(quotes: readonly CardQuote[], zone: string, now: bigint): CardOption[] {
  const rows = quotes.map((q) => termsRows(q.terms, zone, { supplier: q.supplier, now }))
  return quotes.map((q, i) => {
    const p = q.preflight
    return {
      choice: i + 1,
      supplier: q.supplier,
      offer: q.offer,
      rows: (rows[i] as CardRow[]).map((row, r) => ({
        ...row,
        differs: rows.length > 1 && rows.some((other) => other[r]?.value !== row.value),
      })),
      passes: p.passes,
      refusal: p.passes ? null : refusalOf(p),
    }
  })
}

/**
 * A booking waiting for the person's Confirm. A GPU booking holds up to three quotes. A service
 * order holds the one its offer builds, with the moment it was built, so a Confirm orders exactly
 * those terms.
 */
export type PendingBooking = (PendingGpu | PendingService) & {
  id: string
  zone: string
  /** When the card was made, in unix seconds, which says whether free cancellation has ended. */
  madeAt: bigint
  /** When the Confirm stops standing, in unix seconds. */
  expiresAt: bigint
}

export interface PendingGpu {
  kind: 'gpu'
  request: GpuBookingRequest
  quotes: CheckedGpuQuote[]
}

export interface PendingService {
  kind: 'service'
  request: ServiceBookingRequest
  offer: ServiceOfferVersion
  builtAt: bigint
  quotes: [CardQuote & { terms: ServiceTerms }]
}

/** The quotes a pending booking puts on its card. */
const quotesOf = (p: PendingGpu | PendingService): readonly CardQuote[] => p.quotes

/**
 * The bookings waiting for a Confirm, each for at most `PENDING_BOOKING_TTL` and never past the
 * first quote's listing. A Confirm takes one out, so each books at most once.
 */
export function pendingBookings(clock: () => bigint) {
  const held = new Map<string, PendingBooking>()
  const sweep = () => {
    const now = clock()
    for (const [id, p] of held) if (p.expiresAt <= now) held.delete(id)
  }
  return {
    hold(p: (PendingGpu | PendingService) & { zone: string }): PendingBooking {
      sweep()
      const now = clock()
      // A GPU quote lapses with its listing. A service order is built when the card is, and its
      // order has to go out while it still leaves the seller time to quote and accept.
      const lapses =
        p.kind === 'gpu'
          ? p.quotes.reduce((a, q) => (q.expiry < a ? q.expiry : a), now + PENDING_BOOKING_TTL)
          : p.builtAt + PENDING_BOOKING_TTL
      const pending = {
        ...p,
        id: `bk_${randomBytes(6).toString('hex')}`,
        madeAt: now,
        expiresAt: lapses,
      }
      held.set(pending.id, pending)
      return pending
    },
    /**
     * Puts back a booking taken out for a Confirm that was refused before anything was signed, so
     * the card still stands until it lapses.
     */
    restore(p: PendingBooking): void {
      if (p.expiresAt > clock()) held.set(p.id, p)
    },
    /** The booking under an id, left in place, or null when it lapsed or was used. */
    get(id: string): PendingBooking | null {
      sweep()
      return held.get(id) ?? null
    },
    /** The booking under an id, taken out so it books once, or null when it lapsed or was used. */
    take(id: string): PendingBooking | null {
      sweep()
      const p = held.get(id) ?? null
      held.delete(id)
      return p
    },
  }
}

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
    options: cardOptions(quotesOf(p), p.zone, p.madeAt),
  }
}

/** What a card says in text, for a client that draws no card, and for the model to say back. */
export function cardSentences(p: PendingBooking): string {
  const card = cardOf(p)
  const lines = [
    `Nothing is booked yet. Show your person this and book only once they confirm. ${CHAT_CONFIRMATION_ENFORCEMENT}`,
    `As understood: ${card.asked.map((r) => `${r.label}: ${r.value}`).join('; ')}.`,
    ...card.options.map(
      (o) =>
        `Option ${o.choice}: ${o.rows.map((r) => `${r.label}: ${r.value}`).join('; ')}.${
          o.passes ? '' : ` It wouldn't pass now: ${o.refusal?.sentence}`
        }`,
    ),
    card.options.length > 1
      ? `Ask your person which option they want. Never pick one for them. Then call confirm_booking with pending ${p.id} and their choice.`
      : `Once your person confirms, call confirm_booking with pending ${p.id}.`,
    `This stands until ${card.expires.local}, and after that it needs a new card.`,
  ]
  return lines.join(' ')
}

/** Why no quote reached the card, in a few sentences. */
export function noFitSentence(found: {
  seen: number
  fitting: number
  missedBy: ReasonCode | null
  refusedBy: { code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts } | null
  unlisted: { supplier: string; why: string | null }[]
}): string {
  const unlisted = found.unlisted.map((u) =>
    u.why === null
      ? ` ${u.supplier} listed nothing this agent could read.`
      : ` ${u.supplier} listed nothing for that window, and said "${u.why}".`,
  )
  if (found.fitting > 0 && found.refusedBy) {
    const why = refusalOf({ passes: false, ...found.refusedBy }).sentence
    return `${found.fitting} quote${found.fitting === 1 ? '' : 's'} carried out what your person asked for, and the mandate refuses ${found.fitting === 1 ? 'it' : 'every one'}, so nothing was booked. ${why}${unlisted.join('')}`
  }
  const missed = found.missedBy ? ` Most missed by this: ${describeReason(found.missedBy)}.` : ''
  return `No offer carries out what your person asked for, so nothing was booked. The suppliers gave ${found.seen} quote${found.seen === 1 ? '' : 's'} for that window.${missed}${unlisted.join('')} Tell your person what was missed and ask what to loosen.`
}

/** The inputs that take an order down the confirmation path. */
export const ORDER_CONSTRAINT_INPUTS = ['deliverBy', 'maxUnitPrice', 'maxTotal'] as const

/** Whether an order names any constraint, which takes it to a card the person confirms. */
export const orderNamesConstraints = (args: Record<string, unknown>): boolean =>
  ORDER_CONSTRAINT_INPUTS.some((k) => args[k] !== undefined)

/**
 * Reads an order's constraints into a service booking request. The quantity is required, since a
 * default would choose for the person, and a delivery date has to be an exact time with its offset.
 */
export function readServiceRequest(
  args: Record<string, unknown>,
  now: bigint,
): { request: ServiceBookingRequest; zone: string } {
  const quantity = args.quantity
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) {
    throw new RangeError(
      'An order your person confirms needs the quantity they asked for, a whole number of units. Ask them, and never choose it for them',
    )
  }
  const zone = readZone(args)
  const request: ServiceBookingRequest = { template: SERVICE, quantity }
  if (args.deliverBy !== undefined) request.deliverBy = exactTime(args.deliverBy, 'deliverBy', now)
  const unit = dollarsOf(args, 'maxUnitPrice')
  const total = dollarsOf(args, 'maxTotal')
  if (unit !== undefined) request.maxUnitPrice = unit
  if (total !== undefined) request.maxTotal = total
  return { request, zone }
}
