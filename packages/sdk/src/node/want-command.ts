import {
  NO_SETUP_CHOICES,
  quotedText,
  type SetupBooking,
  type SetupBusinessField,
  type SetupChoices,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { sandboxBookingRefresher } from '../sandbox/booking-refresh.js'
import { AlreadyBought, earlierSentence } from '../sandbox/intents.js'
import {
  bookKeptBooking,
  letBoughtGo,
  letWantGo,
  wantClaim,
  wantUnderWay,
} from '../sandbox/kept-want.js'
import { type TakenAs, WantTaken } from '../sandbox/order-claim.js'
import {
  type SandboxServices,
  type ServiceBuyStep,
  sandboxServices,
  type WantTenderStarted,
} from '../sandbox/services.js'
import {
  readSetupStanding,
  type SetupEvent,
  sandboxSetupChoices,
  setUpAvow,
  setupBusinessNeeded,
  setupEndedSentence,
  setupLandedSentence,
  setupLinkWaitsSentence,
  setupMoved,
} from '../sandbox/setup-request.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { sandboxTestBusinesses } from '../sandbox/test-sellers.js'
import { type Want, wantReceipt } from '../sandbox/want.js'
import { type WantWithdrawal, withdrawnWords, withWords } from '../sandbox/want-options.js'
import type { WantPick } from '../sandbox/want-pick.js'
import {
  type BookedWant,
  carriedBookings,
  connectedByWant,
  forgetEndedWant,
  forgetProposedWant,
  isWantSetup,
  keepOpenWant,
  keepProposedWant,
  keptChoice,
  loadPendingWant,
  nameKeptSetup,
  onItsWayWords,
  optionWithdrawer,
  type PendingWant,
  proposeForWant,
  SetupBookingOver,
  sameWant,
  setupOfWant,
  setupOnItsWay,
  setupUnheard,
  unproposedError,
  withdrawChoice,
  withdrawSetupQuotes,
} from '../sandbox/want-setup.js'
import { AWARD_COMMANDS, awardBookedHead } from './auction-words.js'
import { namerFrom } from './business-words.js'
import { alreadyBoughtLines, carriesOn, type NamedIntent, takeIntentFlags } from './intent-input.js'
import { commandZone } from './local-time.js'
import { withNextStep } from './next-step.js'
import { askedLine, readInTerminal, unapprovedSentence } from './person-words.js'
import { fileStore } from './platform.js'
import { orderSentence, outcomeSentence, soldOut, soldOutWhileDeciding } from './services.js'
import { withCancelLine } from './set-up.js'
import { COMMAND_MOVES } from './thread-commands.js'
import { threadOutcomeSentence } from './thread-tools.js'
import { NEVER_HEARD } from './unheard-want.js'
import { candidateWords, readWantArgs, sellerLines, wantOutcomeLines, wantRefusal } from './want.js'
import { bargainedLines, bargainReceipt, bargainStartWords } from './want-bargain.js'
import {
  approvedBookingAnswer,
  bookingRefreshedLine,
  lowerPriceLines,
  nextSentences,
  pageWords,
  readWantDraft,
  relayLines,
  setupBooksLines,
  setupFactLines,
  unproposedLines,
} from './want-setup.js'
import { tenderEndLines, tenderPostedLines } from './want-tender.js'
import {
  elsewhereWords,
  readWantWords,
  restateFor,
  unsaidPickWords,
  wantNamesUnit,
} from './want-words.js'

/**
 * `avow-sandbox want` from a terminal. It reads the want from flags, sets a business up first from
 * a folder with no agent, waiting in the foreground for the person's passkey, and then books
 * through the SDK's `want` and prints what came of it. A setup that approved one booking funds
 * exactly that booking through the path the MCP server's `want` takes, and sends no order of its
 * own. A run stopped while the setup waits or is carried out is picked up by the next run for the
 * same want, which carries that setup on. The words it prints come from `want.ts` and `want-setup.ts`, and this file only wires them
 * to the terminal.
 */

/** Why `avow-sandbox want --tender` runs no tender from a folder with no agent. */
const TENDER_NEEDS_MANDATE_COMMAND =
  "A tender runs only for an agent that already holds a buyer's mandate. With no business yet, want sets one up from the want as it would without a tender, so run it again without --tender. Nothing was posted."

/** What a person can do once a tender ended with nothing ordered. */
const AGAIN_COMMAND =
  'Running want again without --tender books or bargains for the best fit as it would without a tender, if your person still wants it.'

/** Where `avow-sandbox want` keeps its folder, reaches Avow and prints, which a test replaces. */
export interface WantCommandIo {
  store: SandboxStore
  fetch?: typeof fetch
  /** Milliseconds between reads while the setup and the order wait. */
  pollEvery?: number
  signal: AbortSignal
  /** The time zone of the person's computer, or null where this may not run on it. */
  zone?: string | null
  out: (text: string) => void
  err: (text: string) => void
}

/** What `avow-sandbox want` prints at each step of its order. */
const stepLine = (step: ServiceBuyStep): string =>
  step.step === 'asked'
    ? askedLine(step.asked)
    : step.step === 'ordered' || step.step === 'ordered_again'
      ? orderSentence(step.order)
      : step.step === 'quoted'
        ? 'Quoted. Checking the terms against the order.'
        : step.step === 'reserved'
          ? 'Funded. Waiting for the seller to accept.'
          : 'Accepted.'

/**
 * What `avow-sandbox want` prints once the person approved, as the setup is carried out, or once
 * they moved it to a business they already have, whose administrator approves the agent instead.
 */
function approvedLine(event: SetupEvent, offsetMinutes?: number): string | null {
  if (event.type === 'moved') {
    return `Your person signed in to a business they already have instead of setting up a new one, so nothing is set up and this agent's key asks that business for authority, with the same pairing code ${event.pairingCode}. Its administrator approves it in their console, and if your person closed the page before approving, send them this link, which grants nothing by itself. ${[event.link, ...withdrawnWords(event.withdrawn)].join(' ')}`
  }
  if (event.type === 'executing') {
    return "Approved. Avow is carrying the setup out, and the agent holds nothing until it's done."
  }
  if (event.type === 'active')
    return `${setupLandedSentence(event)} Picking up the agent's authority.`
  if (event.type === 'booking_refreshed') return bookingRefreshedLine(event.booking, offsetMinutes)
  return null
}

/** The flags a want with no business drafts its setup from, apart from the want's own. */
const SETUP_FLAGS: Record<string, 'business_name' | 'country' | 'name' | 'asked_in_words'> = {
  '--business': 'business_name',
  '--country': 'country',
  '--name': 'name',
  '--asked': 'asked_in_words',
}

/** The flag that gives each field of the business, for a deployment that still needs it. */
const BUSINESS_FLAG: Record<SetupBusinessField, string> = {
  legalName: '--business <name>',
  country: '--country <two letters>',
}

/** `avow-sandbox want`'s arguments split into the want's flags and the setup's draft. */
function splitSetupFlags(
  args: readonly string[],
): { rest: string[]; draft: Record<string, string> } | { error: string } {
  const rest: string[] = []
  const draft: Record<string, string> = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    const field = Object.hasOwn(SETUP_FLAGS, flag) ? SETUP_FLAGS[flag] : undefined
    if (!field) {
      rest.push(flag, ...(value === undefined ? [] : [value]))
      continue
    }
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    draft[field] = value
  }
  return { rest, draft }
}

