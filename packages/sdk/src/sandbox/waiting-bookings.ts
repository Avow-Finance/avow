import {
  type AvowDomain,
  isApprovalRequestId,
  parseSignedAgreement,
  parseSupplierProfile,
  parseTerms,
} from '@avow-finance/spec'
import { type Hex, isHex } from 'viem'
import type { PreparedBooking } from '../agent.js'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * The bookings that wait on the administrator, kept in the agent's `.avow` folder under the id of
 * the request that asks about each, so the agent funds exactly the booking a person approved even
 * after a restart. Each holds the terms, the salt and the agreement both sides signed, and no key.
 */
export interface WaitingBooking {
  requestId: string
  prepared: PreparedBooking
}

/** One stored booking read back, or null when any part of it doesn't read. */
function readWaiting(json: unknown, domain: AvowDomain): WaitingBooking | null {
  if (!isRecord(json) || !isRecord(json.prepared)) return null
  const { requestId, prepared: p } = json
  if (typeof requestId !== 'string' || !isApprovalRequestId(requestId)) return null
  const supplier = parseSupplierProfile(p.supplier)
  const terms = parseTerms(p.terms)
  const agreement = parseSignedAgreement(p.agreement, {
    chainId: domain.chainId,
    lock: domain.verifyingContract,
  })
  if (!supplier.ok || !terms.ok || !agreement.ok) return null
  if (typeof p.category !== 'string' || typeof p.salt !== 'string' || !isHex(p.salt)) return null
  return {
    requestId,
    prepared: {
      supplier: supplier.value,
      category: p.category,
      terms: terms.value,
      salt: p.salt,
      agreement: agreement.value,
    },
  }
}

async function load(store: SandboxStore, domain: AvowDomain): Promise<WaitingBooking[]> {
  const text = await store.read('bookings')
  if (text === null) return []
  const { bookings } = readJson(text, 'bookings')
  if (!Array.isArray(bookings)) return []
  // A booking that doesn't read back can't be funded, so it's left out, never guessed at.
  return bookings.flatMap((b) => readWaiting(b, domain) ?? [])
}

/**
 * How long a booking is kept past its supplier's agreement, in seconds. Avow may have approved its
 * reserve before the agreement expired, and only what's kept here says whom to ask about it, so an
 * order that ends lets its own go, and a day clears the rest.
 */
const KEPT_PAST_AGREEMENT = 86_400n

/** Keeps a booking that waits on the administrator, dropping any long past its agreement. */
export function keepWaitingBooking(
  store: SandboxStore,
  domain: AvowDomain,
  booking: WaitingBooking,
  now: bigint,
): Promise<void> {
  return inTurn(store, async () => {
    const kept = (await load(store, domain)).filter(
      (b) =>
        b.requestId !== booking.requestId &&
        b.prepared.agreement.message.expiry + KEPT_PAST_AGREEMENT > now,
    )
    await write(store, 'bookings', { bookings: [...kept, booking] })
  })
}

/** The booking a request asks about, or null when the folder holds none for it. */
export async function waitingBooking(
  store: SandboxStore,
  domain: AvowDomain,
  requestId: string,
): Promise<PreparedBooking | null> {
  const found = (await load(store, domain)).find((b) => b.requestId === requestId)
  return found?.prepared ?? null
}

/** The request that asks about a commitment, or null when the folder keeps none for it. */
export async function requestForBooking(
  store: SandboxStore,
  domain: AvowDomain,
  commitmentId: Hex,
): Promise<string | null> {
  const id = commitmentId.toLowerCase()
  // The newest comes last, so an ask made again after a mandate changed is the one read.
  const found = (await load(store, domain)).findLast(
    (b) => b.prepared.agreement.message.commitmentId.toLowerCase() === id,
  )
  return found?.requestId ?? null
}

/** Drops the booking a request asks about, once Avow has been asked to fund it. */
export function dropWaitingBooking(
  store: SandboxStore,
  domain: AvowDomain,
  requestId: string,
): Promise<void> {
  return inTurn(store, async () => {
    const kept = (await load(store, domain)).filter((b) => b.requestId !== requestId)
    await write(store, 'bookings', { bookings: kept })
  })
}
