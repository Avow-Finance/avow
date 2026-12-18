import { readFileSync } from 'node:fs'
import { quotedText } from '@avow-finance/spec'
import { renderUnicodeCompact } from 'uqr'
import { sandboxBookingRefresher } from '../sandbox/booking-refresh.js'
import {
  cancelSetup,
  readSetupStanding,
  type SetupProposal,
  type SetupStanding,
  savedSetup,
  setUpAvow,
  setupEndedSentence,
  setupLinkWaitsSentence,
  setupMoved,
} from '../sandbox/setup-request.js'
import type { SandboxStore } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import { loadPendingWant, personOffset } from '../sandbox/want-setup.js'
import { reasonOf, seconds, tell, tellReason } from './cli-output.js'
import { fileStore } from './platform.js'
import { readSetupInput } from './setup-input.js'
import { bookingRefreshedLine } from './want-setup.js'

/** What `avow-sandbox set-up` does, read from its arguments, or why it can't run. */
export function readSetUpArgs(
  args: readonly string[],
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
):
  | { action: 'start'; proposal: SetupProposal | null }
  | { action: 'status' }
  | { action: 'cancel' }
  | { error: string } {
  const [first, ...rest] = args
  if (first === 'status' || first === 'cancel') {
    if (rest.length > 0) return { error: `set-up ${first} takes nothing more` }
    return first === 'status' ? { action: 'status' } : { action: 'cancel' }
  }
  if (args.length === 0) return { action: 'start', proposal: null }
  if (first !== '--proposal' || args.length !== 2 || !args[1]) {
    return { error: 'set-up takes --proposal <file>, status or cancel, or nothing to resume' }
  }
  let json: unknown
  try {
    json = JSON.parse(readFile(args[1]))
  } catch {
    return { error: `${args[1]} isn't a JSON file set-up can read` }
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { error: `${args[1]} has to hold one JSON object` }
  }
  try {
    return { action: 'start', proposal: readSetupInput(json as Record<string, unknown>) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

const MOVED =
  "Your person added this agent to a business they already have, so nothing is set up and this agent's key asks that business for authority instead."

/**
 * Where a setup stands, in the lines the terminal prints, with its time in the person's own offset
 * when a want gave one, as `momentWords` says it everywhere else.
 */
export function standingLines(s: SetupStanding, offsetMinutes?: number): string[] {
  const r = s.request
  const ended = setupEndedSentence(r)
  if (ended) return [ended]
  if (setupMoved(r)) return [`${MOVED} Run set-up to wait for its administrator's approval.`]
  if (r.status.state === 'waiting') {
    return [
      `The setup of ${quotedText(r.terms.business.legalName)} waits for your person until ${momentWords(r.expiresAt, offsetMinutes)}.`,
      `  Pairing code  ${s.pairingCode}`,
      `  ${s.link}`,
    ]
  }
  if (r.status.state === 'active') {
    return [`The setup is done, for ${r.businessId}. Run set-up to pick up the agent's authority.`]
  }
  return [
    "The business account's root key approved the setup, and Avow is carrying it out. Run set-up to keep waiting.",
  ]
}

/** Where a setup stands as `--json` gives it, with the link and pairing code its person needs. */
export const standingFacts = (s: SetupStanding): Record<string, unknown> => ({
  status: s.request.status.state,
  request: s.request.id,
  link: s.link,
  pairingCode: s.pairingCode,
  expiresAt: seconds(s.request.expiresAt),
})

/** Whether `want` proposed this folder's setup, as the setup or the want it kept says. */
async function startedByWant(store: SandboxStore): Promise<boolean> {
  if ((await savedSetup(store))?.forWant) return true
  return (await loadPendingWant(store)) !== null
}

/** What a cancel that worked says, pointing back at whichever command proposed the setup. */
export const cancelledLine = (forWant: boolean): string =>
  `Cancelled the setup, so its link approves nothing. ${forWant ? 'Run want again to ask afresh.' : 'Run set-up --proposal again to ask afresh.'}`

/**
 * `avow-sandbox set-up [--proposal <file> | status | cancel]`. Starts a setup from a proposal file,
 * in the shape the MCP server's `set_up_avow` takes, or resumes this folder's with nothing. It keeps
 * the agent's key in .avow here, prints one link and a pairing code for the person, and waits until
 * the setup is carried out and the agent is connected. `status` reads where it stands, and
 * `cancel` takes it back while it waits.
 */
export async function setUpCommand(args: readonly string[]): Promise<void> {
  const read = readSetUpArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const store = fileStore()
  const offset = await personOffset(store)
  const fail = (error: unknown) => {
    const code = reasonOf(error)
    if (code) tellReason(code)
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  if (read.action === 'status') {
    const s = await readSetupStanding({ store }).catch(fail)
    tell(s ? standingFacts(s) : { status: 'none' })
    console.log(s ? standingLines(s, offset).join('\n') : 'This folder has no setup.')
    return
  }
  if (read.action === 'cancel') {
    const s = await cancelSetup({ store }).catch(fail)
    tell(standingFacts(s))
    console.log(
      s.request.status.state === 'cancelled'
        ? cancelledLine(await startedByWant(store))
        : standingLines(s, offset).join('\n'),
    )
    return
  }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  let told = false
  const item = await setUpAvow({
    store,
    ...(read.proposal ? { proposal: read.proposal } : {}),
    signal: stop.signal,
    // A want's setup carried on from here still refreshes its booking's quote when its page asks.
    refreshBooking: sandboxBookingRefresher({ store }),
    onEvent: (event) => {
      if (event.type === 'asked') {
        tell({
          status: 'waiting',
          link: event.link,
          pairingCode: event.pairingCode,
          expiresAt: seconds(event.expiresAt),
        })
        console.log(
          [
            `Asked to set up a business, with this agent as ${quotedText(event.label)}.`,
            '',
            `  Pairing code  ${event.pairingCode}`,
            '',
            "Open this on your phone or here. Create the business's passkey, check the page shows the same code, review the card, change what you want and approve.",
            '',
            `  ${event.link}`,
            '',
            ...(process.stdout.isTTY ? [renderUnicodeCompact(event.link), ''] : []),
            `${setupLinkWaitsSentence(event.earlierLink, event.expiresAt, offset)} The link grants nothing by itself.`,
            "This agent's key stays in .avow in this folder. Avow and the console never see it.",
          ].join('\n'),
        )
      } else if (event.type === 'waiting' && !told) {
        told = true
        console.log(
          'Waiting for the approval. Leave this running, or stop it and run set-up again later.',
        )
      } else if (event.type === 'executing') {
        console.log(
          "Approved. Avow is carrying the setup out, and the agent holds nothing until it's done.",
        )
      } else if (event.type === 'active') {
        console.log(`Set up ${event.businessId}. Picking up the agent's authority.`)
      } else if (event.type === 'booking_refreshed') {
        console.log(bookingRefreshedLine(event.booking, offset))
      } else if (event.type === 'moved') {
        console.log(
          [
            MOVED,
            '',
            `  Pairing code  ${event.pairingCode}`,
            '',
            "If your person closed the page before approving, this link opens the agent's request in their business's console. It grants nothing by itself.",
            '',
            `  ${event.link}`,
          ].join('\n'),
        )
      } else if (event.type === 'bound') {
        console.log(`${event.businessId} approved this agent. Picking up its authority.`)
      } else if (event.type === 'supplier') {
        console.log(`Holding signing key ${event.signingKey} to sell for the business.`)
      }
    },
  }).catch(fail)
  const m = item.mandate.message
  tell({
    status: 'connected',
    business: m.businessId,
    agent: m.agentId,
    mandateEndsAt: seconds(m.expiry),
  })
  console.log(
    `Connected. This agent can commit for ${m.businessId} within the limits your person approved, until ${momentWords(m.expiry, offset)}.`,
  )
}