/**
 * What a kept want's waiting setup books, with its pairing code and link, as a run that carries it
 * on prints them.
 */
const waitingLinkLines = (
  s: { pairingCode: string; link: string },
  kept: PendingWant,
  carried: readonly SetupBooking[],
): string[] => [
  ...setupBooksLines(kept, carried),
  '',
  `  Pairing code  ${s.pairingCode}`,
  '',
  `If your person doesn't have the link, send them this. Open ${s.link} and check it shows pairing code ${s.pairingCode}. The link approves nothing by itself.`,
]

/**
 * Sets a business up for a want from a folder with no agent, printing the link and pairing code and
 * waiting for the person's approval, then answers true once the agent holds its authority, or the
 * lines to print when nothing was proposed.
 */
async function setUpForWant(
  io: WantCommandIo,
  want: Want,
  args: Record<string, string>,
  sayReading: (fit: string) => void,
  /** What the deployment takes in a setup, or null when it couldn't be read. */
  choices: SetupChoices | null,
): Promise<true | string[]> {
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  const draft = readWantDraft(args)
  if ('error' in draft) return [draft.error]
  const needed = setupBusinessNeeded({ business: draft.business, seller: null }, choices)
  if (needed) {
    const flags = needed.missing.map((f) => BUSINESS_FLAG[f])
    return [`${needed.message} Then run this again with ${flags.join(' and ')}.`]
  }
  const choice = await proposeForWant(want, draft, {
    store,
    choices: choices ?? NO_SETUP_CHOICES,
    ...reach,
  })
  if (choice.kind !== 'propose') return unproposedLines(choice, want)
  let asked = false
  let mayHold = false
  let proposal: Hex | null = null
  let carriedOn: {
    kept: PendingWant
    carried: readonly SetupBooking[]
    withdrew: WantWithdrawal[]
  } | null = null
  try {
    sayReading(choice.candidate.version.item.name)
    // Kept before the setup is sent, as the MCP server keeps it, so the booking a setup approves is
    // funded exactly once it's active, by this run or by the next want for the same thing.
    const kept = await keepProposedWant(store, {
      want,
      offer: choice.candidate.id,
      supplier: choice.candidate.version.supplier,
      item: choice.candidate.version.item.name,
      ...(choice.booked ? { booked: choice.booked } : {}),
      ...keptChoice(choice),
    })
    proposal = kept
    await setUpAvow({
      store,
      proposal: choice.proposal,
      forWant: true,
      choices: choices ?? NO_SETUP_CHOICES,
      onMayHold: (may) => {
        mayHold = may
      },
      onHeld: (request) => nameKeptSetup(store, kept, request.id),
      // The run that asked for the same want stopped before it heard that Avow took it.
      isSameAsk: async (open) => {
        if (!(await keepOpenWant(store, kept, open))) return false
        const same = await loadPendingWant(store)
        if (!same) return false
        const withdrew = await withdrawChoice(choice, { store, ...reach })
        carriedOn = { kept: same, carried: carriedBookings(same, open), withdrew }
        return true
      },
      ...(want.offsetMinutes === undefined ? {} : { offsetMinutes: want.offsetMinutes }),
      signal,
      ...reach,
      refreshBooking: sandboxBookingRefresher({ store, ...reach }),
      withdrawQuotes: (over) => withdrawSetupQuotes(over, { store, ...reach }),
      ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
      onEvent: (event) => {
        if (event.type === 'asked') {
          asked = true
          if (carriedOn) {
            const { kept, carried, withdrew } = carriedOn
            const startAgain = 'run npx avow-sandbox set-up cancel, then this want again.'
            io.out(
              [
                'Carrying on the setup this folder asked for earlier for this want, which still waits for your person.',
                ...withdrawnWords(withdrew),
                ...waitingLinkLines(event, kept, carried),
                ...lowerPriceLines(carried, choice, startAgain),
              ].join('\n'),
            )
            return
          }
          // Said only once Avow took this setup, so it never stands above another one's link.
          // A firm quote's outcome comes first in what the person hears, so the count follows it.
          const relay = relayLines(choice, want, {
            ...event,
            now: BigInt(Math.floor(Date.now() / 1000)),
          })
          io.out(
            [
              '',
              `  Pairing code  ${event.pairingCode}`,
              '',
              `Send your person ${nextSentences(relay)} as they are, each on its own line, and wait while they approve.`,
              '',
              ...relay.map((line) => `  ${line}`),
              '',
              ...withdrawnWords(choice.withdrawn),
              ...setupFactLines(choice, want, event),
              `${pageWords(choice.booked !== null)} ${setupLinkWaitsSentence(event.earlierLink, event.expiresAt, want.offsetMinutes)} ${
                choice.booked
                  ? "Once it's approved, this funds that one booking and no other, with the mandate check run again first."
                  : "Once it's approved, this books the want with the mandate check run again first."
              }`,
            ].join('\n'),
          )
        } else {
          const line = approvedLine(event, want.offsetMinutes)
          if (line) io.out(line)
        }
      },
    })
  } catch (error) {
    if (asked) throw error
    // Nothing was asked, so there's no setup for the kept want to wait on, and the quotes it
    // carried are withdrawn unless Avow may hold it.
    const failed = await unproposedError(withCancelLine(error), choice, {
      store,
      mayHold,
      ...reach,
    })
    if (proposal) await forgetProposedWant(store, proposal)
    throw failed
  }
  return true
}

