import { heldRequests } from './held-bookings.js'
import { isRecord, readJson, type SandboxStore } from './store.js'

/** What an agent has under way, by the ids its store keeps. */
export interface OpenWork {
  /** The service orders it sent and hasn't seen end. */
  orders: string[]
  /** The threads it opened and hasn't seen end. */
  threads: string[]
  /** The requests about a booking whose seller holds the price, before any order went out for it. */
  asks: string[]
}

/** Reads what's under way from the store alone, so it asks Avow and the chain nothing. */
export async function openWork(store: SandboxStore): Promise<OpenWork> {
  const list = async (item: 'services' | 'threads', key: string) => {
    const text = await store.read(item)
    const kept = text ? readJson(text, item)[key] : []
    return (Array.isArray(kept) ? kept : []).filter(isRecord)
  }
  const ids = (kept: Record<string, unknown>[]) =>
    kept.flatMap((r) => (typeof r.orderId === 'string' ? [r.orderId] : []))
  const [buying, threads] = [await list('services', 'buying'), await list('threads', 'threads')]
  // An order sent before its person was asked is one piece of work with the ask, not two.
  const sent = new Set(buying.map((r) => String(r.commitmentId).toLowerCase()))
  return {
    orders: ids(buying),
    threads: ids(threads),
    asks: (await heldRequests(store))
      .filter((b) => !b.ended && !sent.has(b.commitmentId.toLowerCase()))
      .map((b) => b.requestId),
  }
}
