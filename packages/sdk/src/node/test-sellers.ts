import { formatUsd, offerVersionId, TEST_BUSINESS_LABEL } from '@avow-finance/spec'
import { type SandboxTestSellers, sandboxTestSellers } from '../sandbox/test-sellers.js'
import { tell, usd } from './cli-output.js'

/**
 * What `avow-sandbox test-sellers` prints, the sandbox's test sellers with each one's business ID
 * and what it sells at what price, so an agent working from a terminal can name one in a proposal's
 * `buyer.suppliers` before it sets up, as the MCP server's `test_sellers` lets a model do. Each is
 * labelled a test business, and nothing it sells is delivered or billed.
 */
export function testSellersLines(found: SandboxTestSellers): string[] {
  if (!found.listed) {
    return [
      'The sandbox lists no test sellers, so there is none to order from here. Order from an offer another business gave you instead.',
    ]
  }
  return [
    ...found.sellers.flatMap((s) => [
      `${s.name}, the ${TEST_BUSINESS_LABEL} ${s.businessId}`,
      ...s.offers.map(
        (v) => `  ${v.item.name}, ${formatUsd(v.unitPrice)} a unit, offer ${offerVersionId(v)}`,
      ),
      '',
    ]),
    'Nothing a test seller sells is delivered or billed, and no test business is verified.',
    "To buy from one, your mandate has to name its business ID, so put it in your proposal's buyer.suppliers before you set up, or ask your person to add it. Then npx avow-sandbox try first-deal orders one unit of a test seller's first offer.",
  ]
}

/** The test sellers as `--json` gives them, each labelled a test business. */
export function testSellersFacts(found: SandboxTestSellers): Record<string, unknown> {
  return {
    listed: found.listed,
    sellers: found.listed
      ? found.sellers.map((s) => ({
          businessId: s.businessId,
          name: s.name,
          testBusiness: true,
          offers: s.offers.map((v) => ({
            offer: offerVersionId(v),
            item: v.item.name,
            unitPrice: usd(v.unitPrice),
          })),
        }))
      : [],
  }
}

/** `avow-sandbox test-sellers`, which needs no agent or business. */
export async function testSellersCommand(
  sellers: () => Promise<SandboxTestSellers> = () => sandboxTestSellers(),
): Promise<void> {
  const found = await sellers()
  tell(testSellersFacts(found))
  console.log(testSellersLines(found).join('\n'))
}
