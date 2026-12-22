import {
  type AvowDomain,
  isPurchaseId,
  newPurchaseId,
  type Parsed,
  PURCHASE_ATTEMPT_MAX,
  PURCHASE_RETRY_WINDOW,
  PURCHASE_WORDS_MAX,
  type PurchaseAsk,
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
  purchaseWordsKey,
  SANDBOX_PATHS,
  type SectionDisclosure,
  samePurchaseAsk,
  threadStateAt,
  toWire,
} from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import type { Hex } from 'viem'
import { AvowApiError, type AvowRequest, routeAbsent } from '../http.js'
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

/** How a buying call says which purchase it is. */
export interface BuyingIntent {
  /**
   * The purchase this one is bought beside, by the id an `AlreadyBought` named, once a person said
   * to buy another. Sending it again finds the purchase it made and never makes a third.
   */
  another?: string
  /**
   * The purchase's own intent id. An id that's new starts a purchase held to nothing but itself, so
   * code that means to buy the same thing often makes one for each with `newPurchaseId`, keeps it
   * and passes it again when it retries. One that exists carries that purchase on.
   */
  purchase?: string
  /** The person's own words for what they want, where the agent was given them. */
  words?: string
}

/**
 * Where an earlier purchase stands. `booked` has its seller's acceptance on the lock, and
 * `awaiting_seller` a reserve that waits for one. `under_way` has nothing reserved yet. `unsettled`
 * has a reserve Avow approved that isn't on the lock and may still land. `ended` was on the lock,
 * which has released it since.
 */
export type EarlierState = 'booked' | 'awaiting_seller' | 'under_way' | 'unsettled' | 'ended'

export interface EarlierPurchase {
  purchaseId: string
  ask: PurchaseAsk
  /** When it was opened, in unix seconds. */
  openedAt: bigint
  /** Whether this agent's own key made it, or another agent of the business. */
  yours: boolean
  commitmentId: Hex
  state: EarlierState
  /** The receipt's link, once a reserve was approved and what was bought is known. */
  receipt: string | null
  /** The order that carries it, where this folder sent it. */
  order: IntentOrder | null
}

export interface IntentOrder {
  kind: 'service' | 'thread'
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

/** What an earlier purchase's state says to a person, in one or two sentences. */
export function earlierSentence(p: EarlierPurchase, now: bigint): string {
  const when = whenWords(p.openedAt, now)
  const who = p.yours ? 'You' : 'Another agent of your business'
  const receipt = p.receipt ? ` Here's the receipt: ${p.receipt}` : ''
  switch (p.state) {
    case 'booked':
      return `${who} already booked this ${when}.${receipt}`
    case 'awaiting_seller':
      return `${who} already ordered this ${when}, and it waits for the seller to accept.${receipt}`
    case 'under_way':
      return `${who} already ordered this ${when}, and it's still under way with nothing reserved yet.`
    case 'unsettled':
      return `${who} already ordered this ${when}, and its reserve may still land. Ask again in two minutes to hear where it got to.`
    case 'ended':
      return `${who} booked this ${when}, and the reserve has been released since.${receipt}`
  }
}

/** The one step to buy it again on purpose, which only a person's word takes. */
export const anotherSentence = (p: Pick<EarlierPurchase, 'purchaseId'>): string =>
  `Nothing new was bought. If your person wants another one as well, ask again with another set to ${p.purchaseId}.`

/**
 * The same ask was made already, so nothing was sent, signed or reserved. The message reads as an
 * answer, since a retry that finds its purchase went as it should.
 */
export class AlreadyBought extends Error {
  readonly earlier: EarlierPurchase

  constructor(earlier: EarlierPurchase, now: bigint) {
    super(`${earlierSentence(earlier, now)} ${anotherSentence(earlier)}`)
    this.name = 'AlreadyBought'
    this.earlier = earlier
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
      'Avow approved the reserve for this order and it may still land on the lock, so nothing new was sent. Ask again in two minutes to hear where it got to.',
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
  commitmentId: Hex
  expiresAt: bigint
  match: PurchaseMatch
  order: IntentOrder | null
  /** The seller can accept only before this, so past it a lock that holds nothing never will. */
  acceptBy: bigint | null
  receipt: IntentReceipt | null
}

/** What a call asks for, as far as it's known before anything is chosen. */
type Asked = PurchaseAsk | { words: string; quantity: number }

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
    commitmentId: v.commitmentId,
    expiresAt: BigInt(v.expiresAt),
    match: by === 'id' ? { by } : { by: 'ask', after: isPurchaseId(after) ? after : null },
    order:
      order && typeof order.orderId === 'string' && order.kind !== undefined
        ? { kind: order.kind === 'thread' ? 'thread' : 'service', orderId: order.orderId }
        : null,
    acceptBy: isSeconds(v.acceptBy) ? BigInt(v.acceptBy) : null,
    receipt: readReceipt(v.receipt),
  }
}

