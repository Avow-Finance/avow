import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServiceOfferVersion } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { avow, h100, quotingSeller } from '../test/want-setup-avow.js'
import { mcpAgent } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/** The $2.20 hour whose price its seller bargains over. */
const listed: ServiceOfferVersion = {
  ...h100,
  unitPrice: 2_200_000n,
  negotiation: { open: ['unitPrice'], leadTime: null },
}
const REFUSAL = { error: { reason: 'setup.over_ceiling', message: 'Over the ceiling.' } }

/** What the MCP server's want says when Avow answers its setup with `answer`. */
async function wantAnswered(
  answer: { status: number; body: unknown },
  o: { withdrawals?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'avow-want-unproposed-'))
  const fake = avow({
    offer: listed,
    ...quotingSeller(listed),
    withdrawals: o.withdrawals ?? true,
    answerSetups: answer,
  })
  const told = await mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20 }).call('want', {
    what: 'H100 hour',
    quantity: 192,
    deliver_by: new Date(Date.now() + 48 * 3600_000).toISOString(),
    max_total: 400,
    asked_in_words: '192 H100 hours (8 H100s for 24 hours), no more than $400',
    business_name: 'Zushi Labs',
    country: 'JP',
  })
  const kept = await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))
  return { told, fake, kept }
}

describe("a want whose setup didn't go through after its seller gave a firm quote", () => {
  it('withdraws the quote when Avow refused the setup, and says so', async () => {
    const { told, fake, kept } = await wantAnswered({ status: 409, body: REFUSAL })
    expect(fake.asks).toHaveLength(1)
    expect(fake.withdrawnAsks).toHaveLength(1)
    expect(told.isError).toBe(true)
    expect(told.text).toBe("Over the ceiling. This agent withdrew 1 firm quote it won't take.")
    expect(kept).toBeNull()
  })

  it('says the quote lapses where Avow takes no withdrawal', async () => {
    const { told } = await wantAnswered({ status: 409, body: REFUSAL }, { withdrawals: false })
    expect(told.text).toContain(
      "Avow didn't take the withdrawal of 1 firm quote, so it lapses by itself",
    )
  })

  it("withdraws nothing when it's unknown whether Avow holds the setup, and says so", async () => {
    const { told, fake } = await wantAnswered({ status: 200, body: { id: 'odd' } })
    expect(fake.asks).toHaveLength(1)
    expect(fake.withdrawnAsks).toEqual([])
    expect(told.isError).toBe(true)
    expect(told.text).toContain(
      'Avow may still hold this setup, so this agent left the 1 firm quote it carries standing',
    )
  })
})
