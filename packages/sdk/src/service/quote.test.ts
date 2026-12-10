import { dollars, type ServiceOfferVersion, termsHash } from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { describe, expect, it } from 'vitest'
import { signingRequestKey } from '../http.js'
import { quoteService } from './quote.js'

const NOW = 1_800_000_000n
const signing = privateKeyToAccount(generatePrivateKey())
const offer: ServiceOfferVersion = {
  supplier: 'sandbox-seller',
  item: { name: 'Test H100 hour', summary: 'A test hour from a test business.' },
  currency: 'USD',
  unitPrice: dollars(2),
  rules: {
    evidence: 'None. This is a test item.',
    leadTime: 3600n,
    maxPerBooking: 200,
    dailyCapacity: 3,
    freeCancelWindow: 900n,
    lateCancellationBps: 2_000,
    noShowBps: 5_000,
    payment: { route: 'invoice', dueAfterDelivery: 604_800n },
  },
}
const input = (salt?: `0x${string}`) => ({
  order: {
    offer,
    quantity: 4,
    builtAt: NOW,
    commitmentId: `0x${'c0'.repeat(32)}` as const,
    ...(salt ? { salt } : {}),
  },
  buyer: {
    businessId: 'sandbox-buyer',
    account: '0x00000000000000000000000000000000000000a1' as const,
    lock: '0x00000000000000000000000000000000000000b2' as const,
    chainId: 42431,
    mandateHash: `0x${'cd'.repeat(32)}` as const,
  },
  supplier: {
    businessId: 'sandbox-seller',
    account: signing.address,
    payee: signing.address,
    signingKey: signing.address,
  },
  signingKey: signingRequestKey(signing),
  settlement: {
    arbiter: '0x000000000000000000000000000000000000a4b1' as const,
    day90SupplierShareBps: 0,
  },
  expiry: NOW + 120n,
  sellerMandate: null,
})

describe('a quote for a service order', () => {
  it('quotes under the salt the buyer fixed, so the terms hash is the one a person approved', async () => {
    const salt = `0x${'5a'.repeat(32)}` as const
    const quote = await quoteService(input(salt))
    expect(quote.salt).toBe(salt)
    expect(quote.agreement.termsHash).toBe(termsHash(quote.terms, salt))
  })

  it('picks a salt of its own when the order fixes none', async () => {
    const a = await quoteService(input())
    const b = await quoteService(input())
    expect(a.salt).not.toBe(b.salt)
  })
})
