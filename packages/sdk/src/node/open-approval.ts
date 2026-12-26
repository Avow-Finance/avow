import { spawn as nodeSpawn } from 'node:child_process'
import { join } from 'node:path'
import type { Address } from 'viem'
import { approvalLink, approvalRequestLink } from '../sandbox/connect.js'
import { setupLink } from '../sandbox/setup-request.js'
import { knownClient, passesOnChats } from './agent-name.js'
import { someoneAtComputer } from './at-computer.js'

/**
 * Opens the approval page in the person's own browser when the agent runs on the same computer,
 * so they approve with the computer's passkey, such as Touch ID, without copying a link.
 *
 * It opens only Avow's own console, at the page for the one request this agent just made, and
 * only once. The link is built here from that request's id or this agent's key and has to match
 * the link the request was answered with exactly, so no text from a tool's arguments or from a
 * server can choose what opens. It runs the system's own opener with the link as one argument and
 * no shell. Opening grants nothing: the page still asks for the business's passkey and shows the
 * pairing code. When anything here says no, or opening fails, the agent sends the link and the code
 * as it always has.
 */

/** Setting this to anything but an empty value keeps the agent from ever opening a browser. */
export const NO_BROWSER_ENV = 'AVOW_NO_BROWSER'

/** The one request an agent may open the approval page for. */
export type ApprovalTarget =
  | { kind: 'setup'; requestId: string }
  | { kind: 'connect'; agentKey: Address }
  /** A request for a change, a seller's mandate, one sale or one booking, on its signing page. */
  | { kind: 'request'; requestId: string }

/** The approval page's link for a request, always on Avow's own console. */
export function approvalTargetLink(target: ApprovalTarget): string {
  switch (target.kind) {
    case 'setup':
      return setupLink(target.requestId)
    case 'connect':
      return approvalLink(target.agentKey)
    case 'request':
      return approvalRequestLink(target.requestId)
  }
}

/** What the opener reads about where it runs. */
export interface BrowserPlace {
  platform: NodeJS.Platform
  env: Readonly<Record<string, string | undefined>>
  /** The MCP client's name from its `initialize`, or null before it said one. */
  client: string | null
  /** Whether someone is at this computer now, which a test replaces. */
  atComputer?: () => boolean
}

/** Why this may not run on the computer its person is at, or null when it does. */
export function awayFromPerson(place: Pick<BrowserPlace, 'platform' | 'env'>): string | null {
  const { env, platform } = place
  if (env.CI) return 'it runs in CI'
  // Over SSH a browser would open on the far computer, or nowhere, and never in front of the person.
  if (env.SSH_CONNECTION || env.SSH_TTY) return 'it runs over SSH'
  const desktop =
    platform === 'darwin' ||
    platform === 'win32' ||
    (platform === 'linux' && Boolean(env.DISPLAY || env.WAYLAND_DISPLAY))
  return desktop ? null : "it doesn't run on a desktop"
}

/**
 * Why the person in this client's chat may not be at this computer, or null when they are, the one
 * rule for it that the browser and the time zone share. A client not known as one a person works in,
 * such as a script running agents unattended, never counts. One that passes on chats from other
 * devices counts only while someone is using this computer.
 */
export function clientAway({ platform, client, atComputer }: BrowserPlace): string | null {
  if (knownClient(client) === null) return "its client isn't one a person works in directly"
  if (!passesOnChats(client)) return null
  return (atComputer ?? (() => someoneAtComputer(platform)))()
    ? null
    : 'nobody used this computer in the last few minutes, and the chat may come from another device'
}

/** Why the agent won't open a browser here, or null when it may. */
export function browserProblem(place: BrowserPlace): string | null {
  if (place.env[NO_BROWSER_ENV]) return `${NO_BROWSER_ENV} is set`
  return awayFromPerson(place) ?? clientAway(place)
}

/**
 * Avow's console links hold only these characters, so a link that passes can't carry a quote, a
 * space or anything an opener reads as another option.
 */
const PLAIN_LINK =
  /^https:\/\/[a-z0-9.-]+\/#(setup-[0-9a-f]{32}|sign-[0-9a-f]{32}|approve-0x[0-9a-f]{40})$/

