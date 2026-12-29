import type { Hex } from 'viem'
import { z } from 'zod'
import { businessIdJson, bytes32, u64 } from './json-fields.js'
import { termsPrice } from './price.js'
import { goodsOf, purchaseTextKey } from './purchase.js'
import { SERVICE_NAME_MAX } from './service.js'
import type { AnyTerms } from './terms.js'
import type { ChainedTerms, Mandate } from './types.js'
import type { Parsed } from './wire.js'

/**
 * When a mandate that asks a person before a booking asks about a small one too, since the business
 * bought the same thing a moment ago or its person just turned it down. Without it an agent told no
 * at $52.80 could book the same thing as two of $26.40 and nobody would hear.
 *
 * Two layers hold an agent to it, the SDK's check and Avow's API, and Avow alone keeps the record
 * both read. The lock and the keychain never read what's bought, and a supplier's verifier holds no
 * such record. It catches the same item from the same seller and no more: another seller, an offer
 * its seller renamed and an agent that waits out the hour each pass it, and the mandate's limit on
 * prices over a period is what caps those.
 */

/** How long a booking nobody was asked about counts toward the next of the same item, in seconds. */
export const SAME_ITEM_WINDOW = 3_600n

/** How long after a person turned an item down any booking of it is put to a person, in seconds. */
export const TURNED_DOWN_LASTS = 86_400n

/** Whether two bookings are for the same item from the same seller, as purchases compare an item. */
export const isSameItem = (
  a: { supplier: string; item: string },
  b: { supplier: string; item: string },
): boolean => a.supplier === b.supplier && purchaseTextKey(a.item) === purchaseTextKey(b.item)

/** Whether a mandate has a person approve any booking first. One that never asks still never does. */
export const asksAPerson = (m: Pick<Mandate, 'approvalRule' | 'approvalAbovePrice'>): boolean =>
  m.approvalRule.kind !== 'never' || m.approvalAbovePrice !== undefined

/** What Avow holds about one item from one seller, for one business. */
export interface SameItemLately {
  /**
   * The prices of what any agent of the business booked of it within `SAME_ITEM_WINDOW` with no
   * person asked, in micros. One a person approved doesn't count, nor one that never reached the lock.
   */
  unasked: bigint
  /**
   * When a person last turned a booking of it down within `TURNED_DOWN_LASTS`, in unix seconds, or
   * null. A later yes to the same item ends it, and so does a new mandate for the agent that asks.
   */
  turnedDownAt: bigint | null
}

/** Why the same item asks a person about a booking the mandate's amounts would let through. */
export type SameItemAsk =
  | {
      because: 'adds_up'
      /** The booking's price with what was booked unasked in the last hour, or null for an agent
       * that didn't book all of it, since what another agent bought isn't its to read. */
      total: bigint | null
      /** The price the mandate asks above. */
      above: bigint
    }
  | {
      because: 'turned_down'
      /** When, in unix seconds, or null for an agent that wasn't the one to ask. */
      at: bigint | null
    }

/** The same, for a caller that has no such record and says so, as a supplier's verifier does. */
export type SameItemRead = SameItemAsk | null | 'not_read'

/**
 * Whether the same item asks a person about a booking at `price`, and why. It reads every figure, so
 * `sameItemAskFor` is what an agent may hear of the answer.
 */
export function sameItemAsk(
  m: Pick<Mandate, 'approvalRule' | 'approvalAbovePrice'>,
  price: bigint,
  { unasked, turnedDownAt }: SameItemLately,
): SameItemAsk | null {
  if (!asksAPerson(m)) return null
  if (turnedDownAt !== null) return { because: 'turned_down', at: turnedDownAt }
  const above = m.approvalAbovePrice
  if (above === undefined || unasked === 0n || unasked + price <= above) return null
  return { because: 'adds_up', total: unasked + price, above }
}

/** What an agent hears of why, with the figure or the time only where all of it was its own. */
export function sameItemAskFor(ask: SameItemAsk | null, allItsOwn: boolean): SameItemAsk | null {
  if (ask === null || allItsOwn) return ask
  return ask.because === 'adds_up' ? { ...ask, total: null } : { ...ask, at: null }
}

/** What an agent sends to read whether the same item asks its person, before it signs anything. */
export interface SameItemQuery {
  supplier: string
  item: string
  /** The whole booking's price, in micros. */
  price: bigint
  /** The booking's own commitment, which Avow may have approved already, or null before it has one. */
  excluding: Hex | null
}

/** The query for a booking, or null for terms that name no item. */
export function sameItemQueryOf(
  supplier: string,
  terms: AnyTerms | ChainedTerms,
  excluding: Hex | null,
): SameItemQuery | null {
  const goods = goodsOf(supplier, terms)
  return goods && { supplier, item: goods.item, price: termsPrice(terms), excluding }
}

/** What Avow answers: the mandate it read the rule from, and why it asks, or null when it doesn't. */
export interface SameItemAnswer {
  mandateHash: Hex
  asks: SameItemAsk | null
}

const queryJson = z.strictObject({
  supplier: businessIdJson,
  item: z.string().min(1).max(SERVICE_NAME_MAX),
  price: u64,
  excluding: bytes32.nullable(),
})
const answerJson = z.strictObject({
  mandateHash: bytes32,
  asks: z
    .discriminatedUnion('because', [
      z.strictObject({ because: z.literal('adds_up'), total: u64.nullable(), above: u64 }),
      z.strictObject({ because: z.literal('turned_down'), at: u64.nullable() }),
    ])
    .nullable(),
})

const reading =
  <T>(schema: z.ZodType<unknown>) =>
  (json: unknown): Parsed<T> => {
    const read = schema.safeParse(json)
    return read.success
      ? { ok: true, value: read.data as T }
      : { ok: false, reason: 'message.invalid' }
  }

export const parseSameItemQuery = reading<SameItemQuery>(queryJson)
export const parseSameItemAnswer = reading<SameItemAnswer>(answerJson)
