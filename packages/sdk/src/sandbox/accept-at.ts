import { inTurn, readJson, type SandboxStore, write } from './store.js'

/**
 * The accept-at price a seller's person chose for an item, kept in `.avow` beside the agent's own
 * records. It's the lowest unit price the selling agent takes in a bargain, and it goes to nobody:
 * no listing, request, mandate or answer to a buyer carries it. The bargaining rule uses
 * it only above the lowest price in the seller's mandate and never over the listed one, so it widens
 * nothing.
 */

interface KeptPrice {
  item: string
  /** In micros, as a decimal string. */
  acceptAt: string
}

const isKeptPrice = (p: unknown): p is KeptPrice => {
  const { item, acceptAt } = (p ?? {}) as Partial<Record<keyof KeptPrice, unknown>>
  return typeof item === 'string' && typeof acceptAt === 'string' && /^[1-9]\d*$/.test(acceptAt)
}

async function keptPrices(store: SandboxStore): Promise<KeptPrice[]> {
  const text = await store.read('accept-at')
  if (text === null) return []
  const { prices } = readJson(text, 'accept-at')
  // A price that can't be read must never pass for none, which would sell on another one.
  if (!Array.isArray(prices) || !prices.every(isKeptPrice)) {
    throw new Error(
      "The accept-at price kept in .avow can't be read, so the agent doesn't bargain. Set it again, or none.",
    )
  }
  return prices
}

/** Every accept-at price the folder keeps, in micros, each with the item it was set for. */
export const keptAcceptAts = async (
  store: SandboxStore,
): Promise<{ item: string; acceptAt: bigint }[]> =>
  (await keptPrices(store)).map((p) => ({ item: p.item, acceptAt: BigInt(p.acceptAt) }))

/** The accept-at price kept for an item, in micros, or none when its person set none. */
export async function keptAcceptAt(store: SandboxStore, item: string): Promise<bigint | undefined> {
  const found = (await keptPrices(store)).find((p) => p.item === item)
  return found && BigInt(found.acceptAt)
}

/** Keeps an item's accept-at price, or forgets it when `price` is null. */
export const keepAcceptAt = (
  store: SandboxStore,
  item: string,
  price: bigint | null,
): Promise<void> =>
  inTurn(store, async () => {
    // Setting one is how a file that can't be read is put right, so it starts afresh there.
    const others = (await keptPrices(store).catch(() => [])).filter((p) => p.item !== item)
    if (price === null && others.length === 0 && (await store.read('accept-at')) === null) return
    await write(store, 'accept-at', {
      prices: price === null ? others : [...others, { item, acceptAt: price.toString() }],
    })
  })
