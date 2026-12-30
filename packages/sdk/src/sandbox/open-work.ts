import type { Hex } from 'viem'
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

/** The orders and threads the store keeps unfinished, as it holds them. */
async function keptOrders(store: SandboxStore) {
  const list = async (item: 'services' | 'threads', key: string) => {
    const text = await store.read(item)
    const kept = text ? readJson(text, item)[key] : []
    return (Array.isArray(kept) ? kept : []).filter(isRecord)
  }
  return { buying: await list('services', 'buying'), threads: await list('threads', 'threads') }
}

/**
 * The order or thread that went out for a commitment and hasn't been seen to end, by the id
 * `withdraw_order` takes, or null when the store keeps none. It reads the store alone.
 */
export async function openOrderFor(store: SandboxStore, commitmentId: Hex): Promise<string | null> {
  const { buying, threads } = await keptOrders(store)
  const its = (id: unknown) => String(id).toLowerCase() === commitmentId.toLowerCase()
  const found =
    buying.find((r) => its(r.commitmentId)) ??
    threads.find(
      (r) => isRecord(r.proposal) && isRecord(r.proposal.move) && its(r.proposal.move.commitmentId),
    )
  return typeof found?.orderId === 'string' ? found.orderId : null
}

/** Reads what's under way from the store alone, so it asks Avow and the chain nothing. */
export async function openWork(store: SandboxStore): Promise<OpenWork> {
  const ids = (kept: Record<string, unknown>[]) =>
    kept.flatMap((r) => (typeof r.orderId === 'string' ? [r.orderId] : []))
  const { buying, threads } = await keptOrders(store)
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