/**
 * Says a way to pick given now goes unused, since the booking the folder's setup carries was fixed
 * when it was proposed. A setup that carries none books by the want as it's given now.
 */
function sayUnusedPick(io: WantCommandIo, kept: PendingWant, asked: WantPick | undefined): void {
  if (!kept.booked || asked === undefined || asked === kept.want.pick) return
  io.out(
    `This want's setup was proposed without --pick ${asked}, so it isn't used. To use it, run avow-sandbox set-up cancel while the setup waits, then this want again.`,
  )
}

/**
 * Carries on the setup this folder started for the same want, as the MCP server's `want` does, so
 * a run stopped after the person approved still funds the booking they approved, and never asks for
 * a second setup. It answers `none` when there's nothing to carry on: no kept want, a setup Avow
 * never took, or one that ended, when the kept want is let go and the run proposes afresh. A
 * different want while the kept setup can still lead to authority is refused, and the kept want
 * stays. True once the agent holds the setup's authority, which only the person's approval gives.
 */
async function resumeKeptSetup(
  io: WantCommandIo,
  want: Want,
  asked: WantPick | undefined,
): Promise<'none' | true | string[]> {
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  const kept = await loadPendingWant(store)
  if (!kept) return 'none'
  const standing = await readSetupStanding({ store, ...reach })
  // Another process may be sending the setup for the want this folder keeps.
  if (!standing) return setupOnItsWay(store, kept) ? [onItsWayWords(kept)] : 'none'
  const ended = setupEndedSentence(standing.request)
  if (ended) {
    const withdrawn = await withdrawSetupQuotes(standing.request, { store, ...reach })
    // What ended may be the setup before this want's, which the folder never heard Avow's answer to.
    // That want stays kept, so Avow's answer to this one can still name its setup.
    const now = await loadPendingWant(store)
    if (setupUnheard(store, now)) {
      io.out(`${NEVER_HEARD} Asking Avow again.`)
      return 'none'
    }
    if (!(await forgetEndedWant(store, standing.request.id))) return [onItsWayWords(now)]
    io.out(
      [ended, ...withdrawnWords(withdrawn), 'Proposing a fresh setup for this want.'].join(' '),
    )
    return 'none'
  }
  const waiting = standing.request.status.state === 'waiting'
  if (!isWantSetup(kept, standing.request)) {
    if (setupOnItsWay(store, kept)) return [onItsWayWords(kept)]
    return [
      `The setup open in this folder isn't for this want, and nothing was sent for it. Run npx avow-sandbox set-up to carry that one on${waiting ? ', or npx avow-sandbox set-up cancel to take it back' : ''}, then run this want again.`,
    ]
  }
  if (!sameWant(kept.want, want)) {
    // Each way out works in the state the setup is in, so the person is never left without one,
    // and the earlier want's own time may have passed.
    return [
      `A setup for an earlier want, ${quotedText(kept.want.what)}, is still open in this folder, and nothing was sent for this one. Run avow-sandbox want with that want's flags to carry it on, avow-sandbox set-up to carry it on without booking${waiting ? ', or avow-sandbox set-up cancel to take it back' : ''}, then run this want again.`,
    ]
  }
  io.out(
    waiting
      ? 'Carrying on the setup this folder started for this want, which still waits for your person.'
      : setupMoved(standing.request)
        ? 'Carrying on the setup this folder started for this want, which your person moved to a business they already have.'
        : 'Carrying on the setup this folder started for this want, which your person approved.',
  )
  sayUnusedPick(io, kept, asked)
  await setUpAvow({
    store,
    signal,
    ...reach,
    refreshBooking: sandboxBookingRefresher({ store, ...reach }),
    withdrawQuotes: (over) => withdrawSetupQuotes(over, { store, ...reach }),
    ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
    onEvent: (event) => {
      if (event.type === 'asked') {
        if (waiting) {
          const carried = carriedBookings(kept, standing.request)
          io.out(waitingLinkLines(event, kept, carried).join('\n'))
        }
        return
      }
      const line = approvedLine(event, want.offsetMinutes)
      if (line) io.out(line)
    },
  })
  return true
}

