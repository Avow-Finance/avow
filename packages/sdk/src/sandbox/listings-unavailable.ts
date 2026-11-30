import { AvowApiError } from '../http.js'

/**
 * Whether Avow's refusal says the sandbox lists no offers, which is a deployment that holds no
 * seller's mandates or one that doesn't serve the listing routes yet. Listing, reading listings and
 * searching all hear it the same way.
 */
export const listsNothing = (error: unknown): boolean =>
  error instanceof AvowApiError &&
  error.definite &&
  (error.reason === 'offer.listing_unavailable' ||
    (error.status === 404 &&
      error.reason === 'request.invalid' &&
      /no such route/i.test(error.message)))
