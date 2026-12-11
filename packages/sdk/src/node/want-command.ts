import { type ServiceBuyStep, sandboxServices } from '../sandbox/services.js'
import { setUpAvow, setupLinkWaitsSentence } from '../sandbox/setup-request.js'
import { loadAgentItem } from '../sandbox/store.js'
import { type Want, wantReceipt } from '../sandbox/want.js'
import { proposeForWant } from '../sandbox/want-setup.js'
import { fileStore } from './platform.js'
import { orderSentence } from './services.js'
import { candidateWords, readWantArgs, wantOutcomeLines } from './want.js'
import { bargainedLines, bargainReceipt, bargainStartWords } from './want-bargain.js'
import { readWantDraft, relayLines, unproposedLines } from './want-setup.js'

/**
 * `avow-sandbox want` from a terminal. It reads the want from flags, sets a business up first from
 * a folder with no agent, waiting in the foreground for the person's passkey, and then books
 * through the SDK's `want` and prints what came of it. The words it prints come from `want.ts` and
 * `want-setup.ts`, and this file only wires them to the terminal.
 */

const fail = (message: string): never => {
  console.error(message)
  process.exit(1)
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

/** The flags a want with no business drafts its setup from, apart from the want's own. */
const SETUP_FLAGS: Record<string, 'business_name' | 'country' | 'name'> = {
  '--business': 'business_name',
  '--country': 'country',
  '--name': 'name',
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
  store: ReturnType<typeof fileStore>,
  want: Want,
  args: Record<string, string>,
  signal: AbortSignal,
): Promise<true | string[]> {
  if (args.business_name === undefined || args.country === undefined) {
    return [
      'This folder has no agent, so want sets a business up first. Give --business <legal name> and --country <two letters>, and --name for this agent if you like.',
    ]
  }
  const draft = readWantDraft(args)
  if ('ask' in draft) return [draft.ask]
  if ('error' in draft) return [draft.error]
  const choice = await proposeForWant(want, draft, { store })
  if (choice.kind !== 'propose') return unproposedLines(choice, want)
  console.log(`The best fit is this. ${candidateWords(choice.candidate, want)}`)
  await setUpAvow({
    store,
    proposal: choice.proposal,
    forWant: true,
    signal,
    onEvent: (event) => {
      if (event.type === 'asked') {
        console.log(
          [
            '',
            `  Pairing code  ${event.pairingCode}`,
            '',
            "Send your person this, and wait while they approve. The approval moves no money by itself, and they can change any limit on the page first, which also sets how much this agent's key can move in a day.",
            '',
            ...relayLines(choice, want, event).map((line) => `  ${line}`),
            '',
            `${setupLinkWaitsSentence(event.earlierLink, event.expiresAt, want.offsetMinutes)} Once it's approved, this books the want with the mandate check run again first.`,
          ].join('\n'),
        )
      } else if (event.type === 'executing') {
        console.log(
          "Approved. Avow is carrying the setup out, and the agent holds nothing until it's done.",
        )
      } else if (event.type === 'active') {
        console.log(`Set up ${event.businessId}. Picking up the agent's authority.`)
      }
    },
  })
  return true
}

/**
 * `avow-sandbox want --what <words> --quantity <n> --by <time> --max-total <dollars>`. Finds the
 * standing offers that fit, checks them against the agent's mandate and books the best that
 * passes, or says what needs approval. It approves nothing and asks for nothing. From a folder with
 * no agent it takes `--business`, `--country` and `--name`, proposes a setup built from the best
 * test seller's fit, waits for the person's passkey to approve it, and then books the same way.
 */
export async function wantCommand(args: readonly string[]): Promise<void> {
  const split = splitSetupFlags(args)
  if ('error' in split) return fail(split.error)
  const want = readWantArgs(split.rest, BigInt(Math.floor(Date.now() / 1000)))
  if ('error' in want) return fail(want.error)
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const store = fileStore()
  // A folder with no agent sets a business up for the want first, then books it the same way.
  if (!(await loadAgentItem(store))) {
    const ready = await setUpForWant(store, want, split.draft, stop.signal)
    if (ready !== true) return fail(ready.join('\n'))
  }
  const services = await sandboxServices({ store })
  const outcome = await services.want(want, {
    signal: stop.signal,
    onChoice: (choice) =>
      console.log(
        choice.kind === 'bargain'
          ? `Bargaining. ${bargainStartWords(choice, want)}`
          : `Booking. ${candidateWords(choice.candidate, want)}`,
      ),
    onThreadStep: (step) => {
      if (step.step === 'reserved')
        console.log('Funded the agreed terms. Waiting for the seller to accept.')
    },
    onStep: (step) => console.log(stepLine(step)),
  })
  if (outcome.kind === 'bargained') {
    const now = BigInt(Math.floor(Date.now() / 1000))
    const said = bargainedLines(outcome.choice, outcome.outcome, want, now).join('\n')
    if (bargainReceipt(outcome.outcome.order, now)) {
      console.log(said)
      return
    }
    return fail(said)
  }
  const lines = wantOutcomeLines(outcome, want)
  if (outcome.kind === 'booked' && wantReceipt(outcome.outcome.order)) {
    console.log(lines.join('\n'))
    return
  }
  fail(lines.join('\n'))
}
