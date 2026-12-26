import {
  formatUsd,
  isJobOfferVersion,
  type OfferVersion,
  quotedText,
  type ServiceOfferVersion,
} from '@avow-finance/spec'
import { floorOf } from '../sandbox/seller-bargain.js'
import type { SandboxServices } from '../sandbox/services.js'
import { amount, MOST } from './services.js'

/**
 * Setting the price a selling agent accepts in a bargain, which guided setup and `listen` both take.
 * It's optional. Left out, the agent picks a price of its own between the lowest and the listed one.
 */

/** What the setting does, wherever a person is asked for it. */
export const ACCEPT_AT_DOES =
  "The price a unit your agent accepts when a buyer bargains. It takes that much or more and never goes under it. This is optional. Left out, your agent picks a price of its own between your lowest and your listed one. No buyer is told it's your limit, though one that bargains to the end meets it as your agent's last counter-offer"

/** The word that goes back to the agent's own pick. */
export const NO_ACCEPT_AT = 'none'

/** An accept-at price as typed: micros, null for `none`, or why it doesn't read. */
export function readAcceptAt(v: unknown): { value: bigint | null } | { error: string } {
  const typed = typeof v === 'string' ? v.trim() : v
  if (typed === NO_ACCEPT_AT) return { value: null }
  const n = amount(
    typeof typed === 'string' && /^\d+(\.\d+)?$/.test(typed) ? Number(typed) : typed,
    MOST.dollars,
    0.000001,
    null,
  )
  return n === null || n === 0
    ? { error: 'Give the accept-at price in dollars a unit, such as 1.80, or none.' }
    : { value: BigInt(Math.round(n * 1_000_000)) }
}

/** Why a price is outside the lowest and the listed one, or null when it's between them. */
export function acceptAtProblem(
  price: bigint,
  floor: bigint | null,
  listed: bigint,
): string | null {
  if (price > listed) {
    return `The accept-at price can't be over your listed ${formatUsd(listed)}.`
  }
  return floor !== null && price < floor
    ? "The accept-at price can't be under the lowest price you gave your agent."
    : null
}

/** What a person hears once it's set, or once the agent goes back to its own pick. */
export const acceptAtSaid = (item: string, price: bigint | null): string =>
  price === null
    ? `Your agent picks its own accept-at price for ${quotedText(item)}, between your lowest and your listed one.`
    : `Your agent accepts ${formatUsd(price)} or more a unit for ${quotedText(item)}. That stays in this agent's own folder and goes to no buyer.`

const opensPrice = (v: OfferVersion): v is ServiceOfferVersion =>
  !isJobOfferVersion(v) && v.negotiation?.open.includes('unitPrice') === true

/**
 * Sets the accept-at price of the one offer this folder opens the price of, held to the lowest
 * price in the seller's mandate in force and to the listed one, or says why nothing was set. With
 * no mandate yet the bargaining rule holds it to the lowest price once one is signed.
 */
export async function setAcceptAt(
  services: Pick<SandboxServices, 'published' | 'sellerStanding' | 'setAcceptAt'>,
  given: unknown,
): Promise<{ said: string } | { stop: string }> {
  const read = readAcceptAt(given)
  if ('error' in read) return { stop: read.error }
  const [offer, ...others] = (await services.published()).filter(opensPrice)
  if (!offer) {
    return {
      stop: 'No offer this folder publishes opens its price to bargaining, so there is no accept-at price to set.',
    }
  }
  if (others.length > 0) {
    return {
      stop: 'This folder publishes more than one offer that opens its price, and an accept-at price is for one. Set each from code, with setAcceptAt on sandboxServices.',
    }
  }
  if (read.value !== null) {
    const standing = await services.sellerStanding()
    const mandate = standing.state === 'in_force' ? standing.chain.current.signed.message : null
    if (mandate && !mandate.negotiable.includes('unitPrice')) {
      return { stop: "Your seller's mandate keeps the price fixed, so no accept-at price was set." }
    }
    const problem = acceptAtProblem(
      read.value,
      mandate ? floorOf(offer, mandate) : null,
      offer.unitPrice,
    )
    if (problem) return { stop: `${problem} Nothing was set.` }
  }
  await services.setAcceptAt(offer.item.name, read.value)
  return { said: acceptAtSaid(offer.item.name, read.value) }
}
