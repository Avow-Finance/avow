import {
  APPROVAL_LIFETIMES,
  APPROVAL_STATES,
  type ApprovalRequest,
  type ApprovalState,
  coversSale,
  isApprovalFinal,
  isApprovalRequestId,
  type ReasonCode,
  SALE_APPROVAL_LASTS,
  type SaleContent,
  saleContentJson,
  saleRequestCovers,
} from '@avow-finance/spec'
import { type Hex, toHex } from 'viem'
import { AvowApiError } from '../http.js'
import { approvalRequestLink } from './connect.js'
import {
  type AskedChange,
  askForChange,
  type RequestContext,
  readOwnRequest,
  saleAsk,
} from './requests.js'
import { isSeconds } from './service-quoted.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * A selling agent's asks to approve one sale, where its seller's mandate hands a sale to a person.
 * Avow keeps one ask waiting for each buyer and item, so the agent asks once for each, by its
 * signing key, and keeps the order that met the rule open while its person decides. Once a request
 * is approved, the buyer's order of exactly that sale is quoted on it, once. When the request is
 * declined or lapses unused, every order that waited on it is declined, and the buyer hears only
 * what `supplierDeclineReason` gives. Asking decides nothing: only the business's administrator
 * does, with their passkey.
 */

/**
 * One ask the folder keeps. A buyer and item can have several, since an approved one no longer
 * holds the waiting place and a new sale is asked about beside it, and each is kept until no
 * approval it carries can be used or accepted on.
 */
export interface KeptSaleAsk {
  /** The folder's own name for the ask, which stands before Avow answers with a request id. */
  key: string
  sale: SaleContent
  /** The request Avow took the ask as, or null while no answer to it has come back. */
  requestId: string | null
  /** Where the request stood when it was last read, or null before it was read. */
  state: ApprovalState | null
  /** When the ask was made, in unix seconds by the agent's clock. */
  askedAt: bigint
  /** The orders that wait on this ask, by id, each declined if the ask ends with no approval. */
  orders: readonly string[]
  /**
   * The orders quoted on the approval, and when the administrator approved it. Avow lets one sale
   * use an approval, so a second order is quoted on it only while Avow still reads it approved,
   * as after a quote that never reached Avow. Each order quoted on it is accepted on it.
   */
  used: { orders: readonly string[]; approvedAt: bigint } | null
}

/** The longest an ask can matter: waiting for a decision, then an approval lasting its day. */
const KEPT_FOR = APPROVAL_LIFETIMES.sale + SALE_APPROVAL_LASTS

/**
 * Whether a kept ask can still matter at `now`. One whose approval an order used is kept until
 * that approval's day is over, by when Avow approved it, so each order quoted on it is accepted on
 * it. Any other is kept for as long as it could still wait or be approved and used.
 */
const stillMatters = (k: KeptSaleAsk, now: bigint) =>
  k.used ? now < k.used.approvedAt + SALE_APPROVAL_LASTS : now < k.askedAt + KEPT_FOR

/** A state the folder kept, or null for anything that isn't one a request can be in. */
const stateOf = (v: unknown): ApprovalState | null =>
  (APPROVAL_STATES as readonly unknown[]).includes(v) ? (v as ApprovalState) : null

/**
 * Avow keeps one ask to approve a sale waiting for each buyer and item, and the folder keeps them
 * apart by the signing key too, so an approval asked under an earlier key holds no order now.
 */
const sameSubject = (a: SaleContent, b: SaleContent) =>
  a.signingKey === b.signingKey && a.buyer === b.buyer && a.offer.item.name === b.offer.item.name

const ORDER_ID = /^[0-9a-f]{32}$/
const orderIds = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((o): o is string => typeof o === 'string' && ORDER_ID.test(o)) : []

function readKept(v: unknown): KeptSaleAsk | null {
  if (!isRecord(v) || typeof v.key !== 'string' || !isSeconds(v.askedAt)) return null
  const sale = saleContentJson.safeParse(v.sale)
  if (!sale.success) return null
  const { requestId, state } = v
  if (requestId !== null && (typeof requestId !== 'string' || !isApprovalRequestId(requestId))) {
    return null
  }
  let used: KeptSaleAsk['used'] = null
  if (v.used !== null && v.used !== undefined) {
    if (!isRecord(v.used) || !isSeconds(v.used.approvedAt)) return null
    used = { orders: orderIds(v.used.orders), approvedAt: BigInt(v.used.approvedAt) }
  }
  return {
    key: v.key,
    sale: sale.data as SaleContent,
    requestId,
    state: stateOf(state),
    askedAt: BigInt(v.askedAt),
    orders: orderIds(v.orders),
    used,
  }
}

