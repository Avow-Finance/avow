/**
 * Every state a booking can be in, from the order to its end on the lock. Once the approval's
 * expiry passes with no reserve on the lock, or the acceptance deadline with no acceptance, no
 * commitment can ever be made, and the lock's finalized record shows which. A timeout or a missing
 * receipt proves neither.
 */
export const BOOKING_STATES = [
  /** Ordered or bargained over, with no reserve approved. */
  'ordered',
  /** Declined, withdrawn or lapsed before any reserve was approved. */
  'declined',
  /** Avow approved the reserve, and the lock doesn't hold it yet. */
  'approved',
  /** The approval expired and the lock holds nothing for it, so its reserve can never land. */
  'never_landed',
  /** The lock holds the reserve, and the supplier can still accept. */
  'reserved',
  /** The acceptance deadline passed with no acceptance, and the lock still holds the reserve. */
  'acceptance_missed',
  /** The lock gave the reserve back because the supplier never accepted. */
  'never_accepted',
  /** The business took the reserve back while the supplier could still accept. */
  'cancelled_unaccepted',
  /** The business took the reserve back once the acceptance deadline had passed with no acceptance. */
  'cancelled_after_deadline',
  /** The supplier's acceptance is on the lock, so the commitment is made. */
  'committed',
  /** The business cancelled the commitment free, in time. */
  'cancelled',
  /** The supplier reported a charge nobody has confirmed. */
  'charge_reported',
  /** A charge is confirmed, and the lock holds it until its contest window closes. */
  'charge_confirmed',
  /** The charge is disputed and waits for a ruling. */
  'disputed',
  /** The charge was paid to the supplier. */
  'charged',
  /** A dispute ended and the lock paid out what it held. */
  'resolved',
  /** The commitment ran to its end, and its reserve went back. */
  'released',
] as const
export type BookingState = (typeof BOOKING_STATES)[number]

/** What one booking counts toward each of the limits its agent is held to. */
export interface BookingCounts {
  /**
   * Toward the limit over a period, the agent's and that of every slice the booking was approved
   * under: its whole price, or nothing.
   */
  period: 'price' | 'nothing'
  /**
   * Toward the limit on reserves held at once, as the lock counts it: the whole reserve, what the
   * lock still holds of it, or nothing.
   */
  open: 'reserve' | 'held' | 'nothing'
  /**
   * Toward the same limit of every slice the booking was approved under, as Avow counts it. A slice
   * counts the reserve from its approval, and whole until the lock holds nothing more.
   */
  openInSlices: 'reserve' | 'nothing'
  /**
   * Toward the payment limit, such as the daily one, as Avow counts it beside the keychain, and
   * toward that of every slice: the whole reserve, or nothing.
   */
  payment: 'reserve' | 'nothing'
}

const NOTHING: BookingCounts = {
  period: 'nothing',
  open: 'nothing',
  openInSlices: 'nothing',
  payment: 'nothing',
}
/** A booking whose money is back or paid out, once a commitment was made. */
const ENDED: BookingCounts = {
  period: 'price',
  open: 'nothing',
  openInSlices: 'nothing',
  payment: 'reserve',
}
const HELD: BookingCounts = {
  period: 'price',
  open: 'reserve',
  openInSlices: 'reserve',
  payment: 'reserve',
}

const COUNTS: Record<BookingState, BookingCounts> = {
  ordered: NOTHING,
  declined: NOTHING,
  approved: { ...HELD, open: 'nothing' },
  never_landed: NOTHING,
  reserved: HELD,
  acceptance_missed: { ...HELD, period: 'nothing' },
  never_accepted: { ...ENDED, period: 'nothing' },
  cancelled_unaccepted: ENDED,
  cancelled_after_deadline: { ...ENDED, period: 'nothing' },
  committed: HELD,
  cancelled: ENDED,
  charge_reported: HELD,
  charge_confirmed: { ...HELD, open: 'held' },
  disputed: { ...HELD, open: 'held' },
  charged: ENDED,
  resolved: ENDED,
  released: ENDED,
}

/**
 * What a booking in this state counts toward each limit, the one table Avow's counts read. A
 * booking gives its price back to the limit over a period only when no commitment was ever made,
 * because its reserve never landed or its supplier never accepted. A commitment that was made and
 * then cancelled still counts. A payment limit gives a reserve back only when it never landed, since
 * the agent's key moved every other one.
 */
export const bookingCounts = (state: BookingState): BookingCounts => COUNTS[state]
