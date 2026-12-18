import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatUsd, offerVersionId } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { sandboxTestSellers } from '../sandbox/test-sellers.js'
import { SELLER, testPing } from '../test/test-sellers.js'
import { readSetupInput, SETUP_INPUT_SHAPE } from './setup-input.js'
import { testSellersCommand, testSellersLines } from './test-sellers.js'

const one = {
  listed: true as const,
  sellers: [{ businessId: SELLER, name: 'Test Seller One (test business)', offers: [testPing] }],
}

describe('avow-sandbox test-sellers', () => {
  it("prints each test seller as a test business, with its business ID and each item's price", () => {
    const lines = testSellersLines(one)
    expect(lines[0]).toBe(`Test Seller One (test business), the test business ${SELLER}`)
    expect(lines[1]).toBe(
      `  Test ping, ${formatUsd(testPing.unitPrice)} a unit, offer ${offerVersionId(testPing)}`,
    )
    const all = lines.join('\n')
    expect(all).toContain('Nothing a test seller sells is delivered or billed')
    expect(all).toContain('no test business is verified')
    expect(all).toContain('buyer.suppliers')
  })

  it('says so when the sandbox lists none', () => {
    expect(testSellersLines({ listed: false }).join('\n')).toContain(
      'The sandbox lists no test sellers',
    )
  })

  it('reads the list the sandbox gives and prints it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await testSellersCommand(async () => one)
      expect(log).toHaveBeenCalledWith(testSellersLines(one).join('\n'))
    } finally {
      log.mockRestore()
    }
  })

  it("says the sandbox didn't answer when Avow is unreachable, and prints no list", async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const down = (async () => {
      throw new TypeError('fetch failed')
    }) as unknown as typeof fetch
    try {
      await expect(testSellersCommand(() => sandboxTestSellers({ fetch: down }))).rejects.toThrow(
        "didn't answer: fetch failed",
      )
      expect(log).not.toHaveBeenCalled()
    } finally {
      log.mockRestore()
    }
  })
})

describe('the proposal on the agent setup reference', () => {
  const page = readFileSync(
    join(import.meta.dirname, '../../../../fern/docs/pages/agent-setup-in-full.mdx'),
    'utf8',
  )
  const example = /## The proposal\n[\s\S]*?```json\n([\s\S]*?)\n```/.exec(page)?.[1]

  it('reads as a setup once its placeholders are filled, with every reason it needs', () => {
    expect(example).toBeDefined()
    const filled = (example as string)
      .replace('<two capital letters, such as JP or US>', 'JP')
      .replace('<YYYY-MM-DD>', '2099-12-31')
      .replace("<a test seller's businessId>", SELLER)
    const p = readSetupInput(JSON.parse(filled))
    expect(p.buyer?.suppliers).toEqual([SELLER])
    expect(p.buyer?.capPerCommitment).toBe(5_000_000n)
    expect(p.buyer?.capOpenReserves).toBe(10_000_000n)
    expect(p.seller).toBeNull()
  })

  it('names only the fields the setup tool takes', () => {
    const top = Object.keys(JSON.parse(example as string))
    expect(top.filter((k) => !(k in SETUP_INPUT_SHAPE.properties))).toEqual([])
  })
})
