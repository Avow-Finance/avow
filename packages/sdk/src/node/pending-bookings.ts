import { randomBytes } from 'node:crypto'
import {
  type GpuBookingRequest,
  PENDING_BOOKING_TTL,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  type ServiceBookingRequest,
  type ServiceOfferVersion,
  type ServiceTerms,
  type Terms,
} from '@avow-finance/spec'
import type { CheckedGpuQuote } from '../sandbox/agent.js'

/**
 * The bookings a card holds for the person's Confirm. Nothing here signs anything. A Confirm
 * reaches the server as a tool call any caller could make, so this store holds two things and no
 * more: a card books only the terms it showed, and at most once, within its time.
 */

/**
 * One quote as a card holds it, under any template: the terms the agent would sign, who would
 * accept them, and what the mandate check made of them. A check that couldn't price the terms has
 * no amounts.
 */
export interface CardQuote {
  supplier: string
  offer: string
  terms: Terms
  preflight:
    | { passes: true; needsAdministrator?: boolean }
    | { passes: false; code: ReasonCode; layer: RefusalLayer; amounts: RefusalAmounts | null }
}

/** A GPU booking's card: up to three quotes, each from a supplier's listing. */
export interface PendingGpu {
  kind: 'gpu'
  request: GpuBookingRequest
  quotes: CheckedGpuQuote[]
}

/**
 * A service order's card: the one quote its offer builds, with the moment it was built, so a
 * Confirm orders exactly those terms.
 */
export interface PendingService {
  kind: 'service'
  request: ServiceBookingRequest
  offer: ServiceOfferVersion
  builtAt: bigint
  quotes: [CardQuote & { terms: ServiceTerms }]
}

/** What a card holds once it's made, with its id and its time. */
export type PendingBooking = (PendingGpu | PendingService) & {
  id: string
  zone: string
  /** When the card was made, in unix seconds, which says whether free cancellation has ended. */
  madeAt: bigint
  /** When the Confirm stops standing, in unix seconds. */
  expiresAt: bigint
}

/** What claiming a card for a Confirm gives. */
export type Claim =
  | { kind: 'gone' }
  /** The card shows several options and the call picked none of them. The card stays. */
  | { kind: 'needs_choice'; pending: PendingBooking }
  | {
      kind: 'gpu'
      pending: PendingBooking & PendingGpu
      choice: number
      quote: CheckedGpuQuote
    }
  | {
      kind: 'service'
      pending: PendingBooking & PendingService
      choice: 1
      quote: PendingService['quotes'][0]
    }

/**
 * The cards waiting for a Confirm, each for at most `PENDING_BOOKING_TTL` and never past the first
 * quote's listing. A Confirm claims one, which takes it out in the same step it reads it, so two
 * Confirms at once book it at most once.
 */
export function pendingBookings(clock: () => bigint) {
  const held = new Map<string, PendingBooking>()
  const sweep = () => {
    const now = clock()
    for (const [id, p] of held) if (p.expiresAt <= now) held.delete(id)
  }
  return {
    hold(p: (PendingGpu | PendingService) & { zone: string }): PendingBooking {
      sweep()
      const now = clock()
      // A GPU quote lapses with its listing. A service order is built when the card is, and its
      // order has to go out while it still leaves the seller time to quote and accept.
      const lapses =
        p.kind === 'gpu'
          ? p.quotes.reduce((a, q) => (q.expiry < a ? q.expiry : a), now + PENDING_BOOKING_TTL)
          : p.builtAt + PENDING_BOOKING_TTL
      const pending = {
        ...p,
        id: `bk_${randomBytes(6).toString('hex')}`,
        madeAt: now,
        expiresAt: lapses,
      }
      held.set(pending.id, pending)
      return pending
    },

    /**
     * Reads a card and takes it out in one step, with the option picked: the only option when the
     * card shows one and the call named none. A choice the card doesn't show leaves it in place.
     */
    claim(id: string, choice: number | null): Claim {
      sweep()
      const p = held.get(id)
      if (!p) return { kind: 'gone' }
      const picked = choice ?? (p.quotes.length === 1 ? 1 : null)
      if (p.kind === 'service') {
        if (picked !== 1) return { kind: 'needs_choice', pending: p }
        held.delete(id)
        return { kind: 'service', pending: p, choice: 1, quote: p.quotes[0] }
      }
      const quote = picked === null ? undefined : p.quotes[picked - 1]
      if (picked === null || !quote) return { kind: 'needs_choice', pending: p }
      held.delete(id)
      return { kind: 'gpu', pending: p, choice: picked, quote }
    },

    /**
     * Puts back a card claimed for a Confirm that was refused before anything was signed, so it
     * stands until it lapses, and says whether it did. A card that lapsed while the Confirm ran
     * stays gone.
     */
    restore(p: PendingBooking): boolean {
      if (p.expiresAt <= clock()) return false
      held.set(p.id, p)
      return true
    },
  }
}