/**
 * Carries on an order a run of this folder stopped in the middle of, and says where it got to, or
 * says what the purchase already made is. True unless the order ended with nothing booked.
 */
async function carryOnEarlier(
  services: SandboxServices,
  error: AlreadyBought,
  io: Pick<WantCommandIo, 'store' | 'out' | 'signal' | 'pollEvery' | 'fetch'>,
): Promise<boolean> {
  const { earlier } = error
  const clock = () => BigInt(Math.floor(Date.now() / 1000))
  if (!carriesOn(earlier)) {
    const { name } = await namerFrom(() =>
      sandboxTestBusinesses(io.fetch ? { fetch: io.fetch } : {}),
    )
    for (const line of alreadyBoughtLines(error, clock(), name)) io.out(line)
    return true
  }
  // Funding what a person approved takes their approval, which only the kept want leads to.
  const waits = await loadPendingWant(io.store)
  if (waits?.order?.id === earlier.order.orderId) {
    io.out(
      `${earlierSentence(earlier, clock())} It's the booking your person approved with the setup, for ${quotedText(waits.want.what)}. Run avow-sandbox want with that want's flags to carry it on.`,
    )
    return false
  }
  io.out(`${earlierSentence(earlier, clock())} Carrying it on.`)
  const told = () =>
    readInTerminal(() => sandboxTestBusinesses(io.fetch ? { fetch: io.fetch } : {}))
  const seeing = {
    signal: io.signal,
    ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
  }
  const { kind, orderId } = earlier.order
  if (kind === 'held') {
    const decided = await services.carryHeldPrice(orderId, {
      ...seeing,
      onStep: (step) => io.out(stepLine(step)),
    })
    const outcome = decided.kind === 'ordered' ? decided.outcome : null
    if (!outcome?.ok) {
      if (decided.kind === 'unapproved')
        io.out(unapprovedSentence(decided.asked, decided.money, await told()))
      if (outcome) {
        io.out(
          soldOut(outcome)
            ? soldOutWhileDeciding(outcome.money)
            : outcomeSentence(outcome, await told()),
        )
      }
      return false
    }
  } else if (kind === 'thread') {
    const outcome = await services.negotiate({
      resume: orderId,
      ...seeing,
      onStep: (step) => {
        if (step.step === 'asked') io.out(askedLine(step.asked))
      },
    })
    if (!outcome.ok) {
      const next = outcome.turn === 'buyer' ? ` Then run negotiate ${orderId} to carry it on.` : ''
      io.out(`${threadOutcomeSentence(outcome, COMMAND_MOVES, await told())}${next}`)
      return outcome.turn === 'buyer'
    }
  } else {
    const outcome = await services.buy({
      resume: orderId,
      ...seeing,
      onStep: (step) => io.out(stepLine(step)),
    })
    if (!outcome.ok) {
      io.out(outcomeSentence(outcome, await told()))
      return false
    }
  }
  const now = await services.purchaseAt(earlier.purchaseId)
  if (now?.standing) io.out(earlierSentence(now.standing, clock()))
  return true
}

