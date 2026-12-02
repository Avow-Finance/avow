import {
  type ApprovalRequest,
  coversSale,
  isApprovalRequestId,
  type ReasonCode,
  SALE_APPROVAL_LASTS,
  type SaleContent,
  saleContentJson,
  saleRequestCovers,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { AvowApiError } from '../http.js'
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
 * The agent asks once for each buyer and item, as Avow keeps one ask waiting for each, and keeps
 * the order that met the rule open while its person decides. Once the request is approved, the
 * buyer's order of exactly that sale is quoted on it, once. When the request is declined or lapses
 * unused, every order that waited on it is declined, and the buyer hears only what
 * `supplierDeclineReason` gives. Asking decides nothing: only the business's administrator does,
 * with their passkey.
 */

/**
 * One ask the folder keeps, for one buyer and item. The sale is the one the request names, which
 * the folder keeps before the ask is sent, so a restart finds it and asks nothing twice.
 */
export interface KeptSaleAsk {
  sale: SaleContent
  /** The request Avow took the ask as, or null while no answer to it has come back. */
  requestId: string | null
  /** The orders that waited on this ask, by id, each declined if the ask ends with no approval. */
  orders: readonly string[]
  /**
   * The order quoted on the approval, and when the administrator approved it, once one was. An
   * approval is good for one sale, so it's never used for a second order.
   */
  used: { orderId: string; approvedAt: bigint } | null
}

/** Avow keeps one ask to approve a sale waiting for each buyer and item, so the folder does too. */
const sameSubject = (a: SaleContent, b: SaleContent) =>
  a.buyer === b.buyer && a.offer.item.name === b.offer.item.name

const ORDER_ID = /^[0-9a-f]{32}$/

function readKept(v: unknown): KeptSaleAsk | null {
  if (!isRecord(v)) return null
  const sale = saleContentJson.safeParse(v.sale)
  if (!sale.success) return null
  const { requestId } = v
  if (requestId !== null && (typeof requestId !== 'string' || !isApprovalRequestId(requestId))) {
    return null
  }
  const orders = Array.isArray(v.orders)
    ? v.orders.filter((o): o is string => typeof o === 'string' && ORDER_ID.test(o))
    : []
  let used: KeptSaleAsk['used'] = null
  if (v.used !== null && v.used !== undefined) {
    if (!isRecord(v.used) || typeof v.used.orderId !== 'string') return null
    if (!isSeconds(v.used.approvedAt)) return null
    used = { orderId: v.used.orderId, approvedAt: BigInt(v.used.approvedAt) }
  }
  return { sale: sale.data as SaleContent, requestId, orders, used }
}

/** Every ask the folder keeps. One it can't read is dropped, and asked again when an order needs it. */
async function loadAll(store: SandboxStore): Promise<KeptSaleAsk[]> {
  const text = await store.read('sale-asks')
  if (!text) return []
  const json = readJson(text, 'sale-asks')
  return (Array.isArray(json.asks) ? json.asks : []).flatMap((a) => readKept(a) ?? [])
}

const find = async (store: SandboxStore, sale: SaleContent) =>
  (await loadAll(store)).find((k) => sameSubject(k.sale, sale)) ?? null

/** Keeps an ask in place of any for the same buyer and item. Call it inside the store's turn. */
async function put(store: SandboxStore, ask: KeptSaleAsk): Promise<void> {
  const others = (await loadAll(store)).filter((k) => !sameSubject(k.sale, ask.sale))
  await write(store, 'sale-asks', { asks: [...others, ask] })
}

/** Forgets the ask for this buyer and item. Call it inside the store's turn. */
async function drop(store: SandboxStore, sale: SaleContent): Promise<void> {
  const others = (await loadAll(store)).filter((k) => !sameSubject(k.sale, sale))
  await write(store, 'sale-asks', { asks: others })
}

/**
 * What became of an order the seller's mandate hands to a person, with no approval to quote it on.
 *
 * - `waiting`: it waits on a request a person decides. `asked` is that request with its link, or
 *   null where another agent of the business holds the ask for this buyer and item. `first` says
 *   whether this is the first time this order was found waiting, so its person is told once.
 * - `ended`: no approval will come for it, for the agent's own reason in `refusal`, so the order
 *   is declined.
 */
export type SaleWait =
  | { at: 'waiting'; asked: AskedChange | null; first: boolean }
  | { at: 'ended'; refusal: ReasonCode; asked: AskedChange | null }

/** The agent's own reason an ask ended with no approval, by where its request ended. */
function endedAs(request: ApprovalRequest): ReasonCode {
  if (request.status.state === 'expired') return 'approval_request.expired'
  if (request.status.state === 'stale') return 'approval_request.stale'
  return 'approval.human_required'
}

export interface SaleAsks {
  /**
   * The approved sale an order can be quoted on now, or null. The folder's ask for its buyer and
   * item has a request that is approved under `mandate`, within `SALE_APPROVAL_LASTS` of its
   * approval, for exactly this sale, and not used by another order. It reads the request from
   * Avow, so call it before the store's turn.
   */
  usable(
    sale: SaleContent,
    orderId: string,
    mandate: Hex,
    now: bigint,
  ): Promise<{ sale: SaleContent; approvedAt: bigint } | null>
  /**
   * Whether an approval read by `usable` is still unused by any other order, so this order can
   * take it. Call it inside the store's turn, before `use`.
   */
  unused(sale: SaleContent, orderId: string): Promise<boolean>
  /** Marks the approval used by this order. Call it inside the store's turn. */
  use(sale: SaleContent, orderId: string, approvedAt: bigint): Promise<void>
  /** The approved sale this order was quoted on, while the approval lasts, or null. */
  usedBy(orderId: string, now: bigint): Promise<SaleContent | null>
  /**
   * Asks for approval of this sale, or finds the ask already open for its buyer and item, and says
   * whether the order waits on it or the ask ended. An order that waited on an ask that was
   * declined or lapsed ends, and nothing asks again for it. A new order after an ask that ended,
   * or after one whose approval was used, asks again, under the limits Avow holds every ask to. A
   * refusal Avow gives to the ask, such as a cooldown after a decline or the day's asks spent,
   * ends the order with Avow's reason.
   */
  wait(sale: SaleContent, orderId: string): Promise<SaleWait>
}

export function saleAsks(store: SandboxStore, asking: RequestContext): SaleAsks {
  // An ask another agent of the business holds can't be read by this one, so the order it keeps
  // waiting is told once for each time this agent runs.
  const toldElsewhere = new Set<string>()

  async function usable(sale: SaleContent, orderId: string, mandate: Hex, now: bigint) {
    const kept = await find(store, sale)
    if (!kept?.requestId) return null
    if (kept.used && kept.used.orderId !== orderId) return null
    const { request } = await readOwnRequest(asking, kept.requestId)
    if (!saleRequestCovers(request, sale, mandate, now)) return null
    if (request.status.state !== 'approved') return null
    return { sale: request.terms as SaleContent, approvedAt: request.status.at }
  }

  async function unused(sale: SaleContent, orderId: string) {
    const kept = await find(store, sale)
    return kept !== null && (kept.used === null || kept.used.orderId === orderId)
  }

  async function use(sale: SaleContent, orderId: string, approvedAt: bigint) {
    const kept = await find(store, sale)
    if (!kept) throw new Error('The ask to approve this sale is no longer kept.')
    await put(store, {
      ...kept,
      orders: kept.orders.filter((o) => o !== orderId),
      used: { orderId, approvedAt },
    })
  }

  async function usedBy(orderId: string, now: bigint) {
    const kept = (await loadAll(store)).find((k) => k.used?.orderId === orderId)
    if (!kept?.used || now >= kept.used.approvedAt + SALE_APPROVAL_LASTS) return null
    return kept.sale
  }

  /** Adds an order to the ask it waits on, and says whether it was new to it. */
  const attach = (sale: SaleContent, orderId: string) =>
    inTurn(store, async () => {
      const kept = await find(store, sale)
      if (!kept || kept.orders.includes(orderId)) return false
      await put(store, { ...kept, orders: [...kept.orders, orderId] })
      return true
    })

  async function ask(
    sale: SaleContent,
    orders: readonly string[],
    first = true,
  ): Promise<SaleWait> {
    const orderId = orders.at(-1) as string
    // Kept before it's sent, so a restart knows what was asked even when no answer came back.
    await inTurn(store, () => put(store, { sale, requestId: null, orders, used: null }))
    let asked: AskedChange
    try {
      asked = await askForChange(asking, saleAsk(sale))
    } catch (error) {
      if (!(error instanceof AvowApiError) || !error.definite) throw error
      // Avow refused the ask outright, so it holds nothing, and the folder forgets it.
      await inTurn(store, () => drop(store, sale))
      if (error.reason === 'approval_request.already_waiting') {
        const told = toldElsewhere.has(orderId)
        toldElsewhere.add(orderId)
        return { at: 'waiting', asked: null, first: !told }
      }
      return { at: 'ended', refusal: error.reason ?? 'approval_request.unknown', asked: null }
    }
    const { request } = asked
    if (request.kind !== 'sale' || !coversSale(request.terms, sale)) {
      throw new Error("Avow's answer names another request than the sale asked about.")
    }
    await inTurn(store, () => put(store, { sale, requestId: request.id, orders, used: null }))
    return { at: 'waiting', asked, first }
  }

  async function wait(sale: SaleContent, orderId: string): Promise<SaleWait> {
    const kept = await find(store, sale)
    // An ask whose answer never came back is sent again as it was, and Avow answers with the
    // request it took, so it's never doubled. The order waits on it whatever sale it names.
    if (kept && kept.requestId === null) {
      const orders = [...kept.orders.filter((o) => o !== orderId), orderId]
      return ask(kept.sale, orders, !kept.orders.includes(orderId))
    }
    if (kept?.requestId) {
      const asked = await readOwnRequest(asking, kept.requestId)
      const { request } = asked
      const spent = kept.used !== null || request.status.state === 'active'
      if (!spent) {
        const state = request.status.state
        if (state === 'waiting' || state === 'approved') {
          return { at: 'waiting', asked, first: await attach(sale, orderId) }
        }
        // Declined, lapsed or stale. An order that waited on it ends, and nothing asks for it again.
        if (kept.orders.includes(orderId)) {
          return { at: 'ended', refusal: endedAs(request), asked }
        }
      }
    }
    // No ask yet, or one that ended or was used before this order came, so this is a new sale.
    return ask(sale, [orderId])
  }

  return { usable, unused, use, usedBy, wait }
}
