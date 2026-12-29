import type { Address } from 'viem'
import { describe, expect, it } from 'vitest'
import {
  type ApprovalTarget,
  approvalOpener,
  approvalTargetLink,
  type BrowserPlace,
  browserProblem,
  NO_BROWSER_ENV,
  openCommand,
} from './open-approval.js'

const AGENT = '0x5E7A9b1c2D3e4F5061728394A5b6c7D8E9f00a1B' as Address
const SETUP: ApprovalTarget = { kind: 'setup', requestId: 'ab'.repeat(16) }
const CONNECT: ApprovalTarget = { kind: 'connect', agentKey: AGENT }
const MAC: BrowserPlace = { platform: 'darwin', env: {}, client: 'claude-code' }

function recording(place: BrowserPlace = MAC, started = true) {
  const launched: { command: string; args: readonly string[] }[] = []
  const opener = approvalOpener({
    place: () => place,
    launch: async (command, args) => {
      launched.push({ command, args })
      return started
    },
  })
  return { opener, launched }
}

describe('where the agent may open a browser', () => {
  it('opens on a desktop, for a client a person works in, with nothing set against it', () => {
    expect(browserProblem(MAC)).toBeNull()
    expect(browserProblem({ ...MAC, platform: 'win32', client: 'Visual Studio Code' })).toBeNull()
    expect(browserProblem({ platform: 'linux', env: { DISPLAY: ':0' }, client: 'cursor' })).toBe(
      null,
    )
    expect(
      browserProblem({ platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, client: 'zed' }),
    ).toBeNull()
  })

  it('never opens with AVOW_NO_BROWSER, in CI, over SSH, without a screen or for an unknown client', () => {
    expect(browserProblem({ ...MAC, env: { [NO_BROWSER_ENV]: '1' } })).toMatch(/AVOW_NO_BROWSER/)
    expect(browserProblem({ ...MAC, env: { CI: 'true' } })).toMatch(/CI/)
    expect(browserProblem({ ...MAC, env: { SSH_CONNECTION: '1 2 3 4' } })).toMatch(/SSH/)
    expect(browserProblem({ ...MAC, env: { SSH_TTY: '/dev/pts/0' } })).toMatch(/SSH/)
    expect(browserProblem({ platform: 'linux', env: {}, client: 'claude-code' })).toMatch(/desktop/)
    expect(browserProblem({ ...MAC, platform: 'freebsd' })).toMatch(/desktop/)
    expect(browserProblem({ ...MAC, client: null })).toMatch(/client/)
    expect(browserProblem({ ...MAC, client: 'batch-runner' })).toMatch(/client/)
    // A name only has to hold a known one to fail, so a lookalike isn't let in.
    expect(browserProblem({ ...MAC, client: 'claude-code-evil' })).toMatch(/client/)
  })

  it('opens for a chat Claude Desktop passes on only while someone is using this computer', () => {
    const passed = { ...MAC, client: 'local-agent-mode-avow-sandbox' }
    const here = { ...passed, atComputer: () => true }
    expect(browserProblem(here)).toBeNull()
    expect(browserProblem({ ...passed, atComputer: () => false })).toMatch(/another device/)
    // Someone at the computer lifts none of the other rules, and lets in no other client.
    expect(browserProblem({ ...here, env: { [NO_BROWSER_ENV]: '1' } })).toMatch(/AVOW_NO_BROWSER/)
    expect(browserProblem({ ...here, env: { CI: 'true' } })).toMatch(/CI/)
    expect(browserProblem({ ...here, env: { SSH_CONNECTION: '1 2 3 4' } })).toMatch(/SSH/)
    expect(browserProblem({ ...here, client: 'batch-runner' })).toMatch(/client/)
    // Off macOS nothing says whether anyone is there, so it sends the link.
    expect(browserProblem({ ...passed, platform: 'win32' })).toMatch(/another device/)
  })

  it("runs the system's own opener with the link as its one argument", () => {
    const link = approvalTargetLink(SETUP)
    expect(openCommand('darwin', {}, link)).toEqual({ command: '/usr/bin/open', args: [link] })
    expect(openCommand('linux', {}, link)).toEqual({ command: 'xdg-open', args: [link] })
    expect(openCommand('win32', { SystemRoot: 'C:\\Windows' }, link)?.args).toEqual([
      'url.dll,FileProtocolHandler',
      link,
    ])
    expect(openCommand('aix', {}, link)).toBeNull()
  })
})

describe("opening the approval page for this agent's request", () => {
  it("opens Avow's console at the page for the request, once", async () => {
    const { opener, launched } = recording()
    const link = approvalTargetLink(SETUP)
    expect(link).toBe(`https://testnet.avow.finance/#setup-${'ab'.repeat(16)}`)
    expect(await opener.open(SETUP, link)).toEqual({ opened: true })
    expect(await opener.open(SETUP, link)).toMatchObject({ opened: false, why: /once already/ })
    expect(launched).toEqual([{ command: '/usr/bin/open', args: [link] }])

    // A request for a change, a seller's mandate, a sale or a booking opens on its signing page.
    const request = approvalTargetLink({ kind: 'request', requestId: 'cd'.repeat(16) })
    expect(request).toBe(`https://testnet.avow.finance/#sign-${'cd'.repeat(16)}`)
    expect(await opener.open({ kind: 'request', requestId: 'cd'.repeat(16) }, request)).toEqual({
      opened: true,
    })
    expect(await opener.open({ kind: 'request', requestId: 'not an id' }, request)).toMatchObject({
      opened: false,
    })
    launched.pop()

    const connect = approvalTargetLink(CONNECT)
    expect(connect).toBe(`https://testnet.avow.finance/#approve-${AGENT.toLowerCase()}`)
    expect(await opener.open(CONNECT, connect)).toEqual({ opened: true })
    expect(launched).toHaveLength(2)
  })

  it('opens nothing but the exact link it builds for the request itself', async () => {
    const { opener, launched } = recording()
    const others = [
      'https://evil.example/#setup-abababababababababababababababab',
      'http://testnet.avow.finance/#setup-abababababababababababababababab',
      `https://testnet.avow.finance/#setup-${'cd'.repeat(16)}`,
      `https://testnet.avow.finance/?next=x#setup-${'ab'.repeat(16)}`,
      `https://testnet.avow.finance/#setup-${'ab'.repeat(16)} --args`,
      'file:///etc/passwd',
      '-a Calculator',
    ]
    for (const link of others) {
      expect(await opener.open(SETUP, link), link).toMatchObject({ opened: false })
    }
    // A request id Avow never gives is refused before anything runs.
    expect(
      await opener.open({ kind: 'setup', requestId: '../x' }, 'https://testnet.avow.finance/'),
    ).toMatchObject({ opened: false })
    expect(launched).toEqual([])
  })

  it('opens nothing where a browser is off, and says why', async () => {
    const { opener, launched } = recording({ ...MAC, env: { [NO_BROWSER_ENV]: 'yes' } })
    expect(await opener.open(SETUP, approvalTargetLink(SETUP))).toEqual({
      opened: false,
      why: 'AVOW_NO_BROWSER is set',
    })
    expect(launched).toEqual([])
  })

  it('says so when the opener fails to start, so the agent sends the link', async () => {
    const { opener } = recording(MAC, false)
    expect(await opener.open(SETUP, approvalTargetLink(SETUP))).toMatchObject({ opened: false })
  })
})
