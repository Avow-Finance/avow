import type { SandboxStore } from '../sandbox/store.js'
import {
  loadPendingWant,
  type PendingWant,
  setupOnItsWay,
  setupUnheard,
  tryAgainWords,
} from '../sandbox/want-setup.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * What an agent hears of a kept want whose setup Avow hasn't answered yet, or never did because the
 * app sending it closed. Until the folder hears it, the setup it reads is the one before, whose
 * end says nothing of this want.
 */

/** Whether a setup reads as over or as never started, so a newer one may be the folder's. */
export const readsAsOver = (at: string): boolean =>
  at === 'none' || at === 'saved' || at === 'ended' || at === 'failed'

/** The answer while a kept want's setup is on its way, with when to try again. */
export const onItsWayAnswer = (pending: PendingWant | null): ToolAnswer => ({
  text: `This want's setup is on its way to Avow, so nothing was withdrawn or booked. ${tryAgainWords(pending)}`,
  structured: { status: 'setup_on_its_way' },
  isError: false,
})

/** What a person or an agent hears once nobody waits for a kept want's setup any more. */
export const NEVER_HEARD =
  "This folder never heard Avow's answer to this want's setup, most likely because the app sending it closed. Nothing was booked."

/**
 * The answer once the folder no longer waits for a kept want's setup. The same want then hears from
 * Avow: the setup's own link when it's still open, and a fresh one otherwise.
 */
export const neverHeardAnswer = (): ToolAnswer => ({
  text: `${NEVER_HEARD} Call want again now with the same fields, business_name and country among them, to get the link for your person.`,
  structured: { status: 'setup_ended', reason: 'never_heard' },
  isError: false,
})

/**
 * What to answer in place of a setup that reads as over, or null when the folder keeps no want whose
 * setup it hasn't heard of.
 */
export async function unheardAnswer(store: SandboxStore): Promise<ToolAnswer | null> {
  const pending = await loadPendingWant(store)
  if (setupOnItsWay(store, pending)) return onItsWayAnswer(pending)
  return setupUnheard(store, pending) ? neverHeardAnswer() : null
}
