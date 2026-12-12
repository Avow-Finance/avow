import { isJobOfferVersion, type ServiceOfferVersion } from '@avow-finance/spec'
import { readPublished } from './published-offers.js'
import { DAY } from './seller-mandate.js'
import { holdsPlace, readQuoted } from './service-quoted.js'
import { readJson, type SandboxStore } from './store.js'

/**
 * What a selling agent's folder says about its service sales, for an owner who left their agent
 * selling and comes back: what sold and at what price, how much of each offer's day is committed,
 * and what they have to deliver by when. It reads the services file alone, so it sends nothing,
 * signs nothing and needs no listener running. The folder keeps a quote for a day, and an accepted
 * one until it's delivered, so a report reaches back a day at most for anything already delivered.
 *
 * Amounts are micros of USD and times unix seconds.
 */

/** Where a sale stands. */
export type SoldState =
  /** The seller accepted the funded order on the buyer's lock, so the commitment exists. */
  | 'accepted'
  /** The seller quoted, and the order can still be funded and accepted. */
  | 'quoted'
  /** The seller quoted and the order can no longer be accepted, so nothing is committed. */
  | 'lapsed'

/** One sale the folder quoted. */
export interface ReportedSale {
  orderId: string
  item: string
  /** When the seller quoted it. */
  at: bigint
  units: number
  /** The whole price agreed, in micros. */
  price: bigint
  /** The price of one unit, rounded down to the micro. */
  unitPrice: bigint
  /** The unit price the offer published for the item now lists, or null for one it no longer does. */
  listedUnitPrice: bigint | null
  state: SoldState
  deliverBy: bigint
}

/** How much of one published offer's day is taken. */
export interface OfferLoad {
  item: string
  listedUnitPrice: bigint
  dailyCapacity: number
  /** Orders accepted within the last day, each a commitment that holds a place. */
  committed: number
  /** Quotes that can still be funded and accepted, each holding a place until they can't. */
  held: number
}

/** A commitment the business has to deliver, soonest first. */
export interface Due {
  orderId: string
  item: string
  units: number
  price: bigint
  deliverBy: bigint
}

export interface SalesReport {
  /** The time the sales are reported from. */
  since: bigint
  /** True when `since` is further back than the folder keeps every quote. */
  reachesPastKept: boolean
  /** Every sale quoted since then, oldest first. */
  sales: ReportedSale[]
  /** Each service offer the folder publishes, in the order it published them. */
  offers: OfferLoad[]
  /** Every accepted commitment not yet due, whenever it was sold, soonest first. */
  due: Due[]
}

const byTime =
  <T>(of: (t: T) => bigint) =>
  (a: T, b: T) =>
    of(a) < of(b) ? -1 : of(a) > of(b) ? 1 : 0

/**
 * The report at `now`, of the sales quoted at or after `since`, which defaults to a day before
 * `now`. A quote kept from before the agent counted sales names no price, so it's left out.
 */
export async function salesReport(
  store: SandboxStore,
  now: bigint,
  since: bigint = now - DAY,
): Promise<SalesReport> {
  const text = await store.read('services')
  const json = text ? readJson(text, 'services') : {}
  const quoted = readQuoted(json, now)
  const services = readPublished(json).filter(
    (v): v is ServiceOfferVersion => !isJobOfferVersion(v),
  )
  const listed = new Map(services.map((v) => [v.item.name, v.unitPrice]))
  const sales = quoted
    .flatMap((q): ReportedSale[] =>
      q.sale && q.at >= since
        ? [
            {
              orderId: q.orderId,
              item: q.item,
              at: q.at,
              units: q.sale.units,
              price: q.sale.price,
              unitPrice: q.sale.units > 0 ? q.sale.price / BigInt(q.sale.units) : q.sale.price,
              listedUnitPrice: listed.get(q.item) ?? null,
              state: q.accepted ? 'accepted' : q.until > now ? 'quoted' : 'lapsed',
              deliverBy: q.sale.deliverBy,
            },
          ]
        : [],
    )
    .sort(byTime((s) => s.at))
  const offers = services.map((v) => {
    const of = quoted.filter((q) => q.item === v.item.name)
    return {
      item: v.item.name,
      listedUnitPrice: v.unitPrice,
      dailyCapacity: v.rules.dailyCapacity,
      // Counted as the agent counts a place when it quotes, so the report and the agent agree.
      committed: of.filter((q) => q.accepted && holdsPlace(q, now)).length,
      held: of.filter((q) => !q.accepted && holdsPlace(q, now)).length,
    }
  })
  const due = quoted
    .flatMap((q): Due[] =>
      q.accepted && q.sale && q.sale.deliverBy > now
        ? [
            {
              orderId: q.orderId,
              item: q.item,
              units: q.sale.units,
              price: q.sale.price,
              deliverBy: q.sale.deliverBy,
            },
          ]
        : [],
    )
    .sort(byTime((d) => d.deliverBy))
  return { since, reachesPastKept: since < now - DAY, sales, offers, due }
}