/** What an attempt is, as the path that buys hands it over before anything is sent. */
export interface Attempt {
  ask: PurchaseAsk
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
  /** Whether an order this folder sent can still be funded, read from Avow. */
  orderLive(order: IntentOrder): Promise<boolean>
  now(): bigint
  screenUrl?: string
}

export type IntentDesk = ReturnType<typeof intentDesk>

/** The states in which an order can still be funded, or is. */
const LIVE_ORDERS: ReadonlySet<string> = new Set([
  'requested',
  'quoted',
  'reserved',
  'accepted',
  'open',
  'agreed',
])

/** Reads from Avow whether an order of either kind can still be funded. One it never took can't. */
export const orderLiveAt =
  ({ asAgent, domain, now }: Pick<IntentDeskDeps, 'asAgent' | 'domain' | 'now'>) =>
  async ({ kind, orderId }: IntentOrder): Promise<boolean> => {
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
      if (error instanceof AvowApiError && error.status === 404) return false
      throw error
    }
  }

export function intentDesk(deps: IntentDeskDeps) {
  const { store, domain } = deps

  async function kept(): Promise<KeptIntent[]> {
    const text = await store.read('intents')
    if (!text) return []
    const json = readJson(text, 'intents')
    const since = deps.now() - KEPT_FOR
    return (Array.isArray(json.intents) ? json.intents : []).flatMap((v) => {
      const intent = readIntent(v)
      return intent && intent.openedAt > since ? [intent] : []
    })
  }
  const change = (to: (intents: KeptIntent[]) => KeptIntent[]) =>
    inTurn(store, async () => write(store, 'intents', { intents: to(await kept()) }))
  const update = (commitmentId: Hex, to: (i: KeptIntent) => KeptIntent) =>
    change((all) => all.map((i) => (i.commitmentId === commitmentId.toLowerCase() ? to(i) : i)))
  const drop = (purchaseId: string) =>
    change((all) => all.filter((i) => i.purchaseId !== purchaseId))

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
    )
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

  /** How a reserve on the lock stands, or null for one the seller can no longer accept. */
  async function onLock(backing: LockedBacking): Promise<EarlierState | null> {
    if (backing.state === 'released') return 'ended'
    if (backing.state !== 'reserved') return 'booked'
    return (await deps.finalizedTime()) < backing.acceptBy ? 'awaiting_seller' : null
  }

  /**
   * Where a purchase Avow told of stands, by the lock first. Null when nothing of it can stand,
   * which the lock shows before Avow has settled it.
   */
  async function fromAvow(
    p: PurchaseStanding,
    mine: KeptIntent | null,
  ): Promise<EarlierPurchase | null> {
    if (p.stage.at === 'over') return null
    const { stage } = p
    const approved = stage.at === 'approved' ? stage : null
    const subject = approved?.subject ?? null
    const known =
      mine?.commitmentId === p.commitmentId && mine.receipt
        ? mine.receipt
        : approved && subject
          ? { termsHash: approved.termsHash, subject, fundedIn: null }
          : null
    const backing = approved ? await deps.held(p.commitmentId) : null
    let state: EarlierState | null
    if (backing) state = await onLock(backing)
    else if (!approved) state = 'under_way'
    // Nothing on the lock at a finalized block past the approval's expiry means nothing ever will.
    else if ((await deps.finalizedTime()) < approved.expiry) state = 'unsettled'
    else state = (await deps.held(p.commitmentId)) ? 'awaiting_seller' : null
    if (!state) return null
    return {
      purchaseId: p.purchaseId,
      ask: p.ask,
      openedAt: p.openedAt,
      yours: p.yours,
      commitmentId: p.commitmentId,
      state,
      receipt: linkOf(p.commitmentId, known),
      order: mine?.commitmentId === p.commitmentId ? mine.order : null,
    }
  }

  /** Where a purchase this folder keeps stands: by the lock, then its order, then Avow's record. */
  async function fromFolder(i: KeptIntent): Promise<EarlierPurchase | null> {
    const as = (state: EarlierState): EarlierPurchase => ({
      purchaseId: i.purchaseId,
      ask: i.ask,
      openedAt: i.openedAt,
      yours: true,
      commitmentId: i.commitmentId,
      state,
      receipt: linkOf(i.commitmentId, i.receipt),
      order: i.order,
    })
    const backing = await deps.held(i.commitmentId)
    // What the lock holds is answered from the lock alone while Avow can't be reached.
    const read = await readAtAvow(i.purchaseId).catch((error: unknown) => {
      if (backing && !isDefinite(error)) return null
      throw error
    })
    const avow = read?.find((p) => p.commitmentId === i.commitmentId)
    // Avow knows of a late cancellation, which the lock doesn't show.
    if (avow?.stage.at === 'over') return null
    if (backing) {
      const state = await onLock(backing)
      return state && as(state)
    }
    if (avow && avow.stage.at !== 'waiting') return fromAvow(avow, i)
    if (i.order && (await deps.orderLive(i.order))) return as('under_way')
    // Avow approved nothing for it, and holds nothing back for an attempt that takes its place.
    if (read) return null
    // Without Avow's record, a reserve may be on its way until the seller could no longer accept it.
    const closes = i.acceptBy
    if (closes === null || i.receipt === null) return null
    return (await deps.finalizedTime()) < closes ? as('unsettled') : null
  }

  /** Whether a kept purchase is the same ask, within its hour. */
  const matches = (i: KeptIntent, ask: Asked) =>
    sameAs(i.ask, ask) && i.openedAt > deps.now() - PURCHASE_RETRY_WINDOW
  const sameAs = (a: PurchaseAsk, b: Asked) => {
    if ('item' in b) return samePurchaseAsk(a, b)
    const words = purchaseWordsKey(b.words, b.quantity)
    return words !== null && words === purchaseWordsKey(a.words, a.quantity)
  }

  /** The newest purchase the folder keeps that stands in the way of `ask`, or null. */
  async function inFolder(ask: Asked, after: string | null): Promise<EarlierPurchase | null> {
    const all = await kept()
    const from = after === null ? -1 : all.findIndex((i) => i.purchaseId === after)
    for (let n = all.length - 1; n > from; n--) {
      const i = all[n] as KeptIntent
      const sameCall = after !== null && i.match.by === 'ask' && i.match.after === after
      // Beside a purchase made elsewhere, only Avow knows which of these came after it.
      const older = after !== null && from === -1
      if (!sameCall && (older || !matches(i, ask))) continue
      const stands = await fromFolder(i)
      if (stands) return stands
      await drop(i.purchaseId)
    }
    return null
  }

  /** The purchase with this id, wherever it was made, or null for one nothing stands of. */
  async function named(
    purchaseId: string,
  ): Promise<{ known: boolean; at: EarlierPurchase | null }> {
    const mine = (await kept()).find((i) => i.purchaseId === purchaseId) ?? null
    if (mine) return { known: true, at: await fromFolder(mine) }
    const p = (await readAtAvow(purchaseId))?.[0]
    return p ? { known: true, at: await fromAvow(p, null) } : { known: false, at: null }
  }

  const already = (earlier: EarlierPurchase) => new AlreadyBought(earlier, deps.now())

  /**
   * Whether a purchase its caller named stops another attempt at it. One nothing was approved for
   * gives way, wherever it was started, unless this folder's own order still carries it.
   */
  const stops = (p: EarlierPurchase) => p.state !== 'under_way' || p.order !== null

  const checkedIds = ({ another, purchase }: BuyingIntent) => {
    for (const [name, id] of [
      ['another', another],
      ['purchase', purchase],
    ] as const) {
      if (id !== undefined && !isPurchaseId(id)) {
        throw new RangeError(`${name} is a purchase id, 32 hex characters an earlier answer gave.`)
      }
    }
    if (another !== undefined && purchase !== undefined) {
      throw new RangeError(
        'Give another to buy one more, or purchase to carry one on, and never both.',
      )
    }
  }

  /**
   * Throws `AlreadyBought` when the same thing was already bought or is on its way, before anything
   * is searched, asked for or signed, so a retry reads its purchase back even where the offer has
   * sold out since. A want is known by its words alone here, and `begin` holds the goods chosen to
   * the same rule.
   */
  async function before(want: Asked, intent: BuyingIntent) {
    checkedIds(intent)
    if (intent.purchase !== undefined) {
      const { at } = await named(intent.purchase)
      if (at && stops(at)) throw already(at)
      return
    }
    const after = intent.another ?? null
    const mine = await inFolder(want, after)
    if (mine) throw already(mine)
    const recent = await readAtAvow(null)
    if (!recent) return
    const until = after === null ? -1 : recent.findIndex((p) => p.purchaseId === after)
    const newer = until === -1 ? recent : recent.slice(0, until)
    const since = deps.now() - PURCHASE_RETRY_WINDOW
    for (const p of newer) {
      if (!sameAs(p.ask, want) || p.openedAt <= since) continue
      // An attempt this key left waiting elsewhere gives way when the new one opens.
      if (p.yours && p.stage.at === 'waiting') continue
      const stands = await fromAvow(p, null)
      if (stands) throw already(stands)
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
    const words = intent.words?.replaceAll('\0', '').slice(0, PURCHASE_WORDS_MAX) || null
    const ask: PurchaseAsk = { ...a.ask, words: a.ask.words ?? words }
    const own = carriesOn ?? intent.purchase
    if (own === undefined) {
      const mine = await inFolder(ask, intent.another ?? null)
      if (mine) throw already(mine)
    } else if (carriesOn === null) {
      const { at } = await named(own)
      if (at && stops(at)) throw already(at)
    }
    const earlierOwn = own && (await kept()).find((i) => i.purchaseId === own)
    const most = now + PURCHASE_ATTEMPT_MAX - 60n
    const attempt: KeptIntent = {
      purchaseId: own ?? newPurchaseId(),
      ask: earlierOwn ? earlierOwn.ask : ask,
      openedAt: earlierOwn ? earlierOwn.openedAt : now,
      commitmentId: a.commitmentId.toLowerCase() as Hex,
      expiresAt: a.expiresAt < most ? a.expiresAt : most,
      match: own === undefined ? { by: 'ask', after: intent.another ?? null } : { by: 'id' },
      order: a.order,
      acceptBy: a.acceptBy ?? null,
      receipt: null,
    }
    await change((all) => [...all.filter((i) => i.purchaseId !== attempt.purchaseId), attempt])
    return register(attempt)
  }

  /** Registers a kept attempt with Avow, and lets it go when an earlier purchase stops it. */
  async function register(i: KeptIntent): Promise<{ purchaseId: string; atAvow: boolean }> {
    const answer = await openAtAvow({
      purchaseId: i.purchaseId,
      commitmentId: i.commitmentId,
      ask: i.ask,
      expiresAt: i.expiresAt,
      match: i.match,
    }).catch(async (error: unknown) => {
      // An attempt Avow refused was never opened, and one with no answer may have been.
      if (isDefinite(error)) await drop(i.purchaseId)
      throw error
    })
    if (!answer) return { purchaseId: i.purchaseId, atAvow: false }
    const { purchase } = answer
    if (!answer.opened) {
      await drop(i.purchaseId)
      const stands = await fromAvow(purchase, null)
      throw already(
        stands ?? {
          ...purchase,
          // The lock shows nothing can come of it, and Avow opens a new one once it has read that too.
          state: 'unsettled',
          receipt: null,
          order: null,
        },
      )
    }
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

  /** Keeps what a receipt shows, before the reserve is asked for, so a run that stops can tell it. */
  const agreed = (
    commitmentId: Hex,
    r: { termsHash: Hex; subject: SectionDisclosure; acceptBy: bigint },
  ) =>
    update(commitmentId, (i) => ({
      ...i,
      acceptBy: r.acceptBy,
      receipt: {
        termsHash: r.termsHash,
        subject: r.subject,
        fundedIn: i.receipt?.fundedIn ?? null,
      },
    }))
  const funded = (commitmentId: Hex, fundedIn: Hex | null) =>
    update(commitmentId, (i) => (i.receipt ? { ...i, receipt: { ...i.receipt, fundedIn } } : i))
  /** Lets an attempt go once it ended with nothing booked, so the same ask starts afresh. */
  const over = async (commitmentId: Hex) => {
    const i = await of(commitmentId)
    if (i) await drop(i.purchaseId)
  }

  /**
   * Whether an approved reserve that isn't on the lock can never land: nothing is there at a
   * finalized block past its approval's expiry, or past `acceptBy` where Avow keeps no record.
   */
  async function neverLands(commitmentId: Hex, acceptBy: bigint): Promise<boolean> {
    const i = await of(commitmentId)
    const p = i && (await readAtAvow(i.purchaseId))?.find((r) => r.commitmentId === i.commitmentId)
    const closes = p?.stage.at === 'approved' ? p.stage.expiry : acceptBy
    return (await deps.finalizedTime()) >= closes && (await deps.held(commitmentId)) === null
  }

  /** The intent id of what this folder made, by its commitment's id or its order's, or null. */
  const idOf = async (made: string): Promise<string | null> => {
    const id = made.toLowerCase()
    const i = (await kept()).find((k) => k.commitmentId === id || k.order?.orderId === id)
    return i?.purchaseId ?? null
  }

  return { before, begin, resume, agreed, funded, over, neverLands, named, idOf }
}

const isDefinite = (error: unknown): boolean =>
  error instanceof Error && (error as { definite?: unknown }).definite === true
