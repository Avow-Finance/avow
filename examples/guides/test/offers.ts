import { dollars, type ServiceOfferVersion } from '@avow-finance/spec'

/** A test seller's business id, as the sandbox writes one. */
export const TINDERBROOK = `sandbox-${'7a'.repeat(20)}`

/** The test seller's H100 hour as the guides describe it, $2.20 a unit with its price open. */
export const h100: ServiceOfferVersion = {
  supplier: TINDERBROOK,
  item: {
    name: 'Test H100 hour',
    summary: 'A test hour of H100 time from a test business. Nothing is delivered or billed.',
  },
  currency: 'USD',
  unitPrice: dollars(2) + 200_000n,
  rules: {
    evidence: 'None. This is a test item and nothing is delivered.',
    leadTime: 3600n,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
  negotiation: { open: ['unitPrice'], leadTime: null },
}

export const LOCK = '0x00000000000000000000000000000000000010c4' as const
export const AGENT_KEY = '0x00000000000000000000000000000000000000a9' as const
export const hash = (byte: string) => `0x${byte.repeat(32)}` as `0x${string}`