/** The system's own command that opens a link in the default browser, with the link as one argument. */
export function openCommand(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  link: string,
): { command: string; args: string[] } | null {
  if (platform === 'darwin') return { command: '/usr/bin/open', args: [link] }
  if (platform === 'win32') {
    const root = env.SystemRoot ?? 'C:\\Windows'
    return {
      command: join(root, 'System32', 'rundll32.exe'),
      args: ['url.dll,FileProtocolHandler', link],
    }
  }
  if (platform === 'linux') return { command: 'xdg-open', args: [link] }
  return null
}

/** Runs a command apart from the server, telling whether it started. */
export type Launch = (command: string, args: readonly string[]) => Promise<boolean>

/** How long a launch has to start before the agent sends the link instead, in milliseconds. */
const LAUNCH_WAIT_MS = 3000

const launchDetached: Launch = (command, args) =>
  new Promise((resolve) => {
    let settled = false
    const settle = (started: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(started)
    }
    const timer = setTimeout(() => settle(false), LAUNCH_WAIT_MS)
    try {
      const child = nodeSpawn(command, [...args], {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: true,
      })
      child.once('error', () => settle(false))
      child.once('spawn', () => {
        child.unref()
        settle(true)
      })
    } catch {
      settle(false)
    }
  })

/** Whether the page opened, or why the agent sends the link instead. */
export type Opened = { opened: true } | { opened: false; why: string }

/**
 * The opener for one MCP server. `open` opens the page for a request the agent just made, at most
 * once for each request, and answers whether it did. It never throws, so a failure leaves the
 * agent sending the link.
 */
export function approvalOpener(o: { place: () => BrowserPlace; launch?: Launch }) {
  const launch = o.launch ?? launchDetached
  const tried = new Set<string>()
  return {
    async open(target: ApprovalTarget, answeredLink: string): Promise<Opened> {
      const problem = browserProblem(o.place())
      if (problem) return { opened: false, why: problem }
      let link: string
      try {
        link = approvalTargetLink(target)
      } catch {
        return { opened: false, why: "the request's id isn't one Avow gives" }
      }
      if (link !== answeredLink || !PLAIN_LINK.test(link)) {
        return { opened: false, why: "the link isn't this request's page on Avow's console" }
      }
      if (tried.has(link)) return { opened: false, why: 'the page was opened once already' }
      tried.add(link)
      const { platform, env } = o.place()
      const command = openCommand(platform, env, link)
      if (!command) return { opened: false, why: 'this system has no opener the agent knows' }
      return (await launch(command.command, command.args))
        ? { opened: true }
        : { opened: false, why: "the system's opener didn't start" }
    },
  }
}

export type ApprovalOpener = ReturnType<typeof approvalOpener>

/**
 * The line a person reads first when the approval page opened by itself, so the pairing code
 * isn't lost in a paragraph while their eyes are on the page. They check the page shows it.
 */
export const pairingHeadline = (pairingCode: string): string =>
  `Pairing code: ${pairingCode}. Check the page shows the same code.`

/**
 * What the model does with `pairingHeadline`, said right after it. Every answer for a page that
 * opened by itself leads with the two, through `openedLead`.
 */
export const PAIRING_LEADS =
  'The approval page opened by itself on this computer, so start your message to them with the pairing code line above, on its own line and large, as a heading where your client shows Markdown, before anything else.'

/** How an answer opens when the approval page opened by itself, a paragraph of its own. */
export const openedLead = (pairingCode: string): string =>
  `${pairingHeadline(pairingCode)}\n\n${PAIRING_LEADS}`

/**
 * That the person hears the link beside an open page, in every client, since a chat can come from
 * another device and the page is then open where they can't see it.
 */
export const linkToo = (link: string): string =>
  `Always give them this link too, in one short line, since they may be at another device. It grants nothing by itself: ${link}`

/**
 * What the model hears once the page opened, in place of the request to send the link alone. The
 * code leads the answer in `openedLead`.
 */
export const openedSentence = (link: string): string =>
  `Opened the approval page in the default browser on this computer. Tell your person it's open and to approve with their passkey, such as Touch ID, once the code matches. ${linkToo(link)}`

/** An opener that never opens anything, for a server that takes no browser at all. */
export const NO_OPENER: ApprovalOpener = {
  open: async () => ({ opened: false, why: 'this server opens no browser' }),
}
