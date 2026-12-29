import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { toDollars } from '../sandbox/terms.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { cheapestOf, TINDERBROOK, testFitsFor } from '../test/want-live.js'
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
      const deliverBy = Date.now() + 24 * 3600_000
      const by = new Date(deliverBy).toISOString()
      // Tinderbrook sells more than one item the words fit, so the proposal is held to the cheapest
      // fit on the day rather than to one item's name.
      const now = BigInt(Math.floor(Date.now() / 1000))
      const cheapest = cheapestOf(
        await testFitsFor(
          {
            what: 'test GPU hour',
            quantity: 4,
            deliverBy: BigInt(Math.floor(deliverBy / 1000)),
            maxTotal: dollars(20),
          },
          now,
        ),
      )
      const asked = await agent.call('want', {
        what: 'test GPU hour',
        quantity: 4,
        deliver_by: by,
        max_total: 20,
        seller: 'nobody named',
        asked_in_words: '4 test GPU hours, at most $20',
        business_name: 'Want Setup Live Test',
        country: 'JP',
        name: 'Live test agent',
      })
      if (asked.isError && /doesn't parse as its schema version/.test(asked.text)) {
        ctx.skip("testnet's API doesn't take a setup proposal's categories yet")
      }
      expect(asked.isError, asked.text).toBe(false)
      const chosenItem = (asked.structured as { chosen?: { item?: string } }).chosen?.item
      const fit = cheapest.find((f) => f.version.item.name === chosenItem)
      if (!fit) throw new Error(`The want chose ${chosenItem}, which isn't the cheapest test fit`)
      expect(fit.seller.startsWith(TINDERBROOK)).toBe(true)
      // A fit booked at its listing sets up for that one booking, so both caps are its reserve exactly.
      const limit = toDollars(fit.reserve)
      expect(asked.structured).toMatchObject({
        status: 'waiting_for_approval',
        chosen: {
          testBusiness: true,
          item: fit.version.item.name,
          price: toDollars(fit.total),
          reserve: toDollars(fit.reserve),
        },
        proposed: { perCommitment: limit, atOnce: limit, categories: ['service'] },
        setup: { at: 'waiting' },
      })
      expect(asked.text).toMatch(/#setup-[0-9a-f]{32}/)
      expect(asked.text).toContain('Tinderbrook Compute (test business)')
      expect(await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))).not.toBeNull()

      const waiting = await agent.call('status', {})
      expect(waiting.text).toMatch(/^Still waiting for your person to approve the setup/)

      const cancelled = await agent.call('cancel_setup', {})
      expect(cancelled.structured).toMatchObject({ at: 'ended' })
      // A setup cancelled is where the want stands, so it's no error.
      const ended = await agent.call('want', {})
      expect(ended.isError, ended.text).toBe(false)
      expect(ended.structured).toMatchObject({ status: 'setup_ended', setup: { at: 'ended' } })
      expect(ended.text).toMatch(/Nothing was booked/)
      expect(await loadPendingWant(fileStore(join(dir, SANDBOX_DIR)))).toBeNull()
    },
    2 * 60_000,
  )
})
