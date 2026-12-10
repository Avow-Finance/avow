import { describe, expect, it } from 'vitest'
import type { WantChoice } from '../sandbox/want.js'
import { bargainStartWords } from './want-bargain.js'

const HOUR = 3600n
const NOW = 1_800_000_000n

/** The fit a want bargains for: Tinderbrook's H100 hour, $422.40 for 192 units. */
const choice = {
  kind: 'bargain',
  candidate: {
    id: `0x${'ab'.repeat(32)}`,
    version: {
      supplier: `sandbox-${'7a'.repeat(20)}`,
      item: {
        name: 'Test H100 hour',
        summary: 'A test hour of one H100 GPU from a test business.',
      },
      currency: 'USD',
      unitPrice: 2_200_000n,
      rules: {
        evidence: 'None. This is a test item and nothing is delivered.',
        leadTime: HOUR,
        maxPerBooking: 192,
        dailyCapacity: 10,
        freeCancelWindow: 900n,
        lateCancellationBps: 2_000,
        noShowBps: 5_000,
        payment: { route: 'invoice', dueAfterDelivery: 7n * 24n * HOUR },
      },
      negotiation: { open: ['unitPrice'], leadTime: null },
    },
    supplier: { name: 'Tinderbrook Compute (test business)', sandbox: true },
    quote: {
      total: 422_400_000n,
      lateCancellation: 84_480_000n,
      noShow: 211_200_000n,
      reserve: 211_200_000n,
    },
    deliverBy: NOW + HOUR,
    testBusiness: true,
    bargain: true,
  },
  opening: 1_760_000n,
  builtAt: NOW,
  passedOver: [],
} satisfies Extract<WantChoice, { kind: 'bargain' }>

describe('what a want says before it bargains', () => {
  it("names the test seller's ask over the budget, the opening, and that nothing is reserved until both agree", () => {
    const want = {
      what: 'H100',
      quantity: 192,
      deliverBy: NOW + 48n * HOUR,
      maxTotal: 400_000_000n,
    }
    expect(bargainStartWords(choice, want)).toBe(
      'Tinderbrook Compute (test business) asks $422.40 for 192 units of "Test H100 hour", over your $400 budget, and opens its price to bargaining. Your agent bargains within the budget, opening at $337.92, and reserves nothing until both sides agree and the agreed terms pass your mandate again.',
    )
  })
})
