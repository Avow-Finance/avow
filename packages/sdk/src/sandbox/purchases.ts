import { isOrderId, isPurchaseId } from '@avow-finance/spec'
import type { Hex } from 'viem'
import { isSeconds } from './service-quoted.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * A purchase is one service a buyer's agent is buying: its first order, and each order it sent
 * again for the same units of the same offer version because the supplier hadn't answered.
 *
 * An order lasts ten minutes, since its terms count from the moment it was built and the supplier
 * accepts within 15 minutes of that. A supplier can take longer to answer, whatever the reason,
 * so the buyer can send the same order again, a new order it signs, for an hour from its first.
 * It sends again only once the order before lapsed with no quote, withdraws that one first and
 * keeps the new order before it lets go of the old, all while it holds the folder's sending line,
 * so with Avow's refusal to quote a lapsed or withdrawn order, at most one order of a purchase from
 * one folder is funded. The folder keeps each purchase, so the hour runs from the first order for
 * every run or call from that folder.
 */

/** How long after its first order was built a purchase can be sent again, in seconds. */
export const PURCHASE_WINDOW = 3600n

/** The least time left in a purchase's hour worth sending it again for, in seconds. */
export const RESEND_LEAST = 60n

export interface Purchase {
  /** The first order's id, which names the purchase. */
  first: string
  /** When the first order's terms were built, in unix seconds. The hour runs from here. */
  firstBuiltAt: bigint
  /** The offer version ordered, by its id. */
  offer: Hex
  quantity: number
  /**
   * Whether the first order was built at a moment it was given, as a card a person confirmed is.
   * Its deadlines are the ones that person saw, so it's never sent again.
   */
  fixed: boolean
  /** Every order sent for it, oldest first. The last is the one that stands. */
  orders: readonly string[]
  /** Its intent id, which every order of it is registered under, or null for one kept before those. */
  intent: string | null
}

/**
 * Until when a purchase can be sent again at `now`, or null when it can't: one built at a moment
 * it was given, or one with less than `RESEND_LEAST` of its hour left.
 */
export function orderAgainBefore(
  p: Pick<Purchase, 'fixed' | 'firstBuiltAt'>,
  now: bigint,
): bigint | null {
  if (p.fixed) return null
  const until = p.firstBuiltAt + PURCHASE_WINDOW
  return now + RESEND_LEAST <= until ? until : null
}

const BYTES32 = /^0x[0-9a-f]{64}$/

function readPurchase(v: unknown): Purchase | null {
  if (!isRecord(v) || typeof v.first !== 'string' || !isOrderId(v.first)) return null
  if (!isSeconds(v.firstBuiltAt) || typeof v.offer !== 'string' || !BYTES32.test(v.offer)) {
    return null
  }
  if (!Number.isSafeInteger(v.quantity) || typeof v.fixed !== 'boolean') return null
  const orders = Array.isArray(v.orders) ? v.orders : []
  if (!orders.every((o): o is string => typeof o === 'string' && isOrderId(o))) return null
  if (orders[0] !== v.first) return null
  return {
    first: v.first,
    firstBuiltAt: BigInt(v.firstBuiltAt),
    offer: v.offer as Hex,
    quantity: v.quantity as number,
    fixed: v.fixed,
    orders,
    intent: isPurchaseId(v.intent) ? v.intent : null,
  }
}

/**
 * The purchases a buyer's agent keeps in its folder. A change reads the file and writes it back,
 * so whoever calls `put` or `drop` holds the store's sending line, `whileSending`, which other
 * processes on the folder respect too.
 */
export interface Purchases {
  /** Every purchase whose hour hasn't ended at `now`. One the folder can't read is dropped. */
  all(now: bigint): Promise<Purchase[]>
  /** The purchase an order belongs to, while its hour lasts, or null. */
  of(orderId: string, now: bigint): Promise<Purchase | null>
  /** Keeps a purchase in place of the one with its first order, or beside the others. In a turn. */
  put(purchase: Purchase, now: bigint): Promise<void>
  /** Forgets a purchase, once it was funded, answered or given up. In a turn. */
  drop(first: string, now: bigint): Promise<void>
}

export function purchases(store: SandboxStore): Purchases {
  async function all(now: bigint): Promise<Purchase[]> {
    const text = await store.read('purchases')
    if (!text) return []
    const json = readJson(text, 'purchases')
    return (Array.isArray(json.purchases) ? json.purchases : []).flatMap((v) => {
      const p = readPurchase(v)
      return p && now < p.firstBuiltAt + PURCHASE_WINDOW ? [p] : []
    })
  }
  const save = (kept: Purchase[]) =>
    write(store, 'purchases', {
      purchases: kept.map((p) => ({ ...p, firstBuiltAt: `${p.firstBuiltAt}` })),
    })
  return {
    all,
    of: async (orderId, now) => (await all(now)).find((p) => p.orders.includes(orderId)) ?? null,
    put: (purchase, now) =>
      inTurn(store, async () => {
        const others = (await all(now)).filter((p) => p.first !== purchase.first)
        await save([...others, purchase])
      }),
    drop: (first, now) =>
      inTurn(store, async () => save((await all(now)).filter((p) => p.first !== first))),
  }
}
