import { AvowApiError, routeAbsent } from '../http.js'

/**
 * Whether Avow's refusal says the sandbox lists no offers, which is a deployment that holds no
 * seller's mandates or one that doesn't serve the listing routes yet. Listing, reading listings and
 * searching all hear it the same way.
 */
export const listsNothing = (error: unknown): boolean =>
  routeAbsent(error) ||
  (error instanceof AvowApiError && error.definite && error.reason === 'offer.listing_unavailable')
