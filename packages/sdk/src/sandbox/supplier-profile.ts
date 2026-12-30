import {
  parseSupplierProfile,
  SANDBOX_PATHS,
  type SupplierProfile,
  shownBusinessName,
} from '@avow-finance/spec'
import { isRecord } from './store.js'

/**
 * A sandbox supplier's profile as Avow publishes it, or null when Avow answers that it has no
 * such supplier. It throws when Avow can't be asked or answers anything else, so a supplier Avow
 * doesn't know is never mistaken for one it couldn't be asked about.
 */
export async function sandboxSupplierProfile(
  apiUrl: string,
  businessId: string,
  send: typeof fetch,
): Promise<SupplierProfile | null> {
  const answer = await send(`${apiUrl}${SANDBOX_PATHS.supplier(businessId)}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (answer.status === 404) return null
  const profile = parseSupplierProfile(await answer.json().catch(() => null))
  if (!answer.ok || !profile.ok) {
    throw new Error(`Avow couldn't say whether it knows the supplier ${businessId}`)
  }
  return profile.value
}

/** How long an answer waits to read a supplier's name before it says the business ID alone. */
const NAME_WAIT_MS = 3_000

/**
 * The name Avow serves for a sandbox supplier beside its profile, as `shownBusinessName` writes it,
 * or null when it serves none or can't be read in time. The name is the business's own words, which
 * no check has verified, and it only labels the business ID an answer already holds.
 */
export async function sandboxSupplierName(
  apiUrl: string,
  businessId: string,
  send: typeof fetch,
): Promise<string | null> {
  try {
    const answer = await send(`${apiUrl}${SANDBOX_PATHS.supplier(businessId)}`, {
      signal: AbortSignal.timeout(NAME_WAIT_MS),
    })
    const json: unknown = answer.ok ? await answer.json() : null
    if (!isRecord(json) || json.businessId !== businessId || typeof json.name !== 'string') {
      return null
    }
    return shownBusinessName(json.name) || null
  } catch {
    return null
  }
}

/** Those names by business ID, with every supplier Avow serves no name for left out. */
export async function sandboxSupplierNames(
  apiUrl: string,
  businessIds: readonly string[],
  send: typeof fetch,
): Promise<ReadonlyMap<string, string>> {
  const read = await Promise.all(
    businessIds.map(async (id) => [id, await sandboxSupplierName(apiUrl, id, send)] as const),
  )
  return new Map(read.flatMap(([id, name]) => (name === null ? [] : [[id, name] as const])))
}
