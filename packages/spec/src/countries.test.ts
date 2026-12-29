import { describe, expect, it } from 'vitest'
import { COUNTRIES, isCountry } from './countries.js'
import { COUNTRY_CODE } from './fields.js'
import { businessRegistrationBody } from './sandbox-registration.js'
import { id, LOCK, NOW, newKey } from './test-helpers.js'

describe('the list of countries', () => {
  it("holds ISO's 249 codes and Kosovo's, each once and in order", () => {
    expect(COUNTRIES).toHaveLength(250)
    expect([...COUNTRIES]).toEqual([...new Set(COUNTRIES)].sort())
    expect(COUNTRIES.every((c) => COUNTRY_CODE.test(c))).toBe(true)
  })

  it('names each one in English, so no letters on it stand for nothing', () => {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' })
    expect(COUNTRIES.filter((c) => names.of(c) === undefined)).toEqual([])
  })

  it('takes a country and nothing that only looks like one', () => {
    for (const c of ['JP', 'AU', 'IT', 'GB', 'XK']) expect(isCountry(c), c).toBe(true)
    for (const c of ['ZZ', 'UK', 'EU', 'EL', 'jp', 'JPN', '', ' JP', null, undefined, 1]) {
      expect(isCountry(c), String(c)).toBe(false)
    }
  })
})

it('still reads a registration a business sends again from before the list', () => {
  const body = {
    registration: {
      environment: 'sandbox',
      audience: 'https://api.example',
      account: newKey().address,
      nonce: id('nonce'),
      expiry: NOW.toString(),
      lock: LOCK,
      legalName: 'Acme Robotics',
      country: 'UK',
    },
    accountSignature: `0x${'11'.repeat(65)}`,
  }
  expect(businessRegistrationBody.safeParse(body).error?.issues ?? []).toEqual([])
})
