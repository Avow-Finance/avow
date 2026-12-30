import { isSellerOnlyMandate } from '@avow-finance/spec'
import type { AgentItem } from './store.js'

/** What an agent that only sells hears when it's asked to buy, whichever call it made. */
export const ONLY_SELLS =
  "This agent only sells, and its key can't pay for anything, so nothing was sent. To buy, your person connects a second agent under a name of its own. No request to change this one's limits lifts that."

/**
 * Whether a folder's agent was connected to sell and to buy nothing. It reads the mandate its key was
 * put on with, which Avow never lets anything but the same mandate replace.
 */
export const onlySells = (item: Pick<AgentItem, 'mandate' | 'business'>): boolean =>
  isSellerOnlyMandate(item.mandate.message, item.business.token)

/** Raised before anything is read or sent when an agent that only sells is asked to buy. */
export class AgentOnlySells extends Error {
  readonly code = 'mandate.action_not_permitted'
  constructor() {
    super(ONLY_SELLS)
    this.name = 'AgentOnlySells'
  }
}
