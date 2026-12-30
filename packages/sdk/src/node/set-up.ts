import { readFileSync } from 'node:fs'
import { quotedText } from '@avow-finance/spec'
import { renderUnicodeCompact } from 'uqr'
import { sandboxBookingRefresher } from '../sandbox/booking-refresh.js'
import { onlySells } from '../sandbox/only-sells.js'
import {
  readSetupStanding,
  type SetupProposal,
  type SetupStanding,
  SetupStillOpen,
  savedSetup,
  setUpAvow,
  setupEndedCode,
  setupEndedSentence,
  setupLandedSentence,
  setupLinkWaitsSentence,
  setupMoved,
} from '../sandbox/setup-request.js'
import { setupNameWords, shownSetupName } from '../sandbox/setup-words.js'
import type { SandboxStore } from '../sandbox/store.js'
import { momentWords } from '../sandbox/time-words.js'
import { withdrawnWords, withWords } from '../sandbox/want-options.js'
import {
  cancelWantSetup,
  loadPendingWant,
  personOffset,
  setupOnItsWay,
  setupUnheard,
  withdrawSetupQuotes,
} from '../sandbox/want-setup.js'
import { withNextStep } from './next-step.js'
import { fileStore } from './platform.js'
import { readSetupInput } from './setup-input.js'
import { NEVER_HEARD, onItsWayAnswer } from './unheard-want.js'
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
    return {
      action: 'start',
      proposal: readSetupInput(json as Record<string, unknown>, undefined, undefined, true),
    }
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
  if (ended) return [withNextStep(ended, setupEndedCode(r))]
  if (setupMoved(r)) return [`${MOVED} Run set-up to wait for its administrator's approval.`]
  if (r.status.state === 'waiting') {
    return [
      `The setup of ${setupNameWords(shownSetupName(r))} waits for your person until ${momentWords(r.expiresAt, offsetMinutes)}.`,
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

/** Whether `want` proposed this folder's setup, as the setup or the want it kept says. */
async function startedByWant(store: SandboxStore): Promise<boolean> {
  if ((await savedSetup(store))?.forWant) return true
  return (await loadPendingWant(store)) !== null
}

/** An error that says another setup is still open, with the command that ends it, or `error` as it is. */
export const withCancelLine = (error: unknown): unknown =>
  error instanceof SetupStillOpen && error.waits
    ? withWords(error, [
        'To ask for something else instead, run npx avow-sandbox set-up cancel first, which ends that one.',
      ])
    : error

/** What a want's setup the folder hasn't heard of says in place of the one before it, or null. */
async function unheardLine(store: SandboxStore): Promise<string | null> {
  const pending = await loadPendingWant(store)
  if (setupOnItsWay(store, pending)) return onItsWayAnswer(pending).text
  return setupUnheard(store, pending)
    ? `${NEVER_HEARD} Run want again to get the link for your person.`
    : null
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
  const fail = (given: unknown) => {
    const error = withCancelLine(given)
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  if (read.action === 'status') {
    const s = await readSetupStanding({ store }).catch(fail)
    // What's read as over may be the setup before a want's that the folder hasn't heard of yet.
    const unheard = !s || setupEndedSentence(s.request) !== null ? await unheardLine(store) : null
    if (unheard) {
      console.log(unheard)
      return
    }
    if (!s) {
      console.log('This folder has no setup.')
      return
    }
    // A setup that ended or moved can never land, so the quotes it carried are withdrawn.
    const over = setupMoved(s.request) || setupEndedSentence(s.request) !== null
    const withdrawn = over ? await withdrawSetupQuotes(s.request, { store }).catch(() => []) : []
    console.log([...standingLines(s, offset), ...withdrawnWords(withdrawn)].join('\n'))
    return
  }
  if (read.action === 'cancel') {
    const { standing: s, withdrawn } = await cancelWantSetup({ store }).catch(fail)
    console.log(
      s.request.status.state === 'cancelled'
        ? [cancelledLine(await startedByWant(store)), ...withdrawnWords(withdrawn)].join(' ')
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
    withdrawQuotes: (over) => withdrawSetupQuotes(over, { store }),
    onEvent: (event) => {
      if (event.type === 'asked') {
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
        console.log(`${setupLandedSentence(event)} Picking up the agent's authority.`)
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
            ...withdrawnWords(event.withdrawn),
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
  console.log(
    onlySells(item)
      ? `Connected. This agent can sell for ${m.businessId} within the limits your person approved, until ${momentWords(m.expiry, offset)}. It can't buy anything.`
      : `Connected. This agent can commit for ${m.businessId} within the limits your person approved, until ${momentWords(m.expiry, offset)}.`,
  )
}