/**
 * What became of an order the seller's mandate hands to a person, with no approval to quote it on.
 *
 * - `waiting`: it waits on a request a person decides. `asked` is that request when this agent
 *   can read it, and `link` opens it for the person, or is null where Avow named no request.
 *   `first` says whether this is the first time this order was found waiting, so its person is
 *   told once. `askedNow` says whether this call sent the request that waits, so a page for it
 *   opens only for the call that made it.
 * - `ended`: no approval will come for it, for the agent's own reason in `refusal`, so the order
 *   is declined.
 */
export type SaleWait =
  /** This call sent the request, so it always has one to read and a link for it. */
  | { at: 'waiting'; asked: AskedChange; link: string; first: boolean; askedNow: true }
  | {
      at: 'waiting'
      asked: AskedChange | null
      link: string | null
      first: boolean
      askedNow: false
    }
  | { at: 'ended'; refusal: ReasonCode; asked: AskedChange | null }

/** The agent's own reason an ask ended with no approval, by where its request ended. */
function endedAs(request: ApprovalRequest): ReasonCode {
  if (request.status.state === 'expired') return 'approval_request.expired'
  if (request.status.state === 'stale') return 'approval_request.stale'
  return 'approval.human_required'
}

/** An approval an order can be quoted on, with what the folder saw of its use when it was read. */
export interface UsableApproval {
  key: string
  sale: SaleContent
  approvedAt: bigint
  /** The orders quoted on it when it was read, which `use` checks are still the only ones. */
  seen: readonly string[]
}

export interface SaleAsks {
  /**
   * An approved sale an order can be quoted on now, or null. A request the folder asked for this
   * buyer and item is approved under `mandate` for exactly this sale, Avow still reads it approved,
   * and it lasts past both `now` and a second before `acceptBy`, the sale's acceptance deadline,
   * as Avow requires before it lets a quote use it. It reads requests from Avow, so call it
   * before the store's turn.
   */
  usable(
    sale: SaleContent,
    orderId: string,
    r: { mandate: Hex; acceptBy: bigint },
  ): Promise<UsableApproval | null>
  /**
   * Marks the approval used by this order, when no other order took it since it was read, and
   * says whether it did. Call it inside the store's turn.
   */
  use(approval: UsableApproval, orderId: string): Promise<boolean>
  /**
   * Whether the approval read by `usable` is still the one to take, with no order quoted on it
   * since. Call it inside the store's turn, before `use`.
   */
  untaken(approval: UsableApproval): Promise<boolean>
  /** The approved sale this order was quoted on, while the approval lasts, or null. */
  usedBy(orderId: string): Promise<SaleContent | null>
  /**
   * Asks for approval of this sale, or finds the ask already waiting for its buyer and item, and
   * says whether the order waits on it or the ask ended. An order that waited on an ask that was
   * declined or lapsed ends, and nothing asks again for it. An order no waiting ask covers, as
   * after an approval of another sale or one already used, asks anew, under the limits Avow holds
   * every ask to. A refusal Avow gives to the ask, such as a cooldown after a decline or the day's
   * asks spent, ends the order with Avow's reason.
   */
  wait(sale: SaleContent, orderId: string): Promise<SaleWait>
}

/** How long an ask another agent of the business holds is left alone before asking again. */
const ELSEWHERE_FOR = 60n

