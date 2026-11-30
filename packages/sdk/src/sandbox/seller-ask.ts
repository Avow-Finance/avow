import {
  isApprovalRequestId,
  type SellerMandateTerms,
  sellerMandateTermsJson,
} from '@avow-finance/spec'
import { readJson, type SandboxStore, write } from './store.js'

/**
 * The agent's own ask for a seller's mandate, as its folder keeps it. A mandate's terms are a
 * person's to set, so the folder keeps the terms the person gave, and with them the request Avow
 * took them as. A selling call that finds no mandate reads this before anything else: an ask
 * already made is read again and never made twice, and a folder that kept none has nothing to
 * ask with.
 */
export interface KeptSellAsk {
  terms: SellerMandateTerms
  /** The request Avow took the terms as, or null while no answer to the ask has come back. */
  requestId: string | null
  /**
   * The orders that waited on this business when the ask was made, by id. Once the mandate is
   * signed, each is held to it under its own id, so the folder's record of that order is what
   * keeps it from being sold twice, and one that lapsed meanwhile is said to have.
   */
  orders: readonly string[]
}

/** The ask the folder keeps, or null when it keeps none or one it can't read. */
export async function loadSellAsk(store: SandboxStore): Promise<KeptSellAsk | null> {
  const text = await store.read('seller-ask')
  if (!text) return null
  const json = readJson(text, 'seller-ask')
  const terms = sellerMandateTermsJson.safeParse(json.terms)
  if (!terms.success) return null
  const { requestId } = json
  if (requestId !== null && (typeof requestId !== 'string' || !isApprovalRequestId(requestId))) {
    return null
  }
  const orders = Array.isArray(json.orders) ? json.orders.filter((o) => typeof o === 'string') : []
  return { terms: terms.data, requestId, orders }
}

/** Keeps an ask in the folder, in place of any it kept before. */
export const keepSellAsk = (store: SandboxStore, ask: KeptSellAsk) =>
  write(store, 'seller-ask', { ...ask })

/** Keeps no ask, as once Avow refused the one the folder kept. */
export const dropSellAsk = (store: SandboxStore) => write(store, 'seller-ask', {})
