import {
  DEMO_SUPPLIER_NAME,
  type Parsed,
  parseTenderOffers,
  parseTestSellers,
  TENDER_OFFERS_KEY,
  type TenderOffer,
  type TestSeller,
} from '@avow-finance/spec'
import { deploymentOf, processFetch, readDeploymentFile } from './deployment.js'
import { SANDBOX_SCREEN_URL } from './session.js'
import type { SandboxSupplier } from './store.js'

/**
 * Avow's test sellers as the sandbox lists them, so an agent can order from one without knowing
 * its business ID. They read from the same deployment file the SDK takes Avow's API and factory
 * from, so the list is as trustworthy as the sandbox's own origin. Each is a labelled test
 * business, and nothing it sells is delivered or billed. What stops an order is the mandate the
 * business's person approved, which has to name the seller's business, as for any supplier.
 */
export type SandboxTestSellers =
  | {
      listed: true
      sellers: TestSeller[]
      /**
       * The versions the test sellers bid with on tenders, from the file's own key beside the
       * sellers, which only a want that asks for a tender reads. A file with none, or a list made
       * before them, reads as none, and a list the SDK can't read stays unread here, so a plain
       * want goes on without it and a tender refuses.
       */
      tenderOffers?: Parsed<TenderOffer[]>
    }
  /** The sandbox lists none, which a deployment does until it hosts its test sellers. */
  | { listed: false }

/** The business ids of the test sellers the sandbox lists, or none when it lists none. */
export const testSellerIds = (t: SandboxTestSellers): string[] =>
  t.listed ? t.sellers.map((s) => s.businessId) : []

export async function sandboxTestSellers(
  o: {
    screenUrl?: string
    fetch?: typeof fetch
    /** How old the read may be, for a caller that takes only the sellers' names from it. */
    maxAge?: number
  } = {},
): Promise<SandboxTestSellers> {
  return (await readTestSellers(o)).sellers
}

/**
 * Avow's own test businesses an agent can meet, by business id, each with the name it goes by
 * wherever it shows, which ends in "(test business)": the test sellers the sandbox lists, and its
 * demo GPU supplier where it's among the suppliers given, found by the adapter URL the deployment
 * names for it. Every other business is a sandbox business no check has verified, and none of them
 * is here.
 */
export async function sandboxTestBusinesses(
  o: { screenUrl?: string; fetch?: typeof fetch; suppliers?: readonly SandboxSupplier[] } = {},
): Promise<ReadonlyMap<string, string>> {
  const { supplierUrl, sellers } = await readTestSellers(o)
  const names = new Map<string, string>()
  for (const s of o.suppliers ?? []) {
    if (s.url === supplierUrl) names.set(s.id, DEMO_SUPPLIER_NAME)
  }
  if (sellers.listed) for (const s of sellers.sellers) names.set(s.businessId, s.name)
  return names
}

/**
 * How old a read of the test sellers may be, in milliseconds. The file lists what each one sells and
 * at what price, which can change at any time, so only the steps of one call share a read.
 */
const TEST_SELLERS_LAST_MS = 5_000

/** The test sellers the deployment file lists, with the demo GPU supplier's URL. */
async function readTestSellers(o: {
  screenUrl?: string
  fetch?: typeof fetch
  maxAge?: number
}): Promise<{ supplierUrl: string; sellers: SandboxTestSellers }> {
  const file = await readDeploymentFile(
    o.screenUrl ?? SANDBOX_SCREEN_URL,
    o.fetch ?? processFetch,
    o.maxAge ?? TEST_SELLERS_LAST_MS,
  )
  // The file has to describe a deployment the SDK would work against at all. That checks the
  // factory the same file names, and says nothing more about who wrote the list.
  const { supplierUrl } = deploymentOf(file)
  const list =
    typeof file.json === 'object' && file.json !== null && 'testSellers' in file.json
      ? file.json.testSellers
      : undefined
  if (list === undefined) return { supplierUrl, sellers: { listed: false } }
  const sellers = parseTestSellers(list)
  if (!sellers.ok) {
    throw new Error(
      `The SDK can't read the sandbox's list of test sellers at ${file.url}, so none is shown.`,
    )
  }
  const json = file.json as Record<string, unknown>
  const tenderOffers = parseTenderOffers(json[TENDER_OFFERS_KEY], sellers.value)
  return {
    supplierUrl,
    sellers:
      sellers.value.length > 0
        ? { listed: true, sellers: sellers.value, tenderOffers }
        : { listed: false },
  }
}