/**
 * `avow-sandbox want --what <words> --quantity <n> --by <time> --max-total <dollars>`. Finds the
 * standing offers that fit, checks them against the agent's mandate and books the best that
 * passes, or says what needs approval. It approves nothing and asks for nothing. From a folder with
 * no agent it takes `--business`, `--country`, `--name` and `--asked`, all optional, proposes a setup built from the best
 * test seller's fit, waits for the person's passkey to approve it, and then funds the one booking
 * the setup approved, or bargains for a fit whose setup approved none.
 */
export async function wantCommand(args: readonly string[]): Promise<void> {
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const ok = await runWant(args, {
    store: fileStore(),
    signal: stop.signal,
    zone: commandZone({ platform: process.platform, env: process.env }),
    out: (text) => console.log(text),
    err: (text) => console.error(text),
  })
  if (!ok) process.exit(1)
}

/** What `avow-sandbox want` takes, read from its arguments, or why it can't run. */
export function readWantCommand(
  args: readonly string[],
  now: bigint,
  zone: string | null = null,
):
  | { want: Want; draft: Record<string, string>; tender: boolean; intent: NamedIntent }
  | { error: string } {
  // --tender takes no value, so it's read apart from the flags that do.
  const tender = args.includes('--tender')
  const { intent, rest } = takeIntentFlags(args)
  const split = splitSetupFlags(rest.filter((a) => a !== '--tender'))
  if ('error' in split) return split
  const want = readWantArgs(split.rest, now, zone)
  return 'error' in want ? want : { want, draft: split.draft, tender, intent }
}

