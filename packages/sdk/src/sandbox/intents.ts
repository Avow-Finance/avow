import {
  type AvowDomain,
  comparePurchases,
  isPurchaseId,
  newPurchaseId,
  type Parsed,
  PURCHASE_ATTEMPT_MAX,
  PURCHASE_PAST_MAX,
  PURCHASE_RETRY_WINDOW,
  PURCHASE_WORDS_MAX,
  type PurchaseAsk,
  type PurchaseKeys,
  type PurchaseMatch,
  type PurchaseOpen,
  type PurchaseOpened,
  type PurchaseStanding,
  parsePurchaseOpened,
  parsePurchases,
  parseSectionDisclosure,
  parseServiceOrder,
  parseThreadOrder,
  purchaseAskJson,
  purchaseKeys,
  purchaseTextKey,
  purchaseWordsKey,
  quotedText,
  SANDBOX_PATHS,
  type SectionDisclosure,
  type ServiceOfferVersion,
  standingKeys,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import { type Hex, toHex } from 'viem'
import { AvowApiError, type AvowRequest, routeAbsent } from '../http.js'
import { heldBooking } from './held-bookings.js'
import { isSeconds } from './service-quoted.js'
import { receiptUrl } from './session.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'
import { momentWords } from './time-words.js'

/**
 * What keeps an agent from buying the same thing twice. Each purchase has an intent id made before
 * anything is sent, and each attempt at it is one commitment id. Before an attempt is ordered, the
 * agent looks for the same ask in its folder, reads the lock for what became of it, and registers
 * the attempt with Avow, which sees every folder and machine of the business. When an earlier
 * purchase stands in the way nothing is sent, and `AlreadyBought` says where that one stands.
 *
 * The folder is enough for a retry from the same folder, whatever Avow serves. Two folders, two
 * machines or two agents are held to one purchase only where Avow carries the purchase routes, and
 * on a deployment without them the agent buys as it always did and nothing here says otherwise.
 */

/** How a buying call says which purchase it is, by one of the three ids at most, and what for. */
export interface BuyingIntent {
  /**
   * The code an `AlreadyBought` gave, once a person said to buy another. It's good for ten minutes,
   * beside the one purchase it was given for and for the same quantity. Sending it again finds the
   * purchase it made and never makes a third. A code that's none of those counts for nothing.
   */
  another?: string
  /**
   * The id of a purchase the business already has, to carry that one on. An id nobody opened is
   * refused as `PurchaseUnknown`, so an id someone made up never buys beside the one they meant.
   */
  purchase?: string
  /**
   * An id for a purchase of its own, held to no other, which only code makes. Code that means to
   * buy the same thing often makes one for each with `newPurchaseId`, keeps it and passes it again
   * when it retries, and the retry finds the purchase the first run made.
   */
  newPurchase?: string
  /** The words of the want this answers, where there is one. */
  words?: string
  /** The person's whole request in one line, which is compared by its fingerprint and never sent. */
  asked?: string
}

/**
 * Where an earlier purchase stands. `booked` has its seller's acceptance on the lock, and
 * `awaiting_seller` a reserve that waits for one. `under_way` has nothing reserved yet. `unsettled`
 * has a reserve Avow approved that isn't on the lock and may still land. `never_landed` is one the
 * chain shows never will, under an id Avow hasn't freed yet. `ended` was on the lock, which has
 * released it since, and `accepted` says whether its seller is known to have accepted it first.
 */
export type EarlierState =
  | 'booked'
  | 'awaiting_seller'
  | 'under_way'
  | 'unsettled'
  | 'never_landed'
  | 'ended'

export interface EarlierPurchase {
  purchaseId: string
  ask: PurchaseAsk
  /** When the newest thing known of it happened, its booking included, in unix seconds. */
  at: bigint
  /** Whether this agent's own key made it, or another agent of the business. */
  yours: boolean
  /**
   * Whether the ask says the same as this purchase, or is for the same thing in other words, which
   * can be one errand told twice or two. Only the person can say which.
   */
  likeness: 'same' | 'alike'
  commitmentId: Hex
  state: EarlierState
  /**
   * Whether the seller is known to have accepted it. The lock shows that until it releases the
   * reserve, and after that only what this folder or Avow saw before tells.
   */
  accepted: boolean
  /** The receipt's link, once a reserve was approved and what was bought is known. */
  receipt: string | null
  /** The order that carries it, where this folder sent it. */
  order: IntentOrder | null
}

export interface IntentOrder {
  /** `held` is a booking the administrator decides, by its request's id, before any order exists. */
  kind: 'service' | 'thread' | 'held'
  orderId: string
}

/** A time as someone reads it now: the clock alone for one within the day, else the date with it. */
function whenWords(unix: bigint, now: bigint): string {
  const offset = -new Date(Number(unix) * 1000).getTimezoneOffset()
  const day = (t: bigint) => Math.floor((Number(t) + offset * 60) / 86_400)
  if (day(unix) !== day(now)) return `on ${momentWords(unix, offset)}`
  const at = new Date((Number(unix) + offset * 60) * 1000)
  return `at ${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')}`
}

/** How a sentence names a seller it knows only by id. */
const sellerById = (businessId: string): string => `sandbox business ${businessId}`

/**
 * What an earlier purchase's state says to a person, in one or two sentences. One this agent made
 * for the very same ask is "this", and any other is named by its item and seller.
 */
export function earlierSentence(
  p: EarlierPurchase,
  now: bigint,
  sellerName: (businessId: string) => string = sellerById,
): string {
  const when = whenWords(p.at, now)
  const who = p.yours ? 'You' : 'Another agent of your business'
  const { item, quantity, supplier } = p.ask
  const same = p.likeness === 'same'
  const what =
    same && p.yours ? 'this' : `${quantity} × ${quotedText(item)} from ${sellerName(supplier)}`
  const did = (verb: string) => `${who}${same ? ' already' : ''} ${verb} ${what} ${when}`
  const receipt = p.receipt ? ` Here's the receipt: ${p.receipt}` : ''
  switch (p.state) {
    case 'booked':
      return `${did('booked')}.${receipt}`
    case 'awaiting_seller':
      return `${did('ordered')}, and it waits for the seller to accept.${receipt}`
    case 'under_way':
      if (p.order?.kind === 'held') {
        return `${did('asked for')}, and it's your administrator's to approve.`
      }
      return `${did('ordered')}, and it's still under way.`
    case 'unsettled':
      return `${did('ordered')}, and its reserve may still land. Ask again in three minutes to hear where it got to.`
    case 'never_landed':
      return `${did('ordered')}, and its reserve never landed, so nothing was booked. Ask again without the purchase id to order it afresh.`
    case 'ended':
      return p.accepted
        ? `${who} booked ${what} ${when}, and the reserve has been released since.${receipt}`
        : `${who} ordered ${what} ${when}, and its reserve has been released since. Nothing here shows the seller accepted it.${receipt}`
  }
}

/**
 * What an answer says after an earlier purchase: that nothing new was bought, and with a code, to
 * ask the person whether they want another. `how` is the step that buys it.
 */
export function anotherSentence(p: Pick<EarlierPurchase, 'likeness'>, how: string | null): string {
  if (how === null) return 'Nothing new was bought.'
  return p.likeness === 'same'
    ? `Nothing new was bought. Ask your person whether they want another one as well. Only if they say yes, ${how}`
    : `This request is worded differently, so nothing new was bought. Ask your person whether they want another one as well. Only if they say yes, ${how}`
}

/**
 * The same thing was already bought, or something that may be the same, so nothing was sent, signed
 * or reserved. The message reads as an answer, since a retry that finds its purchase went as it
 * should. `another` is the code that buys one more once a person says so, or null where the answer
 * asks nobody, as while the first is still on its way.
 */
export class AlreadyBought extends Error {
  readonly earlier: EarlierPurchase
  readonly another: string | null

  constructor(earlier: EarlierPurchase, now: bigint, another: string | null) {
    const how = another && `ask again within ten minutes with another set to ${another}.`
    super(`${earlierSentence(earlier, now)} ${anotherSentence(earlier, how)}`)
    this.name = 'AlreadyBought'
    this.earlier = earlier
    this.another = another
  }
}

/** A purchase id the business has no purchase for, so nothing was sent. */
export class PurchaseUnknown extends Error {
  readonly reason = 'purchase.unknown' as const

  constructor(purchaseId: string) {
    super(
      `Your business has no purchase ${purchaseId}, so nothing was sent. Leave purchase out to start a new one.`,
    )
    this.name = 'PurchaseUnknown'
  }
}

/**
 * A reserve Avow approved that isn't on the lock yet and may still land. Nothing new was signed, and
 * the folder keeps the order, so asking again reads the lock first and carries it on.
 */
export class PurchaseUnsettled extends Error {
  readonly reason = 'purchase.unsettled' as const
  readonly commitmentId: Hex

  constructor(commitmentId: Hex) {
    super(
      'A reserve for this order may still land on the lock, so nothing new was sent. Ask again in three minutes to hear where it got to.',
    )
    this.name = 'PurchaseUnsettled'
    this.commitmentId = commitmentId
  }
}

/** What a receipt shows of a purchase, kept once its terms are agreed. */
interface IntentReceipt {
  termsHash: Hex
  subject: SectionDisclosure
  fundedIn: Hex | null
}

/** A purchase as the folder keeps it, with its newest attempt. */
export interface KeptIntent {
  purchaseId: string
  ask: PurchaseAsk
  openedAt: bigint
  /** When the newest thing this folder did or saw of it happened. */
  newestAt: bigint
  /** When this folder saw the seller's acceptance, or null while it hasn't. */
  acceptedAt: bigint | null
  commitmentId: Hex
  expiresAt: bigint
  match: PurchaseMatch
  order: IntentOrder | null
  /** The seller can accept only before this, so past it a lock that holds nothing never will. */
  acceptBy: bigint | null
  receipt: IntentReceipt | null
}

/** What's bought, apart from the want's words and the person's line, which the call's intent says. */
type Goods = Omit<PurchaseAsk, 'words' | 'asked'>

/** What a call asks for: a want by its words alone before anything is chosen, or the goods. */
type Asked = Goods | { words: string; quantity: number }

/** The person's line as asks are compared by it. */
const askedKey = ({ asked }: BuyingIntent): Hex | null => purchaseTextKey(asked ?? null)

/** The want's words as a purchase keeps them, or null for none. */
const wordsOf = ({ words }: BuyingIntent): string | null =>
  words?.replaceAll('\0', '').slice(0, PURCHASE_WORDS_MAX) || null

const fullAsk = (goods: Goods, intent: BuyingIntent): PurchaseAsk => ({
  ...goods,
  words: wordsOf(intent),
  asked: askedKey(intent),
})

const keysOf = (ask: Asked, intent: BuyingIntent): PurchaseKeys =>
  'item' in ask
    ? purchaseKeys(fullAsk(ask, intent))
    : {
        words: purchaseWordsKey(ask.words, ask.quantity),
        goods: null,
        asked: askedKey(intent),
        startsAt: null,
        place: null,
      }

/**
 * A code for buying one more, given only in an answer that says to ask the person. It's bound to the
 * purchase that answer showed and to what was asked, its quantity included.
 */
interface GivenCode {
  code: string
  purchaseId: string
  keys: PurchaseKeys
  lapsesAt: bigint
}

/** How long a code buys one more, in seconds. Past it, the code only finds what it already bought. */
export const ANOTHER_LASTS = 600n

/** The most codes a folder remembers, newest first to stay. */
const CODES_KEPT = 50

const CODE = /^one-more-[0-9a-f]{16}$/

/** Whether a value has the form of a code an `AlreadyBought` gives. */
export const isAnotherCode = (v: unknown): v is string => typeof v === 'string' && CODE.test(v)

/**
 * How long past a deadline the chain is read before nothing there means nothing ever will be, in
 * seconds, for a node that runs behind the one that told the time.
 */
const LAND_MARGIN = 60n

/** How long the folder keeps a purchase, so its receipt can be read back. */
const KEPT_FOR = 86_400n

const HASH = /^0x[0-9a-f]{64}$/
const isHash = (v: unknown): v is Hex => typeof v === 'string' && HASH.test(v)

function readReceipt(v: unknown): IntentReceipt | null {
  if (!isRecord(v) || !isHash(v.termsHash)) return null
  if (v.fundedIn !== null && !isHash(v.fundedIn)) return null
  const subject = parseSectionDisclosure(v.subject)
  return subject.ok
    ? { termsHash: v.termsHash, subject: subject.value, fundedIn: v.fundedIn }
    : null
}

const orderKind = (kind: unknown): IntentOrder['kind'] =>
  kind === 'thread' || kind === 'held' ? kind : 'service'

function readIntent(v: unknown): KeptIntent | null {
  if (!isRecord(v) || !isPurchaseId(v.purchaseId) || !isHash(v.commitmentId)) return null
  if (!isSeconds(v.openedAt) || !isSeconds(v.expiresAt)) return null
  const ask = purchaseAskJson.safeParse(v.ask)
  if (!ask.success || !isRecord(v.match)) return null
  const { by, after } = v.match
  const order = isRecord(v.order) ? v.order : null
  return {
    purchaseId: v.purchaseId,
    ask: ask.data,
    openedAt: BigInt(v.openedAt),
    newestAt: isSeconds(v.newestAt) ? BigInt(v.newestAt) : BigInt(v.openedAt),
    acceptedAt: isSeconds(v.acceptedAt) ? BigInt(v.acceptedAt) : null,
    commitmentId: v.commitmentId,
    expiresAt: BigInt(v.expiresAt),
    match: by === 'id' ? { by } : { by: 'ask', after: isPurchaseId(after) ? after : null },
    order:
      order && typeof order.orderId === 'string' && order.kind !== undefined
        ? { kind: orderKind(order.kind), orderId: order.orderId }
        : null,
    acceptBy: isSeconds(v.acceptBy) ? BigInt(v.acceptBy) : null,
    receipt: readReceipt(v.receipt),
  }
}

function readCode(v: unknown): GivenCode | null {
  if (!isRecord(v) || !isAnotherCode(v.code) || !isPurchaseId(v.purchaseId)) return null
  if (!isSeconds(v.lapsesAt) || !isRecord(v.keys)) return null
  const { words, goods, asked, startsAt, place } = v.keys
  const hash = (k: unknown) => (isHash(k) ? k : null)
  return {
    code: v.code,
    purchaseId: v.purchaseId,
    keys: {
      words: hash(words),
      goods: hash(goods),
      asked: hash(asked),
      startsAt: isSeconds(startsAt) ? BigInt(startsAt) : null,
      place: hash(place),
    },
    lapsesAt: BigInt(v.lapsesAt),
  }
}

/** What an attempt is, as the path that buys hands it over before anything is sent. */
export interface Attempt {
  ask: Goods
  commitmentId: Hex
  /** When the attempt lapses if nothing was approved for it, in unix seconds. */
  expiresAt: bigint
  order: IntentOrder | null
  acceptBy?: bigint
}

export interface IntentDeskDeps {
  store: SandboxStore
  /** The chain and the business's lock. */
  domain: AvowDomain
  /** Sends Avow a request the agent's key signs. */
  asAgent: <T>(request: AvowRequest<T>) => Promise<T>
  /** What the business's lock holds for a commitment, or null when it holds nothing. */
  held(commitmentId: Hex): Promise<LockedBacking | null>
  /** The time of the chain's finalized block, in unix seconds. */
  finalizedTime(): Promise<bigint>
  /**
   * Whether an order this folder sent can still be funded, read from Avow, or null when Avow never
   * heard of it, as while it's still on its way there.
   */
  orderLive(order: IntentOrder): Promise<boolean | null>
  now(): bigint
  screenUrl?: string
}

export type IntentDesk = ReturnType<typeof intentDesk>

/** What a want says of itself, for every purchase made to answer it. */
export const saidOf = (w: {
  what: string
  words?: string
}): Pick<BuyingIntent, 'words' | 'asked'> => ({
  words: w.what,
  ...(w.words === undefined ? {} : { asked: w.words }),
})

/** What units of an offer are as a purchase. An offer names no start time and no place. */
export const unitsOf = (offer: ServiceOfferVersion, quantity: number): Goods => ({
  supplier: offer.supplier,
  item: offer.item.name,
  quantity,
  startsAt: null,
  place: null,
})

/** The states in which an order can still be funded, or is. */
const LIVE_ORDERS: ReadonlySet<string> = new Set([
  'requested',
  'quoted',
  'reserved',
  'accepted',
  'open',
  'agreed',
])

/** Reads from Avow whether an order of either kind can still be funded, or null for one it never took. */
export const orderLiveAt =
  ({ asAgent, domain, now }: Pick<IntentDeskDeps, 'asAgent' | 'domain' | 'now'>) =>
  async ({ kind, orderId }: IntentOrder): Promise<boolean | null> => {
    // A booking a person still decides was never an order, so only the folder knows of it.
    if (kind === 'held') return null
    const read = <T>(path: string, status: (json: unknown) => T | null) =>
      asAgent<T>({
        domain,
        path,
        body: {},
        read: (json) => {
          const value = status(json)
          return value === null ? { ok: false, reason: 'message.invalid' } : { ok: true, value }
        },
      })
    try {
      const status = await (kind === 'service'
        ? read(SANDBOX_PATHS.serviceOrder(orderId), (j) => parseServiceOrder(j)?.status ?? null)
        : read(SANDBOX_PATHS.threadOrder(orderId), (j) => {
            const order = parseThreadOrder(j)
            return order && threadStateAt(order.thread, now()).status
          }))
      return LIVE_ORDERS.has(status)
    } catch (error) {
      if (error instanceof AvowApiError && error.status === 404) return null
      throw error
    }
  }

/**
 * Whether the folder still keeps an order to carry on. One it keeps that Avow never heard of may be
 * on its way from another run, and carrying it on sends the same one again unchanged.
 */
async function keepsOrder(store: SandboxStore, { kind, orderId }: IntentOrder): Promise<boolean> {
  if (kind === 'held') return (await heldBooking(store, orderId))?.ended === false
  const item = kind === 'thread' ? 'threads' : 'services'
  const text = await store.read(item)
  if (!text) return false
  const list = readJson(text, item)[kind === 'thread' ? 'threads' : 'buying']
  return Array.isArray(list) && list.some((r) => isRecord(r) && r.orderId === orderId)
}

export function intentDesk(deps: IntentDeskDeps) {
  const { store, domain } = deps

  async function folder(): Promise<{ intents: KeptIntent[]; codes: GivenCode[] }> {
    const text = await store.read('intents')
    if (!text) return { intents: [], codes: [] }
    const json = readJson(text, 'intents')
    const since = deps.now() - KEPT_FOR
    const each = <T>(list: unknown, read: (v: unknown) => T | null): T[] =>
      (Array.isArray(list) ? list : []).flatMap((v) => read(v) ?? [])
    return {
      intents: each(json.intents, readIntent).filter((i) => i.newestAt > since),
      codes: each(json.codes, readCode).filter((c) => c.lapsesAt > since),
    }
  }
  const kept = async () => (await folder()).intents
  const change = (to: (intents: KeptIntent[]) => KeptIntent[]) =>
    inTurn(store, async () => {
      const { intents, codes } = await folder()
      await write(store, 'intents', { intents: to(intents), codes })
    })
  const update = (commitmentId: Hex, to: (i: KeptIntent) => KeptIntent) =>
    change((all) => all.map((i) => (i.commitmentId === commitmentId.toLowerCase() ? to(i) : i)))
  const drop = (purchaseId: string) =>
    change((all) => all.filter((i) => i.purchaseId !== purchaseId))

  /** Makes a code for buying one more beside a purchase, and keeps it before it's given. */
  async function giveCode(purchaseId: string, keys: PurchaseKeys): Promise<string> {
    const random = crypto.getRandomValues(new Uint8Array(8))
    const code = `one-more-${toHex(random).slice(2)}`
    await inTurn(store, async () => {
      const { intents, codes } = await folder()
      const given: GivenCode = {
        code,
        purchaseId,
        keys,
        lapsesAt: deps.now() + ANOTHER_LASTS,
      }
      await write(store, 'intents', { intents, codes: [...codes, given].slice(-CODES_KEPT) })
    })
    return code
  }

  /** Avow's answer, or null where the deployment serves no purchases. */
  const orNone = <T>(sent: Promise<T>): Promise<T | null> =>
    sent.catch((error: unknown) => {
      if (routeAbsent(error)) return null
      throw error
    })
  const openAtAvow = (body: PurchaseOpen): Promise<PurchaseOpened | null> =>
    orNone(
      deps.asAgent({
        domain,
        path: SANDBOX_PATHS.purchases,
        body: toWire(body),
        read: (json) => parsePurchaseOpened(json, body),
      }),
    ).catch((error: unknown) => {
      // The purchase the person was shown was made before this deployment served the routes, so Avow
      // never heard of it. The folder still holds this one to it, and Avow to every one it knows.
      const { match } = body
      const unheard = error instanceof AvowApiError && error.reason === 'purchase.unknown'
      if (!unheard || match.by !== 'ask' || match.after === null) throw error
      return openAtAvow({ ...body, match: { ...match, after: null } })
    })
  const readAtAvow = (purchaseId: string | null): Promise<PurchaseStanding[] | null> =>
    orNone(
      deps.asAgent({
        domain,
        path: SANDBOX_PATHS.purchasesRecent,
        body: { purchaseId },
        read: (json): Parsed<PurchaseStanding[]> => parsePurchases(json),
      }),
    )

  const linkOf = (commitmentId: Hex, r: IntentReceipt | null): string | null =>
    r &&
    receiptUrl(
      {
        reference: {
          kind: 'commitment',
          chainId: domain.chainId,
          lock: domain.verifyingContract,
          commitmentId,
          side: 'buyer',
          termsHash: r.termsHash,
        },
        subject: r.subject,
        fundedIn: r.fundedIn,
      },
      deps.screenUrl,
    )

  /**
   * How an approved reserve stands by the chain, or null once nothing can come of it: it isn't on
   * the lock past `expiry`, the approval's end, or its seller never accepted in time. The finalized
   * time is read first, so whatever landed or was accepted before it shows in the lock's answer.
   */
  async function onChain(commitmentId: Hex, expiry: bigint): Promise<EarlierState | null> {
    const finalized = await deps.finalizedTime()
    const backing = await deps.held(commitmentId)
    if (!backing) return finalized < expiry + LAND_MARGIN ? 'unsettled' : null
    if (backing.state === 'released') return 'ended'
    if (backing.state !== 'reserved') return 'booked'
    return finalized < backing.acceptBy + LAND_MARGIN ? 'awaiting_seller' : null
  }

  /** An earlier purchase as it's found, before what was asked now is compared with it. */
  type Found = Omit<EarlierPurchase, 'likeness'> & {
    keys: PurchaseKeys
    /** Whether the same ask made now counts as this one asked again. */
    recent: boolean
  }

  const foundAt = (p: PurchaseStanding, state: EarlierState): Found => ({
    purchaseId: p.purchaseId,
    ask: p.ask,
    keys: standingKeys(p),
    at: p.newestAt,
    recent: p.recent,
    yours: p.yours,
    commitmentId: p.commitmentId,
    state,
    accepted: state === 'booked' || (p.stage.at === 'approved' && p.stage.acceptedAt !== null),
    receipt: null,
    order: null,
  })

  /**
   * Where a purchase Avow told of stands, by the lock first. Null when nothing of it can stand,
   * which the lock shows before Avow has settled it.
   */
  async function fromAvow(p: PurchaseStanding, mine: KeptIntent | null): Promise<Found | null> {
    const { stage } = p
    if (stage.at === 'over') return null
    const own = mine?.commitmentId === p.commitmentId ? mine : null
    const approved = stage.at === 'approved' ? stage : null
    const known =
      own?.receipt ??
      (approved?.subject
        ? { termsHash: approved.termsHash, subject: approved.subject, fundedIn: null }
        : null)
    const state = approved ? await onChain(p.commitmentId, approved.expiry) : 'under_way'
    if (!state) return null
    const found = foundAt(p, state)
    return {
      ...found,
      accepted: found.accepted || (own?.acceptedAt ?? null) !== null,
      receipt: linkOf(p.commitmentId, known),
      order: own?.order ?? null,
    }
  }

  /**
   * Whether a purchase this folder keeps was booked within the hour. A folder that never saw the
   * seller accept counts from the last moment it could have, up to an hour past what it did see.
   */
  function bookedLately(i: KeptIntent): boolean {
    const now = deps.now()
    const bounds = [now, i.acceptBy ?? i.newestAt, i.newestAt + PURCHASE_RETRY_WINDOW]
    const last = i.acceptedAt ?? bounds.reduce((a, b) => (a < b ? a : b))
    return (last > i.newestAt ? last : i.newestAt) > now - PURCHASE_RETRY_WINDOW
  }

  /** Where a purchase this folder keeps stands: by the lock, then its order, then Avow's record. */
  async function fromFolder(i: KeptIntent): Promise<Found | null> {
    const as = (state: EarlierState, recent = true, accepted = false): Found => ({
      purchaseId: i.purchaseId,
      ask: i.ask,
      keys: purchaseKeys(i.ask),
      at: i.newestAt,
      recent,
      yours: true,
      commitmentId: i.commitmentId,
      state,
      accepted: accepted || state === 'booked' || i.acceptedAt !== null,
      receipt: linkOf(i.commitmentId, i.receipt),
      order: i.order,
    })
    const chain = await onChain(i.commitmentId, i.acceptBy ?? 0n)
    const onLock = chain !== null && chain !== 'unsettled'
    // What the lock holds is answered from the lock alone while Avow can't be reached.
    const read = await readAtAvow(i.purchaseId).catch((error: unknown) => {
      if (onLock && !isRefusal(error)) return null
      throw error
    })
    const avow = read?.find((p) => p.commitmentId === i.commitmentId)
    // Avow knows of a late cancellation, which the lock doesn't show.
    if (avow?.stage.at === 'over') return null
    if (onLock) {
      const done = chain === 'booked' || chain === 'ended'
      const seen = avow?.stage.at === 'approved' && avow.stage.acceptedAt !== null
      return as(chain, !done || bookedLately(i) || avow?.recent === true, seen)
    }
    if (avow && avow.stage.at !== 'waiting') return fromAvow(avow, i)
    // Past the time its seller could accept, nothing more comes of an agreed order.
    if (i.receipt && chain === null) return null
    const live = i.order && (await deps.orderLive(i.order))
    if (live) return as('under_way')
    if (
      i.order &&
      live === null &&
      i.expiresAt > deps.now() &&
      (await keepsOrder(store, i.order))
    ) {
      return as('under_way')
    }
    // Avow approved nothing for it, and holds nothing back for an attempt that takes its place.
    if (read) return null
    // Without Avow's record, a reserve may be on its way until the seller could no longer accept it.
    return i.receipt ? as('unsettled') : null
  }

  /**
   * The purchase a code buys beside, or null for a code that counts for nothing: one this folder
   * never gave, or gave for something else. A lapsed one is good only for finding what it bought.
   */
  async function vouched(
    code: string | undefined,
    keys: PurchaseKeys,
  ): Promise<{ after: string; lapsed: boolean } | null> {
    if (code === undefined) return null
    const given = (await folder()).codes.find((c) => c.code === code)
    if (!given || comparePurchases(given.keys, keys) === 'different') return null
    return { after: given.purchaseId, lapsed: given.lapsesAt <= deps.now() }
  }

  /**
   * The newest purchase the folder keeps that stands in the way of `keys`, or null. One that came
   * to nothing is let go only while `sending`. Another run of this folder registers its attempt,
   * and keeps its order, under the store's sending line, so outside it an attempt with no order yet
   * may be that run's.
   */
  async function newestInFolder(
    keys: PurchaseKeys,
    after: string | null,
    sending: boolean,
  ): Promise<Found | null> {
    const all = await kept()
    const from = after === null ? -1 : all.findIndex((i) => i.purchaseId === after)
    for (let n = all.length - 1; n > from; n--) {
      const i = all[n] as KeptIntent
      const sameCall = after !== null && i.match.by === 'ask' && i.match.after === after
      // Beside a purchase made elsewhere, only Avow knows which of these came after it.
      const older = after !== null && from === -1
      if (!sameCall && older) continue
      // Two asks beside the same purchase can be for two things, such as another start time each.
      if (comparePurchases(purchaseKeys(i.ask), keys) === 'different') continue
      const stands = await fromFolder(i)
      if (stands && (sameCall || stands.recent)) return stands
      if (!stands && sending) await drop(i.purchaseId)
    }
    return null
  }

  /** What the folder says of an ask, and the purchase it's bought beside where a code vouches for it. */
  async function inFolder(
    keys: PurchaseKeys,
    code: string | undefined,
    sending: boolean,
  ): Promise<{ mine: Found | null; after: string | null }> {
    const beside = await vouched(code, keys)
    const mine = await newestInFolder(keys, beside?.after ?? null, sending)
    if (mine || !beside?.lapsed) return { mine, after: beside?.after ?? null }
    return { mine: await newestInFolder(keys, null, sending), after: null }
  }

  /** The purchase with this id, wherever it was made, with what stands of it. */
  async function named(
    purchaseId: string,
  ): Promise<{ keys: PurchaseKeys; at: Found | null } | null> {
    const mine = (await kept()).find((i) => i.purchaseId === purchaseId)
    if (mine) return { keys: purchaseKeys(mine.ask), at: await fromFolder(mine) }
    const p = (await readAtAvow(purchaseId))?.[0]
    return p ? { keys: standingKeys(p), at: await fromAvow(p, null) } : null
  }

  /**
   * What to throw for an earlier purchase that stops an ask. It gives a code for one more only where
   * the answer tells the agent to ask its person, so not while the purchase is still on its way.
   */
  async function already(found: Found, keys: PurchaseKeys): Promise<AlreadyBought> {
    const { keys: its, recent: _, ...rest } = found
    const likeness = comparePurchases(its, keys) === 'alike' ? 'alike' : 'same'
    const { state, order } = found
    const waits =
      state === 'unsettled' ||
      state === 'never_landed' ||
      (state === 'under_way' && order !== null && likeness === 'same')
    const code = waits ? null : await giveCode(found.purchaseId, keys)
    return new AlreadyBought({ ...rest, likeness }, deps.now(), code)
  }

  /**
   * Whether a purchase its caller named stops another attempt at it. One nothing was approved for
   * gives way, wherever it was started, unless this folder's own order still carries it.
   */
  const stops = (p: Found) => p.state !== 'under_way' || p.order !== null

  const checkedIds = (intent: BuyingIntent) => {
    const { another, purchase, newPurchase } = intent
    if (another !== undefined && !isAnotherCode(another)) {
      throw new RangeError(ANOTHER_IS)
    }
    for (const [name, id] of Object.entries({ purchase, newPurchase })) {
      if (id !== undefined && !isPurchaseId(id)) {
        throw new RangeError(`${name} is a purchase id, 32 lower-case hex characters.`)
      }
    }
    if ([another, purchase, newPurchase].filter((id) => id !== undefined).length > 1) {
      throw new RangeError(
        'Give another to buy one more, or purchase to carry one on, and never both.',
      )
    }
  }

  /**
   * The purchase id a call names, held to what's known of it, or undefined for a call that names
   * none. Every path that buys comes through here. An id to carry on has to be the business's own
   * and for this same thing, and only `newPurchase`, which code makes, can start one.
   */
  async function ownPurchase(
    intent: BuyingIntent,
    keys: PurchaseKeys,
    commitmentId?: Hex,
  ): Promise<string | undefined> {
    const id = intent.purchase ?? intent.newPurchase
    if (id === undefined) return undefined
    const found = await named(id)
    if (!found) {
      if (intent.purchase !== undefined) throw new PurchaseUnknown(id)
      return id
    }
    // A want is known by its words alone until its goods are chosen, so they're compared then.
    if (keys.goods !== null && comparePurchases(found.keys, keys) === 'different') {
      throw new RangeError(
        `Purchase ${id} was for something else, so nothing was sent. Leave its id out to buy this.`,
      )
    }
    // The order for a booking a person approved carries on the very attempt they were asked about.
    const itself = found.at?.commitmentId.toLowerCase() === commitmentId?.toLowerCase()
    if (found.at && !itself && stops(found.at)) throw await already(found.at, found.keys)
    return id
  }

  /**
   * Throws `AlreadyBought` when the same thing was already bought or is on its way, before anything
   * is searched, asked for or signed, so a retry reads its purchase back even where the offer has
   * sold out since. A want is known by its words alone here, and `begin` holds the goods chosen to
   * the same rule.
   */
  async function before(want: Asked, intent: BuyingIntent) {
    checkedIds(intent)
    const keys = keysOf(want, intent)
    if ((await ownPurchase(intent, keys)) !== undefined) return
    const { mine, after } = await inFolder(keys, intent.another, false)
    if (mine) throw await already(mine, keys)
    const list = await readAtAvow(null)
    if (!list) return
    const until = after === null ? -1 : list.findIndex((p) => p.purchaseId === after)
    for (const p of until === -1 ? list : list.slice(0, until)) {
      const likeness = comparePurchases(standingKeys(p), keys)
      if (!p.recent || likeness === 'different') continue
      // An attempt this key left waiting elsewhere gives way when the new one opens.
      if (p.yours && p.stage.at === 'waiting' && likeness === 'same') continue
      const stands = await fromAvow(p, null)
      if (stands) throw await already(stands, keys)
    }
  }

  /**
   * Opens an attempt before anything is ordered or signed for, and answers with the intent id it
   * stands under. It throws `AlreadyBought` when an earlier purchase stands in its way, having sent
   * nothing. `carriesOn` is the purchase a lapsed order is sent again under. The folder keeps the
   * attempt before Avow is asked, so a run that stops here finds it. Call it while sending.
   */
  async function begin(
    a: Attempt,
    intent: BuyingIntent,
    carriesOn: string | null = null,
  ): Promise<{ purchaseId: string; atAvow: boolean }> {
    checkedIds(intent)
    const now = deps.now()
    const ask = fullAsk(a.ask, intent)
    const keys = purchaseKeys(ask)
    const own = carriesOn ?? (await ownPurchase(intent, keys, a.commitmentId))
    let after: string | null = null
    if (own === undefined) {
      const found = await inFolder(keys, intent.another, true)
      if (found.mine) throw await already(found.mine, keys)
      after = found.after
    }
    const earlierOwn = own && (await kept()).find((i) => i.purchaseId === own)
    const most = now + PURCHASE_ATTEMPT_MAX - 60n
    const attempt: KeptIntent = {
      purchaseId: own ?? newPurchaseId(),
      ask: earlierOwn ? earlierOwn.ask : ask,
      openedAt: earlierOwn ? earlierOwn.openedAt : now,
      newestAt: now,
      acceptedAt: null,
      commitmentId: a.commitmentId.toLowerCase() as Hex,
      expiresAt: a.expiresAt < most ? a.expiresAt : most,
      match: own === undefined ? { by: 'ask', after } : { by: 'id' },
      order: a.order,
      acceptBy: a.acceptBy ?? null,
      receipt: null,
    }
    await change((all) => [...all.filter((i) => i.purchaseId !== attempt.purchaseId), attempt])
    return register(attempt)
  }

  /** Registers a kept attempt with Avow, and lets it go when an earlier purchase stops it. */
  async function register(i: KeptIntent): Promise<{ purchaseId: string; atAvow: boolean }> {
    let { match } = i
    /** The purchases in the way that the chain shows came to nothing, which Avow hasn't read yet. */
    const past: string[] = []
    let answer: PurchaseOpened | null
    for (;;) {
      answer = await openAtAvow({
        purchaseId: i.purchaseId,
        commitmentId: i.commitmentId,
        ask: i.ask,
        expiresAt: i.expiresAt,
        match,
      }).catch(async (error: unknown) => {
        // An attempt Avow refused was never opened, and one with no answer may have been.
        if (isRefusal(error)) await drop(i.purchaseId)
        throw error
      })
      if (!answer || answer.opened) break
      const { purchase } = answer
      const keys = purchaseKeys(i.ask)
      const stands = await fromAvow(purchase, null)
      if (stands) {
        await drop(i.purchaseId)
        throw await already(stands, keys)
      }
      const again = past.includes(purchase.purchaseId) || past.length === PURCHASE_PAST_MAX
      if (match.by === 'id' || again) {
        await drop(i.purchaseId)
        throw await already(foundAt(purchase, 'never_landed'), keys)
      }
      // Nothing can come of that one, so this attempt passes over it alone. Avow still holds it to
      // every other purchase, an older one that was booked among them.
      past.push(purchase.purchaseId)
      match = { ...match, past: [...past] }
    }
    if (!answer) return { purchaseId: i.purchaseId, atAvow: false }
    const { purchase } = answer
    if (purchase.purchaseId !== i.purchaseId) {
      await change((all) =>
        all
          .filter((k) => k.purchaseId !== purchase.purchaseId)
          .map((k) =>
            k.purchaseId === i.purchaseId
              ? { ...k, purchaseId: purchase.purchaseId, openedAt: purchase.openedAt }
              : k,
          ),
      )
    }
    return { purchaseId: purchase.purchaseId, atAvow: true }
  }

  const of = async (commitmentId: Hex): Promise<KeptIntent | null> =>
    (await kept()).find((i) => i.commitmentId === commitmentId.toLowerCase()) ?? null

  /**
   * Registers a kept attempt again before its order is carried on, since a run can stop between
   * keeping it and hearing from Avow. Avow answers a repeat the same. An order from an SDK that kept
   * no attempt is carried on as before.
   */
  async function resume(commitmentId: Hex): Promise<void> {
    const i = await of(commitmentId)
    if (i && i.expiresAt > deps.now()) await register(i)
  }

  /** Names the request a booking waits on, so the same ask made meanwhile finds it. */
  const waitsOn = (commitmentId: Hex, requestId: string) =>
    update(commitmentId, (i) => ({ ...i, order: { kind: 'held', orderId: requestId } }))

  /** Keeps what a receipt shows, before the reserve is asked for, so a run that stops can tell it. */
  const agreed = (
    commitmentId: Hex,
    r: { termsHash: Hex; subject: SectionDisclosure; acceptBy: bigint },
  ) =>
    update(commitmentId, (i) => ({
      ...i,
      newestAt: i.receipt ? i.newestAt : deps.now(),
      acceptBy: r.acceptBy,
      receipt: {
        termsHash: r.termsHash,
        subject: r.subject,
        fundedIn: i.receipt?.fundedIn ?? null,
      },
    }))
  const funded = (commitmentId: Hex, fundedIn: Hex | null) =>
    update(commitmentId, (i) =>
      i.receipt ? { ...i, newestAt: deps.now(), receipt: { ...i.receipt, fundedIn } } : i,
    )
  /** Keeps when the seller's acceptance was seen, which the hour of a retry runs from. */
  const accepted = (commitmentId: Hex) =>
    update(commitmentId, (i) =>
      i.acceptedAt === null ? { ...i, newestAt: deps.now(), acceptedAt: deps.now() } : i,
    )
  /** Lets an attempt go once it ended with nothing booked, so the same ask starts afresh. */
  const over = async (commitmentId: Hex) => {
    const i = await of(commitmentId)
    if (i) await drop(i.purchaseId)
  }

  /** Avow's record of the purchase a commitment was for, even once this folder let it go, or null. */
  async function atAvow(commitmentId: Hex): Promise<PurchaseStanding | null> {
    const id = commitmentId.toLowerCase()
    const list = await readAtAvow((await of(commitmentId))?.purchaseId ?? null)
    return list?.find((r) => r.commitmentId.toLowerCase() === id) ?? null
  }

  /**
   * Whether an approved reserve that isn't on the lock can never land: nothing is there at a
   * finalized block past its approval's expiry, or past `acceptBy` where Avow keeps no record.
   */
  async function neverLands(commitmentId: Hex, acceptBy: bigint): Promise<boolean> {
    const p = await atAvow(commitmentId)
    const closes = p?.stage.at === 'approved' ? p.stage.expiry : acceptBy
    return (await onChain(commitmentId, closes)) === null && !(await deps.held(commitmentId))
  }

  /**
   * Whether this folder ever asked for a reserve under a commitment, or null when it keeps no
   * attempt for it, as a folder an earlier SDK wrote doesn't.
   */
  const tried = async (commitmentId: Hex): Promise<boolean | null> => {
    const i = await of(commitmentId)
    return i && i.receipt !== null
  }

  /** Whether Avow's record says it approved a commitment's reserve, or null when it holds none. */
  async function approvedAtAvow(commitmentId: Hex): Promise<boolean | null> {
    const p = await atAvow(commitmentId)
    return p ? p.stage.at === 'approved' : null
  }

  /** The intent id of what this folder made, by its commitment's id or its order's, or null. */
  const idOf = async (made: string): Promise<string | null> => {
    const id = made.toLowerCase()
    const i = (await kept()).find((k) => k.commitmentId === id || k.order?.orderId === id)
    return i?.purchaseId ?? null
  }

  /** The commitment of what this folder made, by the id of its order or thread, or null. */
  const commitmentOf = async (orderId: string): Promise<Hex | null> =>
    (await kept()).find((k) => k.order?.orderId === orderId.toLowerCase())?.commitmentId ?? null

  /** The receipt this folder keeps of a commitment, read without Avow or the chain, or null. */
  const receiptOf = async (commitmentId: Hex): Promise<string | null> => {
    const i = await of(commitmentId)
    return i && linkOf(i.commitmentId, i.receipt)
  }

  /** Where the purchase with this id stands, or null for an id the business has no purchase for. */
  async function standing(
    purchaseId: string,
  ): Promise<{ standing: EarlierPurchase | null } | null> {
    const found = isPurchaseId(purchaseId) ? await named(purchaseId) : null
    if (!found) return null
    if (!found.at) return { standing: null }
    const { keys: _, recent: __, ...rest } = found.at
    return { standing: { ...rest, likeness: 'same' } }
  }

  return {
    before,
    begin,
    resume,
    waitsOn,
    agreed,
    funded,
    accepted,
    over,
    neverLands,
    tried,
    approvedAtAvow,
    standing,
    idOf,
    commitmentOf,
    receiptOf,
  }
}

/** What to say to a caller whose `another` is no code an answer gave. */
export const ANOTHER_IS =
  'another is the code an answer gives when it says to ask your person, such as one-more-0123456789abcdef. Leave it out to ask again safely, and that answer comes back with a code if one is needed.'

/** Whether Avow refused a request. An answer the SDK can't read refuses nothing. */
const isRefusal = (error: unknown): boolean =>
  error instanceof AvowApiError && error.definite && error.status >= 400
