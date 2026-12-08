import {
  isJobOfferVersion,
  type JobOfferVersion,
  type JobTerms,
  jobTermsMatchOffer,
  type OfferVersion,
  offerIdOf,
  offerItemKey,
  offerItemOf,
  parseOfferVersion,
  SERVICE_ACCEPT_WITHIN,
  SERVICE_ORDER_CLOCK_SKEW,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { isSeconds } from './service-quoted.js'
import { isRecord, readJson, type SandboxStore } from './store.js'

/**
 * The offers a supplier published from its folder, a service's or a job's, as the `services` item
 * keeps them. The services and the mailbox both read them here, so neither depends on how the
 * other writes the file.
 */

/** What a services file that holds something it can't read throws. */
export const unreadableServices = () =>
  new Error("The sandbox's services file holds something it can't read.")

/** The published versions in a services file already read as JSON, oldest first. */
export function readPublished(json: Record<string, unknown>): OfferVersion[] {
  return (Array.isArray(json.published) ? json.published : []).map((v: unknown) => {
    const version = parseOfferVersion(v)
    if (!version.ok) throw unreadableServices()
    return version.value
  })
}

/**
 * A version this folder replaced with a newer one of the same item, and when. No new order is
 * quoted on it while it's replaced, but an order quoted on it before it was replaced can still be
 * funded, and the seller accepts that order on it.
 */
export interface Replaced {
  version: OfferVersion
  replacedAt: bigint
}

/**
 * How long a replaced version is kept, which is as long as a quote made before the replacement can
 * still be accepted. A version is quoted only while it's published, on terms built no more than
 * `SERVICE_ORDER_CLOCK_SKEW` after the seller read the order, and the seller can accept those
 * terms for `SERVICE_ACCEPT_WITHIN` from their build moment and no longer. The second skew covers
 * an order read just before the version was replaced and signed just after.
 */
export const REPLACED_KEPT_FOR = SERVICE_ACCEPT_WITHIN + 2n * SERVICE_ORDER_CLOCK_SKEW

/**
 * The replaced versions in a services file already read as JSON, oldest first, without those
 * replaced more than `REPLACED_KEPT_FOR` before `now`.
 */
export function readReplaced(json: Record<string, unknown>, now: bigint): Replaced[] {
  return (Array.isArray(json.replaced) ? json.replaced : []).flatMap((r: unknown): Replaced[] => {
    if (!isRecord(r) || !isSeconds(r.replacedAt)) throw unreadableServices()
    const version = parseOfferVersion(r.version)
    if (!version.ok) throw unreadableServices()
    const replacedAt = BigInt(r.replacedAt)
    return replacedAt > now - REPLACED_KEPT_FOR ? [{ version: version.value, replacedAt }] : []
  })
}

/** What a services file keeps of a supplier's offers. */
export interface KeptOffers {
  published: OfferVersion[]
  replaced: Replaced[]
}

/**
 * The offers kept once `version` is published at `now`. It becomes its item's one current version,
 * and the version it takes the place of is kept as replaced. A version published again is current
 * and no longer counts as replaced.
 */
export function publishedAfter(k: KeptOffers, version: OfferVersion, now: bigint): KeptOffers {
  const item = offerItemKey(version)
  const id = offerIdOf(version)
  const was = k.published.find((v) => offerItemKey(v) === item && offerIdOf(v) !== id)
  return {
    published: [...k.published.filter((v) => offerItemKey(v) !== item), version],
    replaced: [...k.replaced, ...(was ? [{ version: was, replacedAt: now }] : [])].filter(
      (r) => offerIdOf(r.version) !== id,
    ),
  }
}

/**
 * The offers kept once the version with this id is withdrawn. Withdrawing an item's current
 * version withdraws the versions it replaced too, so no order on any version of the item is
 * accepted after it. A replaced version can be withdrawn by itself.
 */
export function withdrawnAfter(k: KeptOffers, id: Hex): KeptOffers {
  const named = id.toLowerCase()
  const current = k.published.find((v) => offerIdOf(v) === named)
  const item = current ? offerItemKey(current) : null
  return {
    published: k.published.filter((v) => v !== current),
    replaced: k.replaced.filter(
      (r) => offerIdOf(r.version) !== named && offerItemKey(r.version) !== item,
    ),
  }
}

/**
 * The versions a funded order can be accepted on, which are the ones published here and the ones
 * replaced here within `REPLACED_KEPT_FOR`, since a quote made before the replacement may name one. A version
 * this folder withdrew, or never published, is in neither.
 */
export const acceptableOffers = (k: KeptOffers): OfferVersion[] => [
  ...k.published,
  ...k.replaced.map((r) => r.version),
]

/** The versions this folder published and hasn't withdrawn, oldest first. */
export async function publishedOffers(store: SandboxStore): Promise<OfferVersion[]> {
  const text = await store.read('services')
  return text ? readPublished(readJson(text, 'services')) : []
}

/**
 * The job offer a job order is sold under, by the current version this folder published for the
 * order's kind of work, checked at `now`. A job's terms name no offer, so an order for a kind of
 * work with no job offer published here is answered null and sold as any job is, which includes a
 * kind whose offer was withdrawn. One for a kind with an offer published has to be exactly the job
 * that version builds, from a moment no more than `SERVICE_ORDER_CLOCK_SKEW` ahead of `now`, as a
 * service order's is, or this throws and nothing is quoted. So an order built from a version
 * replaced here, or dated ahead to escape a later price, is never quoted.
 */
export function jobOfferFor(
  terms: JobTerms,
  published: readonly OfferVersion[],
  now: bigint,
): JobOfferVersion | null {
  const kind = terms.subject.work.kind
  const version = published.filter(isJobOfferVersion).find((v) => offerItemOf(v).name === kind)
  if (!version) return null
  if (!jobTermsMatchOffer(terms, version)) {
    throw new Error(
      `The order's terms aren't the job this business's current offer of ${kind} builds, so nothing was quoted.`,
    )
  }
  if (terms.subject.startsAt - version.rules.startAfter > now + SERVICE_ORDER_CLOCK_SKEW) {
    throw new Error(
      "The order's terms are dated ahead of this business's clock, so nothing was quoted.",
    )
  }
  return version
}