/** `avow-sandbox want` against the folder and printer given, true once it booked. */
export async function runWant(args: readonly string[], io: WantCommandIo): Promise<boolean> {
  const fail = (message: string) => {
    io.err(message)
    return false
  }
  const read = readWantCommand(args, BigInt(Math.floor(Date.now() / 1000)), io.zone ?? null)
  if ('error' in read) return fail(read.error)
  const { draft, tender } = read
  // The person's request in words, when given, is checked against the quantity before anything
  // is sent, and the run opens with how it read the want either way.
  const words = readWantWords(read.want, draft.asked_in_words, false)
  if (!words.ok) return fail(words.answer.text)
  // A want that names its unit of time is read back at once, and one that names none once its
  // best fit says the unit it's sold by.
  const first = words.reading(null)
  if (first !== null) io.out(first)
  const whole = wantNamesUnit(words.want)
  const sayReading = (fit: string) => {
    if (!whole) io.out(words.reading(fit))
  }
  try {
    return await runRead(words.want, draft, io, sayReading, tender, words.unsaid, read.intent)
  } catch (error) {
    // The words don't account for the quantity against what the best fit is sold by.
    const refused = restateFor(error)
    if (refused) return fail(refused.text)
    throw error
  }
}

/** What a run says once the person moved a want's setup to a business they already have. */
const MOVED_LINE =
  "Your person moved the setup to a business they already have, which approved no booking, so this want runs within that business's limits."

/** What a run says of a want that went out already, with the command that carries its order on. */
function takenLine(order: WantTaken['order']): string {
  if (!order)
    return 'Another run on this folder booked this want or let it go, so nothing more was sent.'
  return order.as === 'thread'
    ? `This want is being bargained for already, in order ${order.orderId}, so nothing more was sent. Run npx avow-sandbox negotiate ${order.orderId} to carry it on.`
    : `This want was ordered already, as order ${order.orderId}, so nothing more was sent for it.`
}

/**
 * Books exactly what a kept want's setup approved, as the MCP server's `want` does, and answers
 * whether it did, or `moved` when its person moved the setup to a business they already have.
 */
