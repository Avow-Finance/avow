import { stopLink } from '../sandbox/connect.js'
import type { WantReceipt } from '../sandbox/want.js'
import { bookedChat } from './booked-chat.js'
import { acceptanceAt } from './booked-report.js'
import { BUSINESS_NAME_WORDS, type Namer, sandboxBusiness } from './business-words.js'
import type { Telling } from './person-words.js'

/**
 * A funded order or thread for a chat, in the same lines `bookedChat` gives a want, so a person
 * reads the same report whether the agent booked by itself or they approved the booking first.
 */

/** What the agent's answers know of its businesses and its person's clock. */
export type OrderTelling = Telling & Pick<Namer, 'testName' | 'unread' | 'words'>

export function orderChat(o: {
  order: { status: string; reserve?: { acceptBy: bigint } }
  terms: WantReceipt
  /** The `#receipt=` link. */
  receipt: string
  supplier: string
  agentKey: `0x${string}`
  /** What the offer lists for this quantity, in micros. */
  listed: bigint
  told: OrderTelling
  /** What only the model hears, after the lines for its person. */
  rest: readonly string[]
}) {
  const { terms, receipt, supplier, told } = o
  const testBusiness = told.unread ? 'unknown' : told.testName(supplier) !== undefined
  const seller = testBusiness
    ? told.name(supplier)
    : `${sandboxBusiness(supplier)}, which no check has verified`
  const acceptance = acceptanceAt(o.order, told.now)
  const stop = stopLink(o.agentKey)
  return {
    text: bookedChat({
      head: { reserved: terms.reserve, seller, acceptance, receipt, stop },
      receipt: terms,
      testBusiness,
      want: null,
      listed: o.listed,
      now: told.now,
      offsetMinutes: told.offsetAt?.(told.now),
      // The lines already say how to read a quoted name.
      rest: [...o.rest, ...told.words().filter((w) => w !== BUSINESS_NAME_WORDS)],
    }),
    facts: { seller, acceptance, receipt, stop },
  }
}
