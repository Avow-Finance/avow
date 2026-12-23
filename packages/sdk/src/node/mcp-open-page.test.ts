import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeApiBody, pairingCode, SANDBOX_PATHS, verifyApiRequest } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { deployment, LOCK } from '../test/sandbox-business.js'

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK, getCode: async () => '0x6080' }),
}))

const { mcpAgent } = await import('./mcp.js')
const { approvalOpener, PAIRING_LEADS } = await import('./open-approval.js')

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** Avow holding a connect request that named no business, open for as long as the test runs. */
function openAvow() {
  const signers: string[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input)).pathname
    if (path === '/config.json') {
      return json(JSON.parse(new TextDecoder().decode(encodeApiBody(deployment))))
    }
    if (path !== SANDBOX_PATHS.openAgentRequests || !init?.body) {
      return json({ error: { reason: 'request.invalid' } }, 404)
    }
    const checked = verifyApiRequest({
      audience: deployment.apiUrl,
      chainId: deployment.chainId,
      method: 'POST',
      path,
      body: init.body as Uint8Array,
      authorization: new Headers(init.headers).get('authorization'),
    })
    if (!checked.ok) return json({ error: { reason: checked.reason } }, 401)
    const signer = checked.value.credentials.signer
    signers.push(signer.toLowerCase())
    return json({
      agentKey: signer.toLowerCase(),
      label: 'Research agent',
      pairingCode: pairingCode(signer),
      requestedAt: String(Math.floor(Date.now() / 1000)),
      expiresAt: String(Math.floor(Date.now() / 1000) + 3600),
      signingKey: null,
      state: 'open',
    })
  }) as typeof globalThis.fetch
  return { fetch, signers }
}

function recordingOpener() {
  const launched: (readonly string[])[] = []
  const opener = approvalOpener({
    place: () => ({ platform: 'darwin', env: {}, client: 'claude-code' }),
    launch: async (_command, args) => {
      launched.push(args)
      return true
    },
  })
  return { opener, launched }
}

describe('connect on the same computer', () => {
  it("opens the console at this agent's own request once, and never for a request made before", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-open-page-'))
    const avow = openAvow()
    const { opener, launched } = recordingOpener()
    const agent = mcpAgent(dir, { fetch: avow.fetch, pollEvery: 20, opener })
    const asked = await agent.call('connect', { name: 'Research agent' })
    expect(asked.isError).toBe(false)
    const key = avow.signers[0]
    expect(launched).toEqual([[`https://console-testnet.avow.finance/#approve-${key}`]])
    expect(asked.structured).toMatchObject({ at: 'waiting', opened: true })
    expect(asked.text).toContain('Opened the approval page in the default browser on this computer')
    // The code leads the answer on a line of its own, since the person is looking at the page.
    const code = (asked.structured as { pairingCode: string }).pairingCode
    expect(asked.text.split('\n\n')[0]).toBe(
      `Pairing code: ${code}. Check the page shows the same code.`,
    )
    expect(asked.structured).toMatchObject({ sayFirst: asked.text.split('\n\n')[0] })
    expect(asked.text.split('\n\n')[1]).toBe(PAIRING_LEADS)
    expect(asked.text).not.toContain('Send your person this link')

    // Asking again and reading where it stands open nothing more.
    await agent.call('connect', { name: 'Research agent' })
    await agent.call('status', {})
    expect(launched).toHaveLength(1)

    // A server started afresh picks up the request the folder made before, and sends the link.
    const restarted = mcpAgent(dir, { fetch: avow.fetch, pollEvery: 20, opener })
    const resumed = await restarted.call('connect', {})
    expect(resumed.structured).toMatchObject({ at: 'waiting', opened: false })
    expect(resumed.text).toContain('Send your person this link')
    expect(launched).toHaveLength(1)
  })

  it('sends the link and code as before where it may not open a browser', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-open-page-'))
    const avow = openAvow()
    const launched: unknown[] = []
    const opener = approvalOpener({
      place: () => ({ platform: 'darwin', env: {}, client: 'unattended-runner' }),
      launch: async (...args) => {
        launched.push(args)
        return true
      },
    })
    const asked = await mcpAgent(dir, { fetch: avow.fetch, pollEvery: 20, opener }).call(
      'connect',
      {},
    )
    expect(asked.structured).toMatchObject({ at: 'waiting', opened: false })
    expect(asked.text).not.toMatch(/^Pairing code/)
    expect(asked.text).toContain('Send your person this link')
    expect(launched).toEqual([])
  })
})
