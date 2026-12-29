import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { prepareSandboxBusiness } from '../sandbox/setup.js'
import { fileStore } from './platform.js'

/**
 * The demo Claude runs, on Moderato through the MCP server: book $200 of GPU compute, then
 * another $400. The business is the run's sandbox business, with an agent key made for this file
 * and held in a folder made for it. Runs when AVOW_LIVE_TEMPO=1.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'
/**
 * The GPUs this file books, a number no other live file asks for. Every live file buys for the run's
 * one business, and Avow answers an agent that asks for what another agent of the business bought
 * within the hour with that purchase, so the starter's 8 H100s would be found here and not booked.
 */
const GPUS = 4
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node', 'mcp.js')

describe.skipIf(!live)('the MCP agent on Moderato', () => {
  it(
    'reserves $200 and the supplier accepts, then Avow refuses $400 with $300 left',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-live-'))
      const store = fileStore(join(dir, '.avow'))
      await useSharedBusiness(store)
      await prepareSandboxBusiness({
        config: {
          name: 'MCP Live Test',
          authority: 500,
          dailyLimit: 1000,
          suppliers: [LIVE_SUPPLIER],
        },
        prompts: {
          newPassphrase: async () => LIVE_PASSPHRASE,
          passphrase: async () => LIVE_PASSPHRASE,
          confirm: async () => true,
        },
        store,
        session: null,
        log: () => {},
      })
      const client = new Client({ name: 'avow-live', version: '0.0.0' })
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [SERVER, '--dir', dir],
          // The server gets this process's environment, as Claude Code passes its own, so a proxy
          // the machine needs reaches it too.
          env: Object.fromEntries(
            Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined),
          ),
          stderr: 'ignore',
        }),
      )
      try {
        const said = (r: unknown) => JSON.stringify((r as { content?: unknown }).content)
        const authority = await client.callTool({ name: 'authority', arguments: {} })
        expect(authority.isError, said(authority)).toBe(false)
        expect(authority.structuredContent).toMatchObject({
          canCommitNow: 500,
          heldAtOnce: { limit: 500, left: 500 },
          movedPerDay: { limit: 1000, left: 1000 },
        })
        const first = await client.callTool({
          name: 'book',
          arguments: { reserve: 200, count: GPUS },
        })
        expect(first.isError, said(first)).toBe(false)
        expect(first.structuredContent).toMatchObject({
          status: 'committed',
          reserve: 200,
          accepted: true,
          left: 300,
          seller: "Avow's demo GPU supplier (test business)",
          receipt: expect.stringContaining('#receipt='),
          stop: expect.stringMatching(/^https:\/\/testnet\.avow\.finance\/#agent-0x[0-9a-f]{40}$/),
          acceptance: 'accepted',
          authorized: { atOnce: 500 },
        })
        // The supplier accepted, so the report opens with booked, then the receipt and the way to stop.
        expect(said(first)).toContain(
          "Booked with Avow's demo GPU supplier (test business). $200 reserved.",
        )
        const checks = (first.structuredContent as { checks: { passed: boolean }[] }).checks
        expect(checks.every((c) => c.passed)).toBe(true)
        // The same booking asked for again is read back, and a person's word books another.
        const again = await client.callTool({
          name: 'book',
          arguments: { reserve: 200, count: GPUS },
        })
        expect(again.structuredContent).toMatchObject({ status: 'already_bought' })
        const { alreadyBought } = again.structuredContent as { alreadyBought: { another: string } }
        const second = await client.callTool({
          name: 'book',
          arguments: { reserve: 400, count: GPUS, another: alreadyBought.another },
        })
        expect(second.structuredContent).toMatchObject({
          status: 'refused',
          code: 'mandate.over_open_reserves_cap',
          layer: 'avow',
          amounts: { needed: 400, left: 300, heldAtOnce: 500 },
          // With the lock's release dates read, the sentence names when enough comes back, and
          // without them it names no time.
          retry: expect.stringMatching(
            /^The same booking can pass (from .+, when the lock is due to release or charge enough of what the agent holds, unless a charge or a dispute comes first\. It can pass sooner if a booking is cancelled|once enough of what the agent holds is released, when a booking ends or is cancelled), or once the business raises the authority\.$/,
          ),
        })
        const listed = await client.callTool({ name: 'commitments', arguments: {} })
        expect((listed.structuredContent as { commitments: unknown[] }).commitments).toHaveLength(1)
      } finally {
        await client.close()
      }
    },
    15 * 60_000,
  )
})
