import type { ThreadBuyingDeps } from '../sandbox/thread-buying.js'

/** A desk that finds no earlier purchase, for a test about something else. */
export const noIntents: ThreadBuyingDeps['intents'] = {
  begin: async () => ({ purchaseId: '0'.repeat(32), atAvow: false }),
  resume: async () => {},
  accepted: async () => {},
  over: async () => {},
}
