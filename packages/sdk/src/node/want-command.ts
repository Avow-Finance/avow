import { formatUsd, quotedText } from '@avow-finance/spec'
import { sandboxBookingRefresher } from '../sandbox/booking-refresh.js'
import { type ServiceBuyStep, sandboxServices } from '../sandbox/services.js'
import {
  readSetupStanding,
  type SetupEvent,
  setUpAvow,
  setupEndedSentence,
  setupLinkWaitsSentence,
  setupMoved,
} from '../sandbox/setup-request.js'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { type Want, wantReceipt } from '../sandbox/want.js'
import {
  bookSetupBooking,
  loadPendingWant,
  proposeForWant,
  sameWant,
  savePendingWant,
} from '../sandbox/want-setup.js'
import { DRY_RUN_WORDS, tell, tellReason, usd } from './cli-output.js'
import { fileStore } from './platform.js'
import { orderLink, orderReceipt, orderSentence } from './services.js'
import { candidateWords, readWantArgs, unsentLines, wantFacts, wantOutcomeLines } from './want.js'
import { bargainedLines, bargainFacts, bargainReceipt, bargainStartWords } from './want-bargain.js'
import {
  approvedBookingAnswer,
  bookingRefreshedLine,
  nextSentences,
  pageWords,
  readWantDraft,
  relayLines,
  unproposedLines,
} from './want-setup.js'

/**
 * `avow-sandbox want` from a terminal. It reads the want from flags, sets a business up first from
 * a folder with no agent, waiting in the foreground for the person's passkey, and then books
 * through the SDK's `want` and prints what came of it. A setup that approved one booking funds
 * exactly that booking through the path the MCP server's `want` takes, and sends no order of its
 * own. A run stopped while the setup waits or is carried out is picked up by the next run for the
 * same want, which carries that setup on. The words it prints come from `want.ts` and `want-setup.ts`, and this file only wires them
 * to the terminal.
 */

/** Where `avow-sandbox want` keeps its folder, reaches Avow and prints, which a test replaces. */
export interface WantCommandIo {
  store: SandboxStore
  fetch?: typeof fetch
  /** Milliseconds between reads while the setup and the order wait. */
  pollEvery?: number
  signal: AbortSignal
  out: (text: string) => void
  err: (text: string) => void
  /** Whether to find what the want would book and send nothing. */
  dryRun?: boolean
}

/** What `avow-sandbox want` prints at each step of its order. */
const stepLine = (step: ServiceBuyStep): string =>
  step.step === 'ordered' || step.step === 'ordered_again'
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
    return `Your person signed in to a business they already have instead of setting up a new one, so nothing is set up and this agent's key asks that business for authority, with the same pairing code ${event.pairingCode}. Its administrator approves it in their console, and if your person closed the page before approving, send them this link, which grants nothing by itself. ${event.link}`
  }
  if (event.type === 'executing') {
    return "Approved. Avow is carrying the setup out, and the agent holds nothing until it's done."
  }
  if (event.type === 'active')
    return `Set up ${event.businessId}. Picking up the agent's authority.`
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
 * Sets a business up for a want from a folder with no agent, printing the link and pairing code and
 * waiting for the person's approval, then answers true once the agent holds its authority, or the
 * lines to print when nothing was proposed.
 */
