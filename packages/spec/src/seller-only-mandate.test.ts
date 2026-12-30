import type { Address, Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { validateMandate } from './mandate.js'
import { isSellerOnlyMandate, sellerOnlyMandate } from './seller-only-mandate.js'
import { signOnlyMandateProblem } from './sign-only-mandate.js'
import type { Mandate } from './types.js'

const at = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address
const TOKEN = at(0xdd)
const hash = (byte: string) => `0x${byte.repeat(32)}` as Hex

const mandate = sellerOnlyMandate({
  mandateId: hash('11'),
  businessId: 'sandbox-shop',
  agentId: 'agt_shop',
  account: at(0xa1),
  agentKey: at(0xa2),
  token: TOKEN,
  expiry: 1_900_000_000n,
})

describe('the mandate of an agent that only sells', () => {
  it('is well formed, permits no reserve, and is never the one a connected app acts under', () => {
    expect(validateMandate(mandate)).toBeNull()
    expect(mandate.actions).not.toContain('reserve')
    expect(signOnlyMandateProblem(mandate)).not.toBeNull()
    expect(isSellerOnlyMandate(mandate, TOKEN)).toBe(true)
  })

  it('stays one for another agent, with another end or in place of an earlier one', () => {
    const others: Mandate[] = [
      { ...mandate, expiry: 1_950_000_000n, nonce: 2n, replaces: hash('22') },
      { ...mandate, agentKey: at(0xb2), agentId: 'agt_other', mandateId: hash('33') },
      {
        ...mandate,
        paymentLimits: [
          { token: '0x00000000000000000000000000000000000000DD', amount: 1n, period: 86_400n },
        ],
      },
    ]
    for (const m of others) expect(isSellerOnlyMandate(m, TOKEN)).toBe(true)
  })

  const limit = { token: TOKEN, amount: 1n, period: 86_400n }
  it.each<[string, Partial<Mandate>]>([
    ['a reserve', { actions: ['reserve'] }],
    ['a reserve beside the rest', { actions: ['cancel', 'reserve'] }],
    ['a start', { actions: ['cancel', 'start'] }],
    ['no action', { actions: [] }],
    ['a larger commitment', { capPerCommitment: 2n }],
    ['more held at once', { capOpenReserves: 2n }],
    ['a supplier', { suppliers: ['sandbox-other'] }],
    ['no category', { categories: [] }],
    ['another category', { categories: ['compute'] }],
    ['its category in capitals', { categories: ['SERVICE'] }],
    ['its category in mixed case', { categories: ['sErvice'] }],
    ['its currency in small letters', { currency: 'usd' as Mandate['currency'] }],
    ['a second category', { categories: ['service', 'compute'] }],
    ['a larger payment limit', { paymentLimits: [{ ...limit, amount: 2n }] }],
    ['a one-time limit', { paymentLimits: [{ ...limit, period: 0n }] }],
    ['another token', { paymentLimits: [{ ...limit, token: at(0xee) }] }],
    ['a second token', { paymentLimits: [limit, { ...limit, token: at(0xee) }] }],
    ['no payment limit', { paymentLimits: [] }],
    ['no question asked', { approvalRule: { kind: 'never' } }],
    ['a question above an amount', { approvalRule: { kind: 'above', amount: 0n } }],
    ['a price limit', { priceCapPerCommitment: 1n }],
    ['a limit over a period', { pricePeriodLimit: { amount: 1n, period: 86_400n } }],
    ['a price it asks above', { approvalAbovePrice: 1n }],
  ])('is another mandate with %s', (_, change) => {
    expect(isSellerOnlyMandate({ ...mandate, ...change } as Mandate, TOKEN)).toBe(false)
  })
})