async function bookApproved(
  io: WantCommandIo,
  services: SandboxServices,
  kept: PendingWant & { booked: BookedWant },
): Promise<boolean | 'moved'> {
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  const fail = (said: string) => {
    io.err(said)
    return false
  }
  io.out('Booking the one booking your person approved, with the mandate check run again first.')
  const ended = await (async () => {
    const withdraw = kept.options ? await optionWithdrawer(store, reach) : null
    return bookKeptBooking(services, kept, {
      store,
      ...reach,
      ...(withdraw ? { withdraw } : {}),
      signal,
      ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
      onStep: (step) => io.out(stepLine(step)),
    })
  })().catch((error: unknown) => {
    if (error instanceof AlreadyBought) return error
    throw withWords(error, [
      error instanceof SetupBookingOver
        ? 'That want is let go. If your person still wants it, run it again to ask afresh.'
        : 'The booking your person approved is still kept. Run this want again to try again.',
    ])
  })
  if (ended instanceof AlreadyBought) return carryOnEarlier(services, ended, io)
  if (ended.kind === 'moved') return 'moved'
  if (ended.kind === 'elsewhere') {
    return fail(
      `${elsewhereWords(ended.until, kept.want.offsetMinutes)} Run this want again in a minute to hear how it went.`,
    )
  }
  if (ended.kind === 'taken') return fail(takenLine(ended.order))
  const now = BigInt(Math.floor(Date.now() / 1000))
  const told = approvedBookingAnswer(ended, now, kept.want.offsetMinutes, kept.passedOver)
  if (told.isError) return fail(told.text)
  io.out(told.text)
  return true
}

