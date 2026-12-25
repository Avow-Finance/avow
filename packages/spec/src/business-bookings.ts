import type { Address, Hex } from 'viem'
import { z } from 'zod'
import { AGENT_LABEL_MAX } from './agent-connect.js'
import { address, businessIdJson, bytes32, u64 } from './json-fields.js'
import type { SectionDisclosure } from './terms.js'
import { isPlainText } from './text.js'
import { type Parsed, parseSectionDisclosure } from './wire.js'

/**
 * The bookings every agent of a business made, as Avow lists them to one of those agents, so a
 * person can ask any of them what all of them committed the business to.
 *
 * The list says which bookings to look at, and the lock says where each stands. It holds no price,
 * no reason for a seller, no words of a want and none of another agent's limits, and it grants
 * nothing.
 */

/** The most bookings one answer lists, the one whose reserve comes back last first. */
export const BUSINESS_BOOKINGS_MAX = 100

/**
 * How long after its release date a booking stays on the list, in seconds. A charge a business
 * disputes can hold its reserve for 90 days past the last time it can be reported.
 */
export const BUSINESS_BOOKINGS_KEPT = 120n * 86_400n

/** One booking an agent of the business, or one of its workers, had a reserve approved for. */
export interface BusinessBooking {
  commitmentId: Hex
  termsHash: Hex
  /** The key Avow approved to fund it, which the lock records once the reserve lands. */
  fundedBy: Address
  /** The agent it counts under, which for a worker's booking is the agent that handed it out. */
  agent: {
    key: Address
    /** The name it asked for authority under, its own words, or null for one that gave none. */
    name: string | null
  }
  /** The business id of the seller. */
  supplier: string
  /** The lock takes the reserve only before this, in unix seconds. */
  approvalExpiry: bigint
  /**
   * What was bought, as a receipt shows it. Null for terms with nothing to show, and for a job,
   * whose subject carries the customer's own words for the work.
   */
  subject: SectionDisclosure | null
  /** When Avow recorded that the business cancelled it late, or null for no such record. */
  cancelledAt: bigint | null
}

export interface BusinessBookings {
  bookings: BusinessBooking[]
  /** Whether the business has more than the answer lists, so nothing can be totalled from it. */
  more: boolean
}

/** What an agent sends to read the list, which names nothing. */
export const businessBookingsReadJson = z.strictObject({})

const nameJson = z.string().refine((v) => isPlainText(v, AGENT_LABEL_MAX))

const listJson = z.strictObject({
  bookings: z
    .array(
      z.strictObject({
        commitmentId: bytes32,
        termsHash: bytes32,
        fundedBy: address,
        agent: z.strictObject({ key: address, name: nameJson.nullable() }),
        supplier: businessIdJson,
        approvalExpiry: u64,
        subject: z.unknown(),
        cancelledAt: u64.nullable(),
      }),
    )
    .max(BUSINESS_BOOKINGS_MAX),
  more: z.boolean(),
})

const INVALID = { ok: false, reason: 'message.invalid' } as const

/** Reads Avow's list. One booking that doesn't read, or is listed twice, refuses the whole list. */
export function parseBusinessBookings(json: unknown): Parsed<BusinessBookings> {
  const read = listJson.safeParse(json)
  if (!read.success) return INVALID
  const bookings: BusinessBooking[] = []
  for (const b of read.data.bookings) {
    if (bookings.some((o) => o.commitmentId === b.commitmentId)) return INVALID
    if (b.subject === null) {
      bookings.push({ ...b, subject: null })
      continue
    }
    const subject = parseSectionDisclosure(b.subject)
    if (!subject.ok || subject.value.section !== 'subject') return INVALID
    bookings.push({ ...b, subject: subject.value })
  }
  return { ok: true, value: { bookings, more: read.data.more } }
}