async function setUpForWant(
  io: WantCommandIo,
  want: Want,
  args: Record<string, string>,
): Promise<true | string[]> {
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  if (args.business_name === undefined || args.country === undefined) {
    return [
      "This folder has no agent, so want sets a business up first. Give --business <legal name> and --country <two letters>, and --name for this agent and --asked with your person's request in one line if you like.",
    ]
  }
  const draft = readWantDraft(args)
  if ('ask' in draft) return [draft.ask]
  if ('error' in draft) return [draft.error]
  const choice = await proposeForWant(want, draft, { store, ...reach })
  if (choice.kind !== 'propose') return unproposedLines(choice, want)
  io.out(`The best fit is this. ${candidateWords(choice.candidate, want)}`)
  // Kept before the setup is sent, as the MCP server keeps it, so the booking a setup approves is
  // funded exactly once it's active, by this run or by the next want for the same thing.
  await savePendingWant(store, {
    want,
    offer: choice.candidate.id,
    supplier: choice.candidate.version.supplier,
    item: choice.candidate.version.item.name,
    ...(choice.booked ? { booked: choice.booked } : {}),
  })
  let asked = false
  try {
    await setUpAvow({
      store,
      proposal: choice.proposal,
      forWant: true,
      signal,
      ...reach,
      refreshBooking: sandboxBookingRefresher({ store, ...reach }),
      ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
      onEvent: (event) => {
        if (event.type === 'asked') {
          asked = true
          tell({ setup: { link: event.link, pairingCode: event.pairingCode } })
          // A firm quote's outcome comes first in what the person hears, so the count follows it.
          const relay = relayLines(choice, want, event)
          io.out(
            [
              '',
              `  Pairing code  ${event.pairingCode}`,
              '',
              `Send your person ${nextSentences(relay)} as they are, and wait while they approve.`,
              '',
              ...relay.map((line) => `  ${line}`),
              '',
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
    // Nothing was asked, so there's no setup for the kept want to wait on.
    if (!asked) await savePendingWant(store, null)
    throw error
  }
  return true
}

/**
 * Carries on the setup this folder started for the same want, as the MCP server's `want` does, so
 * a run stopped after the person approved still funds the booking they approved, and never asks for
 * a second setup. It answers `none` when there's nothing to carry on: no kept want, a setup Avow
 * never took, or one that ended, when the kept want is let go and the run proposes afresh. A
 * different want while the kept setup can still lead to authority is refused, and the kept want
 * stays. True once the agent holds the setup's authority, which only the person's approval gives.
 */
async function resumeKeptSetup(io: WantCommandIo, want: Want): Promise<'none' | true | string[]> {
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  const kept = await loadPendingWant(store)
  if (!kept) return 'none'
  const standing = await readSetupStanding({ store, ...reach })
  if (!standing) return 'none'
  const ended = setupEndedSentence(standing.request)
  if (ended) {
    await savePendingWant(store, null)
    io.out(`${ended} Proposing a fresh setup for this want.`)
    return 'none'
  }
  const waiting = standing.request.status.state === 'waiting'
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
  await setUpAvow({
    store,
    signal,
    ...reach,
    refreshBooking: sandboxBookingRefresher({ store, ...reach }),
    ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
    onEvent: (event) => {
      if (event.type === 'asked') {
        if (waiting) {
          io.out(
            [
              '',
              `  Pairing code  ${event.pairingCode}`,
              '',
              `If your person doesn't have the link, send them this. Open ${event.link} and check it shows pairing code ${event.pairingCode}. The link grants nothing by itself.`,
            ].join('\n'),
          )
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
 * `avow-sandbox want --what <words> --quantity <n> --by <time> --max-total <dollars>`. Finds the
 * standing offers that fit, checks them against the agent's mandate and books the best that
 * passes, or says what needs approval. It approves nothing and asks for nothing. From a folder with
 * no agent it takes `--business`, `--country`, `--name` and `--asked`, proposes a setup built from the best
 * test seller's fit, waits for the person's passkey to approve it, and then funds the one booking
 * the setup approved, or bargains for a fit whose setup approved none.
 */
export async function wantCommand(args: readonly string[], dryRun = false): Promise<void> {
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const ok = await runWant(args, {
    store: fileStore(),
    signal: stop.signal,
    out: (text) => console.log(text),
    err: (text) => console.error(text),
    dryRun,
  })
  if (!ok) process.exit(1)
}

/**
 * A want's dry run: what it would book, bargain for or propose, found with the calls that send
 * nothing, and true when a run would go on to send an order or a setup. With an agent it's the
 * SDK's `findForWant`, which runs the mandate check on each fit. With none it's `proposeForWant`
 * with no folder to keep a key in, so no key is made and no seller is asked for a firm quote.
 */
async function dryWant(
  want: Want,
  draft: Record<string, string>,
  io: WantCommandIo,
): Promise<boolean> {
  const fail = (message: string) => {
    io.err(message)
    return false
  }
  const reach = io.fetch ? { fetch: io.fetch } : {}
  const now = BigInt(Math.floor(Date.now() / 1000))
  if (!(await loadAgentItem(io.store))) {
    // A setup this folder already started is read from the folder alone, since reading one from
    // Avow carries an approved setup on, which a dry run leaves to a run.
    const kept = await loadPendingWant(io.store)
    if (kept) {
      const same = sameWant(kept.want, want)
      tell({ status: 'setup_kept', sameWant: same })
      const said = `This folder already keeps a setup it started for ${same ? 'this want' : `another want, ${quotedText(kept.want.what)}`}. A run reads where that setup stands first, and ${same ? 'carries it on, or proposes afresh once it has ended' : 'sends nothing for this want while it is open'}. npx avow-sandbox set-up status reads it. ${DRY_RUN_WORDS}`
      if (!same) return fail(said)
      io.out(said)
      return true
    }
    if (draft.business_name === undefined || draft.country === undefined) {
      return fail(
        'This folder has no agent, so want sets a business up first. Give --business <legal name> and --country <two letters> to see the setup it would propose.',
      )
    }
    const read = readWantDraft(draft)
    if ('ask' in read) return fail(read.ask)
    if ('error' in read) return fail(read.error)
    const choice = await proposeForWant(want, read, reach)
    if (choice.kind !== 'propose') {
      tell({ status: choice.kind })
      return fail(unproposedLines(choice, want).join('\n'))
    }
    const { candidate, booked } = choice
    tell({
      status: 'would_propose_setup',
      chosen: {
        offer: candidate.id,
        item: candidate.version.item.name,
        supplier: candidate.version.supplier,
        supplierName: candidate.supplier.name,
        testBusiness: candidate.testBusiness,
        price: usd(candidate.quote.total),
        reserve: usd(candidate.quote.reserve),
      },
      approvesOneBooking: booked !== null,
    })
    io.out(
      [
        `The best fit is this. ${candidateWords(candidate, want)}`,
        `A run would propose a setup built from it and print one link for your person's passkey, ${booked ? 'approving that one booking' : 'with ongoing authority to bargain for it within the budget, after asking the seller once for a firm quote'}.`,
        DRY_RUN_WORDS,
      ].join('\n'),
    )
    return true
  }
  // A run funds the one booking a setup approved for this want before it looks for anything else,
  // so the dry run says that, from the folder alone, and looks for nothing.
  const approved = await loadPendingWant(io.store)
  if (approved?.booked && sameWant(approved.want, want)) {
    const { booking, offer, quantity } = approved.booked
    tell({
      status: 'would_fund_approved_booking',
      supplier: offer.supplier,
      item: offer.item.name,
      quantity,
      commitmentId: booking.commitmentId,
      reserve: usd(booking.reserve),
    })
    io.out(
      `A run would fund the one booking your person approved with this folder's setup, ${quantity} of ${quotedText(offer.item.name)} from ${offer.supplier} with ${formatUsd(booking.reserve)} reserved, after running the mandate check again, and would send no other order. ${DRY_RUN_WORDS}`,
    )
    return true
  }
  const services = await sandboxServices({ store: io.store, ...reach })
  const choice = await services.findForWant(want)
  if (choice.kind === 'bargain') {
    tell({ ...bargainFacts(choice, null, want, now, usd), status: 'would_bargain' })
    io.out(`Would bargain. ${bargainStartWords(choice, want)}\n${DRY_RUN_WORDS}`)
    return true
  }
  if (choice.kind === 'book') {
    tell({ ...wantFacts(choice, null, now, usd), status: 'would_book' })
    io.out(`Would book. ${candidateWords(choice.candidate, want)}\n${DRY_RUN_WORDS}`)
    return true
  }
  tell(wantFacts(choice, null, now, usd))
  if (choice.kind !== 'no_fit') tellReason(choice.best.refusal.code)
  return fail([...unsentLines(choice, want), DRY_RUN_WORDS].join('\n'))
}

/** `avow-sandbox want` against the folder and printer given, true once it booked. */
export async function runWant(args: readonly string[], io: WantCommandIo): Promise<boolean> {
  const fail = (message: string) => {
    io.err(message)
    return false
  }
  const split = splitSetupFlags(args)
  if ('error' in split) return fail(split.error)
  const want = readWantArgs(split.rest, BigInt(Math.floor(Date.now() / 1000)))
  if ('error' in want) return fail(want.error)
  if (io.dryRun) return dryWant(want, split.draft, io)
  const { store, signal } = io
  const reach = io.fetch ? { fetch: io.fetch } : {}
  // A folder with no agent sets a business up for the want first, then books it.
  // A setup this folder started for the same want is carried on, so one the person approved is
  // never proposed again.
  if (!(await loadAgentItem(store))) {
    const resumed = await resumeKeptSetup(io, want)
    const ready = resumed === 'none' ? await setUpForWant(io, want, split.draft) : resumed
    if (ready !== true) return fail(ready.join('\n'))
  }
  const services = await sandboxServices({ store, ...reach })
  // The want a setup was started for is forgotten before it books, so it books once. A setup that
  // approved one booking funds exactly that booking, and a different want books on its own.
  const kept = await loadPendingWant(store)
  if (kept) await savePendingWant(store, null)
  if (kept?.booked && sameWant(kept.want, want)) {
    io.out('Booking the one booking your person approved, with the mandate check run again first.')
    const ended = await bookSetupBooking(services, kept.booked, {
      store,
      ...reach,
      signal,
      ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
      onStep: (step) => io.out(stepLine(step)),
    })
    const told = approvedBookingAnswer(
      ended,
      BigInt(Math.floor(Date.now() / 1000)),
      want.offsetMinutes,
    )
    tell(
      ended.kind === 'unapproved'
        ? { status: 'booking_unapproved' }
        : {
            status: told.isError ? 'not_booked' : 'booked',
            order: ended.outcome.order.orderId,
            orderStatus: ended.outcome.order.status,
            commitmentId: ended.booked.booking.commitmentId,
            reserved: usd(ended.booked.booking.reserve),
            link: orderLink(ended.outcome.order),
            receipt: orderReceipt(ended.outcome.order),
          },
    )
    if (told.isError) {
      if (ended.kind !== 'unapproved' && !ended.outcome.ok) tellReason(ended.outcome.reason)
      return fail(told.text)
    }
    io.out(told.text)
    return true
  }
  const outcome = await services.want(want, {
    signal,
    ...(io.pollEvery ? { pollEvery: io.pollEvery } : {}),
    onChoice: (choice) =>
      io.out(
        choice.kind === 'bargain'
          ? `Bargaining. ${bargainStartWords(choice, want)}`
          : `Booking. ${candidateWords(choice.candidate, want)}`,
      ),
    onThreadStep: (step) => {
      if (step.step === 'reserved')
        io.out('Funded the agreed terms. Waiting for the seller to accept.')
    },
    onStep: (step) => io.out(stepLine(step)),
  })
  const now = BigInt(Math.floor(Date.now() / 1000))
  if (outcome.kind === 'bargained') {
    tell(bargainFacts(outcome.choice, outcome.outcome.order, want, now, usd))
    const said = bargainedLines(outcome.choice, outcome.outcome, want, now).join('\n')
    if (bargainReceipt(outcome.outcome.order, now)) {
      io.out(said)
      return true
    }
    return fail(said)
  }
  const lines = wantOutcomeLines(outcome, want, now)
  if (outcome.kind === 'booked') {
    tell(wantFacts(outcome.choice, outcome.outcome.order, now, usd))
    if (!outcome.outcome.ok) tellReason(outcome.outcome.reason)
  } else {
    tell(wantFacts(outcome, null, now, usd))
    if (outcome.kind !== 'no_fit') tellReason(outcome.best.refusal.code)
  }
  if (outcome.kind === 'booked' && wantReceipt(outcome.outcome.order)) {
    io.out(lines.join('\n'))
    return true
  }
  return fail(lines.join('\n'))
}
