import { describe, expect, it } from 'vitest'
import { readAskToChangeArgs } from './ask-to-change.js'
import { readChangeArgs, readChangeInput } from './change-input.js'

describe('a change as a model or a file writes it', () => {
  it('reads dollars, days and every change with its reason', () => {
    const change = readChangeInput({
      add_suppliers: 'all_test_sellers',
      remove_suppliers: ['sandbox-gpu'],
      categories: ['compute', 'service'],
      per_commitment: 20,
      at_once: 50,
      in_period: 100,
      period_days: 7,
      ends: '2099-12-31',
      reasons: {
        suppliers: 'Test sellers in place of the GPU supplier',
        categories: 'GPUs and services',
        per_commitment: 'One order costs about $20',
        at_once: 'Two orders at once',
        in_period: 'About a week of orders',
        ends: 'The project ends this year',
      },
    })
    expect(change.suppliers).toEqual({ add: 'test_sellers', remove: ['sandbox-gpu'] })
    expect(change.categories).toEqual(['compute', 'service'])
    expect(change.capPerCommitment).toBe(20_000_000n)
    expect(change.capOpenReserves).toBe(50_000_000n)
    expect(change.pricePeriodLimit).toEqual({ amount: 100_000_000n, period: 604_800n })
    expect(change.expiry).toBe(4_102_444_799n)
    expect(Object.keys(change.reasons)).toHaveLength(6)
  })

  it('asks for no limit over a period with drop_period, never beside in_period', () => {
    expect(
      readChangeInput({ drop_period: true, reasons: { in_period: 'No longer needed' } })
        .pricePeriodLimit,
    ).toBeNull()
    expect(() =>
      readChangeInput({
        drop_period: true,
        in_period: 5,
        period_days: 1,
        reasons: { in_period: 'x' },
      }),
    ).toThrow('never both')
  })

  it('names what is missing, extra or wrong, and chooses nothing', () => {
    expect(() => readChangeInput({ per_commitment: 20 })).toThrow('reasons.per_commitment')
    expect(() => readChangeInput({ reasons: {} })).toThrow('at least one change')
    expect(() =>
      readChangeInput({ per_commitment: 20, reasons: { per_commitment: 'x', at_once: 'y' } }),
    ).toThrow('only for a change')
    expect(() =>
      readChangeInput({ categories: ['service', 'compute'], reasons: { categories: 'x' } }),
    ).toThrow('categories')
    expect(() =>
      readChangeInput({ add_suppliers: 'everyone', reasons: { suppliers: 'x' } }),
    ).toThrow('add_suppliers')
    expect(() => readChangeInput({ per_commitment: -1, reasons: { per_commitment: 'x' } })).toThrow(
      'per_commitment',
    )
  })

  it('reads the same JSON from a file for ask-to-change', () => {
    const file = JSON.stringify({ at_once: 50, reasons: { at_once: 'Two orders at once' } })
    const read = readAskToChangeArgs(['--change', 'change.json'], () => file)
    expect('change' in read && read.change.capOpenReserves).toBe(50_000_000n)
    expect(readAskToChangeArgs([])).toEqual({ error: 'ask-to-change takes --change <file>' })
    expect(readAskToChangeArgs(['--change', 'x'], () => 'not json')).toEqual({
      error: "x isn't a JSON file ask-to-change can read",
    })
  })
})

describe("request_change's arguments as a model sends them", () => {
  it('reads lists and objects sent as JSON text, and numbers sent as text', () => {
    const args = readChangeArgs({
      kind: 'change',
      categories: '["service"]',
      add_suppliers: '["sandbox-gpu"]',
      per_commitment: '384',
      reasons:
        '{"categories": "The seller sells services", "suppliers": "The seller", "per_commitment": "The quote"}',
    })
    expect(args.categories).toEqual(['service'])
    expect(args.add_suppliers).toEqual(['sandbox-gpu'])
    expect(args.per_commitment).toBe(384)
    expect(readChangeInput(args).categories).toEqual(['service'])
    // all_test_sellers stays the one word it is.
    expect(readChangeArgs({ add_suppliers: 'all_test_sellers', reasons: {} }).add_suppliers).toBe(
      'all_test_sellers',
    )
    expect(() => readChangeArgs({ kind: 'change', categories: '[service' })).toThrow(
      'categories reads as neither a list nor an object',
    )
  })

  it('reads a missing kind from the fields when one kind takes them, and says what to send otherwise', () => {
    expect(readChangeArgs({ categories: ['service'], reasons: {} }).kind).toBe('change')
    expect(readChangeArgs({ limit: 'per_commitment', to: 500 }).kind).toBe('raise_limit')
    expect(readChangeArgs({ supplier: 'sandbox-gpu' }).kind).toBe('name_supplier')
    // The broadest change is never read from a cap alone, as a number or as text.
    expect(() => readChangeArgs({ cap: 100 })).toThrow('Send kind open_mode with cap')
    expect(() => readChangeArgs({ cap: '400' })).toThrow('never read as open_mode')
    expect(readChangeArgs({ kind: 'open_mode', cap: '400' })).toMatchObject({
      kind: 'open_mode',
      cap: 400,
    })
    expect(() => readChangeArgs({})).toThrow('kind is missing, and no field says which change')
    expect(() => readChangeArgs({ to: 5, per_commitment: 5 })).toThrow(
      'belong to raise_limit and change',
    )
    expect(() => readChangeArgs({ kind: 'raise' })).toThrow('Send kind change with')
  })
})