export function saleAsks(
  store: SandboxStore,
  asking: RequestContext,
  clock: () => bigint,
): SaleAsks {
  /** Every ask the folder keeps that can still matter. One it can't read is dropped. */
  async function loadAll(): Promise<KeptSaleAsk[]> {
    const text = await store.read('sale-asks')
    if (!text) return []
    const json = readJson(text, 'sale-asks')
    const now = clock()
    return (Array.isArray(json.asks) ? json.asks : []).flatMap((a) => {
      const kept = readKept(a)
      return kept && stillMatters(kept, now) ? [kept] : []
    })
  }

  /** Keeps each ask given in place of the one with its key, or beside the others. In a turn. */
  async function put(...asks: KeptSaleAsk[]): Promise<void> {
    const keys = new Set(asks.map((a) => a.key))
    const others = (await loadAll()).filter((k) => !keys.has(k.key))
    await write(store, 'sale-asks', { asks: [...others, ...asks] })
  }

  /** Forgets one ask. In a turn. */
  async function drop(key: string): Promise<void> {
    const others = (await loadAll()).filter((k) => k.key !== key)
    await write(store, 'sale-asks', { asks: others })
  }

  /** Changes one ask as it stands when its turn comes, if it's still kept. */
  const change = (key: string, to: (k: KeptSaleAsk) => KeptSaleAsk) =>
    inTurn(store, async () => {
      const kept = (await loadAll()).find((k) => k.key === key)
      if (kept) await put(to(kept))
    })

  const subjectOf = async (sale: SaleContent) =>
    (await loadAll()).filter((k) => sameSubject(k.sale, sale))

  /** Reads a kept ask's request, and keeps where it stood. */
  async function read(kept: KeptSaleAsk & { requestId: string }): Promise<AskedChange> {
    const asked = await readOwnRequest(asking, kept.requestId)
    const state = asked.request.status.state
    if (state !== kept.state) await change(kept.key, (k) => ({ ...k, state }))
    return asked
  }

  async function usable(sale: SaleContent, orderId: string, r: { mandate: Hex; acceptBy: bigint }) {
    const now = clock()
    // Avow lets a quote use an approval only when it lasts until a second before the sale's
    // acceptance deadline, so the buyer's reserve approval can still pass on it.
    const lastsPast = r.acceptBy - 1n > now ? r.acceptBy - 1n : now
    const candidates = (await subjectOf(sale))
      .filter(
        (k): k is KeptSaleAsk & { requestId: string } =>
          k.requestId !== null &&
          coversSale(k.sale, sale) &&
          (k.state === null || !isApprovalFinal(k.state)),
      )
      // One this order was quoted on first, then the oldest asked.
      .sort(
        (a, b) =>
          Number(isUsedBy(b, orderId)) - Number(isUsedBy(a, orderId)) ||
          (a.askedAt < b.askedAt ? -1 : a.askedAt > b.askedAt ? 1 : 0),
      )
    for (const kept of candidates) {
      const { request } = await read(kept)
      if (request.status.state !== 'approved') continue
      if (!saleRequestCovers(request, sale, r.mandate, now)) continue
      if (request.status.at + SALE_APPROVAL_LASTS <= lastsPast) continue
      return {
        key: kept.key,
        sale: request.terms as SaleContent,
        approvedAt: request.status.at,
        seen: kept.used?.orders ?? [],
      }
    }
    return null
  }

  const isUsedBy = (k: KeptSaleAsk, orderId: string) => k.used?.orders.includes(orderId) ?? false

  async function untaken(approval: UsableApproval) {
    const kept = (await loadAll()).find((k) => k.key === approval.key)
    const now = kept?.used?.orders ?? []
    return (
      kept !== undefined &&
      now.length === approval.seen.length &&
      now.every((o, i) => o === approval.seen[i])
    )
  }

  async function use(approval: UsableApproval, orderId: string) {
    if (!(await untaken(approval))) return false
    const kept = (await loadAll()).find((k) => k.key === approval.key) as KeptSaleAsk
    const orders = kept.used?.orders ?? []
    await put({
      ...kept,
      orders: kept.orders.filter((o) => o !== orderId),
      used: {
        orders: orders.includes(orderId) ? orders : [...orders, orderId],
        approvedAt: approval.approvedAt,
      },
    })
    return true
  }

  async function usedBy(orderId: string) {
    const now = clock()
    const kept = (await loadAll()).find(
      (k) => k.used && isUsedBy(k, orderId) && now < k.used.approvedAt + SALE_APPROVAL_LASTS,
    )
    return kept?.sale ?? null
  }

  /** Adds an order to the ask it waits on, and says whether it was new to it. */
  const attach = (key: string, orderId: string) =>
    inTurn(store, async () => {
      const kept = (await loadAll()).find((k) => k.key === key)
      if (!kept || kept.orders.includes(orderId)) return false
      await put({ ...kept, orders: [...kept.orders, orderId] })
      return true
    })

  /** Takes an order off an ask it no longer waits on. */
  const detach = (key: string, orderId: string) =>
    change(key, (k) => ({ ...k, orders: k.orders.filter((o) => o !== orderId) }))

  // An ask another agent of the business holds can't be read by this one. The order waits on it
  // with its link, and this agent asks again only after a while, to learn whether it still waits.
  const elsewhere = new Map<string, { link: string | null; until: bigint }>()
  const told = new Set<string>()
  const elsewhereKey = (s: SaleContent) => `${s.signingKey} ${s.buyer} ${s.offer.item.name}`
  const waitsElsewhere = (sale: SaleContent, orderId: string): SaleWait | null => {
    const held = elsewhere.get(elsewhereKey(sale))
    if (!held || clock() >= held.until) return null
    const first = !told.has(orderId)
    told.add(orderId)
    return { at: 'waiting', asked: null, link: held.link, first, askedNow: false }
  }

  async function ask(kept: KeptSaleAsk, orderId: string, first: boolean): Promise<SaleWait> {
    // Kept before it's sent, so a restart knows what was asked even when no answer came back.
    await inTurn(store, () => put(kept))
    let asked: AskedChange
    try {
      asked = await askForChange(asking, saleAsk(kept.sale))
    } catch (error) {
      if (!(error instanceof AvowApiError) || !error.definite) throw error
      // Avow refused the ask outright, so it holds nothing under it, and the folder forgets it.
      await inTurn(store, () => drop(kept.key))
      if (error.reason === 'approval_request.already_waiting') {
        return found(kept, error.waitingRequest, orderId)
      }
      return { at: 'ended', refusal: error.reason ?? 'approval_request.unknown', asked: null }
    }
    const { request } = asked
    if (request.kind !== 'sale' || !coversSale(request.terms, kept.sale)) {
      throw new Error("Avow's answer names another request than the sale asked about.")
    }
    const state = request.status.state
    await inTurn(store, () => put({ ...kept, requestId: request.id, state }))
    return { at: 'waiting', asked, link: asked.link, first, askedNow: true }
  }

  /**
   * The order waits on the request Avow says already waits for this buyer and item. One this agent
   * asked, whose answer the folder lost, is kept again and read. One another agent asked is left
   * to its link.
   */
  async function found(kept: KeptSaleAsk, id: string | null, orderId: string): Promise<SaleWait> {
    if (id) {
      const mine = await readOwnRequest(asking, id).catch(() => null)
      if (mine?.request.kind === 'sale') {
        const sale = mine.request.terms as SaleContent
        const state = mine.request.status.state
        await inTurn(store, () => put({ ...kept, sale, requestId: id, state }))
        return { at: 'waiting', asked: mine, link: mine.link, first: true, askedNow: false }
      }
    }
    const link = id ? approvalRequestLink(id) : null
    elsewhere.set(elsewhereKey(kept.sale), { link, until: clock() + ELSEWHERE_FOR })
    return waitsElsewhere(kept.sale, orderId) as SaleWait
  }

  const newAsk = (sale: SaleContent, orderId: string): KeptSaleAsk => ({
    key: toHex(crypto.getRandomValues(new Uint8Array(8))).slice(2),
    sale,
    requestId: null,
    state: null,
    askedAt: clock(),
    orders: [orderId],
    used: null,
  })

  async function wait(sale: SaleContent, orderId: string): Promise<SaleWait> {
    const asks = await subjectOf(sale)
    // The ask this order already waits on, if any, says first whether it can still be approved.
    const mine = asks.find((k) => k.orders.includes(orderId))
    if (mine?.requestId === null) return ask(mine, orderId, false)
    if (mine?.requestId) {
      const asked = await read({ ...mine, requestId: mine.requestId })
      const { request } = asked
      const state = request.status.state
      if (state === 'waiting') {
        return { at: 'waiting', asked, link: asked.link, first: false, askedNow: false }
      }
      // Declined, lapsed or stale. The order ends, and nothing asks for it again.
      if (state === 'declined' || state === 'expired' || state === 'stale') {
        return { at: 'ended', refusal: endedAs(request), asked }
      }
      // Approved for another sale, or used already. It no longer holds the waiting place, so the
      // order asks about its own sale.
      await detach(mine.key, orderId)
    }
    // An ask that waits for this buyer and item holds the order. Avow keeps one waiting place, so
    // nothing more is asked while it waits.
    for (const kept of asks) {
      if (kept === mine || (kept.state !== null && kept.state !== 'waiting')) continue
      if (kept.requestId === null) {
        return ask({ ...kept, orders: [...kept.orders, orderId] }, orderId, true)
      }
      const asked = await read({ ...kept, requestId: kept.requestId })
      if (asked.request.status.state !== 'waiting') continue
      return {
        at: 'waiting',
        asked,
        link: asked.link,
        first: await attach(kept.key, orderId),
        askedNow: false,
      }
    }
    return waitsElsewhere(sale, orderId) ?? ask(newAsk(sale, orderId), orderId, true)
  }

  return { usable, use, untaken, usedBy, wait }
}
