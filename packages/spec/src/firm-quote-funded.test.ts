import { describe, expect, it } from 'vitest'
import { firmQuoteFundedDeclineJson, firmQuoteFundedJson } from './firm-quote-ask.js'
import { SANDBOX_PATHS } from './sandbox.js'

const ID = 'ab'.repeat(16)
const hash = (byte: string) => `0x${byte.repeat(32)}`
const address = (byte: string) => `0x${byte.repeat(20)}`

const quote = {
  type: 'FirmQuote',
  schemaVersion: '1',
  chainId: 42431,
  lock: address('fa'),
  message: {
    seller: `sandbox-${'7a'.repeat(20)}`,
    signingKey: address('51'),
    baseOffer: hash('0f'),
    buyerKey: address('a9'),
    quantity: 192,
    unitPrice: '2000000',
    leadTime: '3600',
    builtAt: '1800000000',
    commitmentId: hash('c0'),
    salt: hash('42'),
    termsHash: hash('7e'),
    sellerMandate: hash('5e'),
    expiry: '1800000900',
  },
  signature: '0x01',
}
const buyer = {
  businessId: `sandbox-${'b0'.repeat(20)}`,
  account: address('ac'),
  lock: address('10'),
  chainId: 42431,
  mandateHash: hash('cd'),
}
const item = { id: ID, quote, buyer, fundedIn: hash('f0') }

describe('the firm quotes a passkey funded, as a seller reads them', () => {
  it('name the buyer whose lock holds the reserve', () => {
    const read = firmQuoteFundedJson.parse({ funded: [item] })
    expect(read.funded[0]?.buyer).toEqual(buyer)
  })

  it('refuse an item with no buyer, since the seller would have no lock to read', () => {
    const { buyer: _, ...without } = item
    expect(firmQuoteFundedJson.safeParse({ funded: [without] }).success).toBe(false)
  })

  it('refuse a field they don’t know', () => {
    expect(firmQuoteFundedJson.safeParse({ funded: [{ ...item, approved: true }] }).success).toBe(
      false,
    )
  })
})

describe('what a seller tells Avow of a funded quote', () => {
  it('goes to paths under the ask’s own id', () => {
    expect(SANDBOX_PATHS.firmQuoteFundedAccepted(ID)).toBe(
      `/v1/sandbox/firm-quote-inbox/${ID}/accepted`,
    )
    expect(SANDBOX_PATHS.firmQuoteFundedDecline(ID)).toBe(
      `/v1/sandbox/firm-quote-inbox/${ID}/decline`,
    )
    expect(() => SANDBOX_PATHS.firmQuoteFundedAccepted('../funded')).toThrow()
  })

  it('declines only with a reason a buyer may hear', () => {
    expect(
      firmQuoteFundedDeclineJson.safeParse({ reason: 'supplier.not_authorized' }).success,
    ).toBe(true)
    expect(
      firmQuoteFundedDeclineJson.safeParse({ reason: 'seller_mandate.over_daily_units' }).success,
    ).toBe(false)
    expect(
      firmQuoteFundedDeclineJson.safeParse({ reason: 'offer.withdrawn', note: 'x' }).success,
    ).toBe(false)
  })
})
