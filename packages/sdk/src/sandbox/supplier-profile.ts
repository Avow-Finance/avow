import {
  parseSupplierProfile,
  SANDBOX_PATHS,
  type SupplierProfile,
  shownBusinessName,
} from '@avow-finance/spec'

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

/**
 * The name a sandbox seller registered with Avow, as plain text, or null when Avow gives none. Avow
 * leaves it out for a business that only buys, and past a limit on how many names it gives a client
 * a minute. The name is that business's own words, so it only ever labels a business already chosen
 * by its id, and any failure reads as no name.
 */
export async function sandboxSupplierName(
  apiUrl: string,
  businessId: string,
  send: typeof fetch,
): Promise<string | null> {
  try {
    const answer = await send(`${apiUrl}${SANDBOX_PATHS.supplier(businessId)}`, {
      signal: AbortSignal.timeout(5_000),
    })
    if (!answer.ok) return null
    const profile = (await answer.json()) as Partial<Record<'businessId' | 'name', unknown>> | null
    const name = profile?.businessId === businessId ? profile.name : undefined
    return typeof name === 'string' ? shownBusinessName(name) || null : null
  } catch {
    return null
  }
}
