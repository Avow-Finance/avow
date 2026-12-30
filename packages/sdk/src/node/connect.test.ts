import { describe, expect, it } from 'vitest'
import { readConnectArgs } from './connect.js'

/** What an agent may sell, as a file or the MCP server's connect gives it. */
const TERMS = {
  currency: 'USD',
  limits: [
    {
      category: 'service',
      item: 'Test H100 hour',
      minUnitPrice: '2000000',
      maxUnitsPerOrder: 8,
      maxUnitsPerDay: 20,
    },
  ],
  maxOrderValue: '100000000',
  maxOutstanding: '200000000',
  maxDeliveryHorizon: '86400',
  minLateCancellationBps: 0,
  minNoShowBps: 0,
  maxFreeCancelWindow: '0',
  buyers: [],
  excludedBuyers: [],
  excludedCountries: [],
  requiresBusinessCheck: false,
  negotiable: [],
  approvalRule: { kind: 'never' },
  expiry: '1900000000',
}

describe('avow-sandbox connect', () => {
  it('takes the business ID and a name', () => {
    expect(readConnectArgs(['--business', 'sandbox-ab', '--name', 'Research agent'])).toEqual({
      businessId: 'sandbox-ab',
      label: 'Research agent',
      sell: false,
      trial: false,
    })
    expect(readConnectArgs(['--business', 'sandbox-ab'])).toEqual({
      businessId: 'sandbox-ab',
      label: 'your agent',
      sell: false,
      trial: false,
    })
    expect(readConnectArgs(['--sell', '--business', 'sandbox-ab'])).toEqual({
      businessId: 'sandbox-ab',
      label: 'your agent',
      sell: true,
      trial: false,
    })
  })

  it('asks without a business when none is named, for whoever opens the link to approve', () => {
    expect(readConnectArgs([])).toEqual({
      businessId: null,
      label: 'your agent',
      sell: false,
      trial: false,
    })
    expect(readConnectArgs(['--name', 'Research agent'])).toEqual({
      businessId: null,
      label: 'Research agent',
      sell: false,
      trial: false,
    })
  })

  it("takes --try, for Avow's trial proposal, with or without a business", () => {
    expect(readConnectArgs(['--try'])).toEqual({
      businessId: null,
      label: 'your agent',
      sell: false,
      trial: true,
    })
    expect(readConnectArgs(['--business', 'sandbox-ab', '--try', '--sell'])).toEqual({
      businessId: 'sandbox-ab',
      label: 'your agent',
      sell: true,
      trial: true,
    })
  })

  it('takes the terms of an agent that only sells from a file, and then asks to sell', () => {
    const file = JSON.stringify({ terms: TERMS, reason: 'It sells test hours' })
    const read = readConnectArgs(['--only-sell', 'terms.json', '--name', 'Shop agent'], (path) => {
      expect(path).toBe('terms.json')
      return file
    })
    expect(read).toMatchObject({
      label: 'Shop agent',
      sell: true,
      trial: false,
      selling: {
        buyer: null,
        seller: { maxOrderValue: 100_000_000n, expiry: 1_900_000_000n },
        reasons: { buyer: null, seller: { terms: 'It sells test hours' } },
      },
    })
  })

  it('says what is wrong with a file of selling terms, and asks nothing', () => {
    const from = (text: string) => readConnectArgs(['--only-sell', 'terms.json'], () => text)
    expect(from('{')).toEqual({ error: "terms.json isn't a JSON file connect can read" })
    expect(from('[]')).toEqual({ error: 'terms.json has to hold one JSON object' })
    const keyed = { terms: { ...TERMS, signingKey: '0x00' }, reason: 'It sells' }
    expect(from(JSON.stringify(keyed))).toEqual({ error: expect.stringContaining('signingKey') })
    expect(from(JSON.stringify({ terms: TERMS }))).toEqual({
      error: expect.stringContaining('seller.reason'),
    })
    expect(readConnectArgs(['--only-sell'])).toEqual({ error: '--only-sell needs a value' })
    expect(readConnectArgs(['--only-sell', 'terms.json', '--try'], () => '{}')).toEqual({
      error: expect.stringContaining('not both'),
    })
  })

  it('says what is missing or not taken', () => {
    expect(readConnectArgs(['--business'])).toEqual({ error: '--business needs a value' })
    expect(readConnectArgs(['--business', 'a', '--root', 'x'])).toEqual({
      error: "connect doesn't take --root",
    })
  })
})
