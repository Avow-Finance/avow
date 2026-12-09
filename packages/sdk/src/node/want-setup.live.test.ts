import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { mcpAgent } from './mcp.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * A want from a fresh folder with no business, against testnet's test sellers, setup ceilings and
 * setup route. It proposes a setup built from the best fit and stops at waiting for the person,
 * since only a passkey on Avow's site approves one, then cancels the setup so its link approves
 * nothing. It moves no money. Runs when AVOW_LIVE_TEMPO=1.
 *
 * The proposal names the category the want needs, which a setup takes from the next release of
 * Avow's API. Until testnet runs it, Avow refuses the setup as a message it can't read, and the
 * test stops there as skipped, having sent nothing else.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

describe.skipIf(!live)('a want with no business on testnet', () => {
  it(
    "proposes a setup from a test seller's fit and waits for the person's passkey",
    async (ctx) => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-want-setup-live-'))
      const agent = mcpAgent(dir)
      const by = new Date(Date.now() + 24 * 3600_000).toISOString()
      const asked = await agent.call('want', {
        what: 'test GPU hour',
        quantity: 4,
        deliver_by: by,
        max_total: 20,
        business_name: 'Want Setup Live Test',
        country: 'JP',
        name: 'Live test agent',
      })
      if (asked.isError && /doesn't parse as its schema version/.test(asked.text)) {
        ctx.skip("testnet's API doesn't take a setup proposal's categories yet")
      }
      expect(asked.isError, asked.text).toBe(false)
      expect(asked.structured).toMatchObject({
        status: 'waiting_for_approval',
        chosen: { testBusiness: true, item: 'Test GPU hour', price: 16, reserve: 8 },
        proposed: { perCommitment: 8, atOnce: 8, categories: ['service'] },
        setup: { at: 'waiting' },
      })
      expect(asked.text).toMatch(/#setup-[0-9a-f]{32}/)
      expect(asked.text).toContain('Tinderbrook Compute (test business)')
      expect(await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))).not.toBeNull()

      const waiting = await agent.call('status', {})
      expect(waiting.text).toMatch(/^Still waiting for your person to approve the setup/)

      const cancelled = await agent.call('cancel_setup', {})
      expect(cancelled.structured).toMatchObject({ at: 'ended' })
      const ended = await agent.call('want', {})
      expect(ended.isError).toBe(true)
      expect(ended.text).toMatch(/Nothing was booked/)
      expect(await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))).toBeNull()
    },
    2 * 60_000,
  )
})
