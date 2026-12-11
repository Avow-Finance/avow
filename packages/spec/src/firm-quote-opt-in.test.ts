import { describe, expect, it } from 'vitest'
import { digestOf, type Signed } from './eip712.js'
import {
  type FirmQuoteOptIn,
  firmQuoteOptInBodyJson,
  firmQuoteOptInProblem,
  firmQuoteOptInStandingJson,
  firmQuoteOptInSupersedes,
  firmQuoteOptInTypedData,
} from './firm-quote-opt-in.js'
import { DOMAIN, newKey, OTHER_LOCK } from './test-helpers.js'
import { MESSAGE_VERSIONS } from './version.js'
import { toWire } from './wire.js'

const NOW = 1_800_000_000n
const BUSINESS = `sandbox-${'7a'.repeat(20)}`

async function signed(
  key = newKey(),
  change: Partial<FirmQuoteOptIn> = {},
  domain = DOMAIN,
): Promise<Signed<FirmQuoteOptIn>> {
  const message: FirmQuoteOptIn = {
    businessId: BUSINESS,
    signingKey: key.address.toLowerCase() as FirmQuoteOptIn['signingKey'],
    answers: true,
    signedAt: NOW,
    ...change,
  }
  return {
    type: 'FirmQuoteOptIn',
    schemaVersion: MESSAGE_VERSIONS.FirmQuoteOptIn,
    chainId: domain.chainId,
    lock: domain.verifyingContract,
    message,
    signature: await key.sign({ hash: digestOf(firmQuoteOptInTypedData(message, domain)) }),
  }
}

const expected = (key: { address: string }) => ({
  domain: DOMAIN,
  businessId: BUSINESS,
  signingKey: key.address as `0x${string}`,
  now: NOW,
})

describe("a seller's signed firm quote opt-in", () => {
  it('passes when the business, key, lock and signature are the ones expected', async () => {
    const key = newKey()
    expect(await firmQuoteOptInProblem(await signed(key), expected(key))).toBeNull()
    const off = await signed(key, { answers: false })
    expect(await firmQuoteOptInProblem(off, expected(key))).toBeNull()
  })

  it('refuses one another key signed, even when it names the registered key', async () => {
    const key = newKey()
    const forged = await signed(newKey(), {
      signingKey: key.address.toLowerCase() as FirmQuoteOptIn['signingKey'],
    })
    expect(await firmQuoteOptInProblem(forged, expected(key))).toBe('firm_quote.signature_invalid')
  })

  it("refuses one that names a key other than the business's registered key", async () => {
    const key = newKey()
    expect(await firmQuoteOptInProblem(await signed(newKey()), expected(key))).toBe(
      'firm_quote.signature_invalid',
    )
  })

  it('refuses one for another business, another lock, or a changed answer', async () => {
    const key = newKey()
    const other = await signed(key, { businessId: 'sandbox-other' })
    expect(await firmQuoteOptInProblem(other, expected(key))).toBe('message.invalid')
    const elsewhere = await signed(key, {}, { ...DOMAIN, verifyingContract: OTHER_LOCK })
    expect(await firmQuoteOptInProblem(elsewhere, expected(key))).toBe('message.wrong_contract')
    const flipped = await signed(key, { answers: false })
    flipped.message.answers = true
    expect(await firmQuoteOptInProblem(flipped, expected(key))).toBe('firm_quote.signature_invalid')
  })

  it('refuses one signed later than clock skew allows', async () => {
    const key = newKey()
    const ahead = await signed(key, { signedAt: NOW + 3600n })
    expect(await firmQuoteOptInProblem(ahead, expected(key))).toBe('message.invalid')
  })

  it('takes the place of the one kept only when signed strictly later by the same key', () => {
    const base: FirmQuoteOptIn = {
      businessId: BUSINESS,
      signingKey: '0x00000000000000000000000000000000000000a1',
      answers: false,
      signedAt: NOW,
    }
    expect(firmQuoteOptInSupersedes(null, base)).toBe(true)
    expect(firmQuoteOptInSupersedes(base, { ...base, answers: true })).toBe(false)
    expect(firmQuoteOptInSupersedes(base, { ...base, answers: true, signedAt: NOW - 1n })).toBe(
      false,
    )
    expect(firmQuoteOptInSupersedes(base, { ...base, answers: true, signedAt: NOW + 1n })).toBe(
      true,
    )
    const rotated = { ...base, signingKey: '0x00000000000000000000000000000000000000a2' as const }
    expect(firmQuoteOptInSupersedes(base, { ...rotated, signedAt: NOW - 10n })).toBe(true)
    expect(firmQuoteOptInSupersedes(base, { ...base, businessId: 'sandbox-other' })).toBe(false)
  })

  it('travels as JSON and reads back whole, and its standing reads with or without one kept', async () => {
    const optIn = await signed()
    const body = firmQuoteOptInBodyJson.parse(JSON.parse(JSON.stringify(toWire({ optIn }))))
    expect(body.optIn).toEqual(optIn)
    expect(firmQuoteOptInStandingJson.parse({ answers: false, kept: null })).toEqual({
      answers: false,
      kept: null,
    })
    expect(
      firmQuoteOptInBodyJson.safeParse({ optIn: { ...(toWire(optIn) as object), extra: 1 } })
        .success,
    ).toBe(false)
  })
})