/** `runWant` once the want and its words were read. */
async function runRead(
  want: Want,
  draft: Record<string, string>,
  io: WantCommandIo,
  sayReading: (fit: string) => void,
  tender: boolean,
  /** The --pick the --asked words don't plainly say, which `want` leaves out. */
  unsaid: { pick: WantPick; detail: string } | null,
  intent: NamedIntent,
): Promise<boolean> {
  const fail = (message: string) => {
    io.err(message)
    return false
  }
  const { store, signal } = io
  // A tender is for an agent that already holds a buyer's mandate, and never starts a setup.
  if (tender && !(await loadAgentItem(store))) return fail(TENDER_NEEDS_MANDATE_COMMAND)
  const reach = io.fetch ? { fetch: io.fetch } : {}
  // A folder with no agent sets a business up for the want first, then books it.
  // A setup this folder started for the same want is carried on, so one the person approved is
  // never proposed again.
  const connected = (await loadAgentItem(store)) !== null
  const asked = want.pick ?? unsaid?.pick
  const waiting = await loadPendingWant(store)
  // Read once at most, before any seller is asked, so no later read can fail with a quote spent.
  let read: Promise<SetupChoices | null> | null = null
  const choices = () => {
    read ??= sandboxSetupChoices(reach)
    return read
  }
  // A want its setup already fixed says below that a --pick goes unused, whatever its words.
  if (unsaid && !(waiting?.booked && sameWant(waiting.want, want))) {
    // A doubtful way to pick goes unused only where the person chooses on the setup page.
    if (connected || (await choices())?.options !== true) return fail(unsaid.detail)
    io.out(unsaidPickWords(unsaid.pick))
  }
  if (!connected) {
    const resumed = await resumeKeptSetup(io, want, asked)
    const ready =
      resumed === 'none'
        ? await setUpForWant(io, want, draft, sayReading, await choices())
        : resumed
    if (ready !== true) return fail(ready.join('\n'))
  }
  const services = await sandboxServices({ store, ...reach })
  // The want a setup was started for stays kept until its order is, so a failure or a stopped run
  // loses nothing. A setup that approved one booking funds exactly that booking. An agent another
  // setup connected, such as a budget, has no approval of the kept one's booking.
  const last = await loadPendingWant(store)
  const kept = last && (await connectedByWant(last, { store, ...reach })) ? last : null
  if (last && !kept) await letWantGo(store, last)
  const same = kept !== null && sameWant(kept.want, want)
  let moved = kept?.moved === true
  if (kept?.booked && !moved) {
    if (same) {
      // A setup carried on in this run said so already.
      if (connected) sayUnusedPick(io, kept, asked)
      const booked = await bookApproved(io, services, { ...kept, booked: kept.booked })
      if (booked !== 'moved') return booked
      moved = true
      io.out(MOVED_LINE)
    } else {
      io.out(
        `The booking your person approved for an earlier want, ${quotedText(kept.want.what)}, is still kept. Run avow-sandbox want with that want's flags to book it.`,
      )
    }
  } else if (kept && !same) await letWantGo(store, kept)
  else if (moved) io.out(MOVED_LINE)
  const claims = kept && same ? kept : null
  const setup = claims ? setupOfWant({ ...claims, moved }) : undefined
  // A run that names a purchase of its own says which it means.
  const names = Object.keys(intent).length > 0
  const underWay = claims || names ? null : await wantUnderWay(store, services, want)
  if (underWay) return fail(takenLine(underWay))
  // A tender is kept by itself and carried on by the same want, so a kept want goes with it.
  let gone: Promise<void> | null = null
  const outcome = await services
    .want(want, {
      ...intent,
      ...(claims ? { claim: (as: TakenAs) => wantClaim(store, claims, as) } : {}),
      ...(setup ? { setup } : {}),
      signal,
      ...(tender
        ? {
            tender,
            onTender: (started: WantTenderStarted) => {
              if (claims) gone = letWantGo(store, claims)
              sayReading(started.tender.item)
              io.out(
                `${tenderPostedLines(started).join(' ')} Waiting for the close, then ordering under the award.`,
              )
            },
          }
        : {}),
      ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
      onChoice: (choice) => {
        sayReading(choice.candidate.version.item.name)
        for (const said of sellerLines(choice)) io.out(said)
        io.out(
          choice.kind === 'bargain'
            ? `Bargaining. ${bargainStartWords(choice, want)}`
            : `Booking. ${candidateWords(choice.candidate, want)}`,
        )
      },
      onThreadStep: (step) => {
        if (step.step === 'asked') io.out(askedLine(step.asked))
        if (step.step === 'reserved')
          io.out('Funded the agreed terms. Waiting for the seller to accept.')
      },
      onStep: (step) => io.out(stepLine(step)),
    })
    .catch(async (error: unknown) => {
      if (error instanceof WantTaken || error instanceof AlreadyBought) return error
      await gone
      if (!claims || gone) throw error
      // A want its person has to say again in other words is let go, as the MCP server does.
      if (restateFor(error)) {
        await letWantGo(store, claims)
        throw error
      }
      throw withWords(error, ['The want is still kept. Run it again to try again.'])
    })
  await gone
  if (outcome instanceof WantTaken) return fail(takenLine(outcome.order))
  if (outcome instanceof AlreadyBought) {
    if (claims) await letBoughtGo(store, claims, outcome)
    return carryOnEarlier(services, outcome, io)
  }
  const now = BigInt(Math.floor(Date.now() / 1000))
  const told = await readInTerminal(() => sandboxTestBusinesses(reach))
  if (outcome.kind === 'bargained') {
    const said = bargainedLines(outcome.choice, outcome.outcome, want, now, told).join('\n')
    if (bargainReceipt(outcome.outcome.order, now)) {
      io.out(said)
      return true
    }
    return fail(said)
  }
  if (outcome.kind === 'tendered') {
    const { name, words } = await namerFrom(() => sandboxTestBusinesses(reach))
    const { end } = outcome
    const said = [
      ...tenderEndLines(outcome.tender, end, now, name, AWARD_COMMANDS, AGAIN_COMMAND),
      ...words(),
    ].join('\n')
    if (end.kind === 'ordered' && awardBookedHead(end.ordered, now, name)) {
      io.out(said)
      return true
    }
    return fail(said)
  }
  const lines = wantOutcomeLines(outcome, want, now, told)
  if (outcome.kind === 'booked' && wantReceipt(outcome.outcome.order)) {
    io.out(lines.join('\n'))
    return true
  }
  return fail(withNextStep(lines.join('\n'), wantRefusal(outcome)))
}
