import type { NegotiationMove, ServiceOfferVersion } from '@avow-finance/spec'
import type { SandboxServices } from '../sandbox/services.js'
import type { ThreadBuyOutcome, ThreadBuyStep } from '../sandbox/thread-buying.js'
import { DRY_RUN_WORDS, tell, tellReason } from './cli-output.js'
import { moveFacts, threadFacts } from './services.js'
import {
  type MoveNames,
  readCounterArgs,
  readProposalArgs,
  refused,
  stands,
  termsWords,
  threadMoveTools,
  threadOutcomeSentence,
} from './thread-tools.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The thread order commands, `negotiate`, `counter` and `accept`, which run the MCP server's thread
 * tools from a terminal. A command exits once it answers, so it never sees a thread through past
 * the move it made. With a dry run each runs the SDK's check of the move and signs and sends
 * nothing.
 */

/** The buyer's next moves as a terminal names them. */
const COMMAND_MOVES: MoveNames = { counter: 'counter', accept: 'accept', withdraw: 'withdraw' }

/** The flags that name a move's terms, as the thread tools' inputs. */
const TERM_FLAGS: Record<string, string> = {
  '--price': 'unit_price',
  '--quantity': 'quantity',
  '--lead-hours': 'lead_hours',
}

/**
 * A command's flags read in pairs: each term flag as a tool's input, and each of `more` as the text
 * it gives, or the reason one doesn't read.
 */
function readFlags(
  flags: readonly string[],
  command: string,
  more: readonly string[] = [],
): { terms: Record<string, unknown>; more: Record<string, string> } {
  const terms: Record<string, unknown> = {}
  const given: Record<string, string> = {}
  for (let i = 0; i < flags.length; i += 2) {
    const flag = flags[i] as string
    const value = flags[i + 1]
    if (more.includes(flag)) {
      if (value === undefined || value.startsWith('--'))
        throw new RangeError(`${flag} needs a value`)
      given[flag] = value
      continue
    }
    const name = TERM_FLAGS[flag]
    if (!name) throw new RangeError(`${command} doesn't take ${flag}`)
    if (value === undefined || !/^[0-9]+(\.[0-9]+)?$/.test(value)) {
      throw new RangeError(`${flag} takes a number`)
    }
    terms[name] = Number(value)
  }
  return { terms, more: given }
}

/** A thread command's flags as the counter-offer tool's inputs, or the reason they don't read. */
export function readCounterFlags(args: readonly string[]): Record<string, unknown> {
  const [order, ...flags] = args
  if (!order || order.startsWith('--')) throw new RangeError('counter takes <order> and a flag')
  return { order, ...readFlags(flags, 'counter').terms }
}

/** What `negotiate` takes: a thread order to carry on, or an offer file and the first proposal. */
export function readNegotiateFlags(
  args: readonly string[],
): { order: string } | { offer: string; proposal: Record<string, unknown> } {
  const [first, ...rest] = args
  if (first && !first.startsWith('--')) {
    if (rest.length > 0) throw new RangeError('negotiate <order> takes nothing more')
    return { order: first }
  }
  const read = readFlags(args, 'negotiate', ['--offer'])
  const offer = read.more['--offer']
  if (!offer) throw new RangeError('negotiate needs --offer, the file the supplier gave you')
  return { offer, proposal: read.terms }
}

const nowSeconds = () => BigInt(Math.floor(Date.now() / 1000))

/** Answers a tool would give, printed for a terminal, exiting 1 on a refusal. */
function print(answer: ToolAnswer): void {
  tell(answer.structured)
  if (answer.isError) {
    if (typeof answer.structured.reason === 'string') tellReason(answer.structured.reason)
    console.error(answer.text)
    process.exit(1)
  }
  console.log(answer.text)
}

/**
 * Runs a move's check for a dry run: says the move that passed and that nothing was sent, or the
 * refusal the move itself would meet, with the same words and exit code.
 */
async function dryRun(check: () => Promise<NegotiationMove>, passed: string): Promise<void> {
  let move: NegotiationMove
  try {
    move = await check()
  } catch (error) {
    const answer = refused(error)
    if (!answer) throw error
    return print(answer)
  }
  tell({ wouldSend: moveFacts(move) })
  console.log(
    `${passed}, ${termsWords(move)}, passed the thread's rules and this side's mandate. ${DRY_RUN_WORDS}`,
  )
}

/** `avow-sandbox counter <order> [--price <dollars>] [--quantity <n>] [--lead-hours <h>]`. */
export async function counterCommand(
  args: readonly string[],
  services: () => Promise<SandboxServices>,
  dry = false,
): Promise<void> {
  const flags = readCounterFlags(args)
  if (!dry) return print(await threadMoveTools(services, { carryOn: false }).counter(flags))
  const { orderId, change } = readCounterArgs(flags)
  tell({ order: orderId })
  return dryRun(
    async () => (await services()).checkCounterOffer(orderId, change),
    `A counter-offer in thread ${orderId}`,
  )
}

/** `avow-sandbox accept <order>`, which accepts the open proposal in a thread order. */
export async function acceptCommand(
  args: readonly string[],
  services: () => Promise<SandboxServices>,
  dry = false,
): Promise<void> {
  const [order, ...rest] = args
  if (!order || rest.length > 0) throw new RangeError('accept takes <order>')
  if (!dry) return print(await threadMoveTools(services, { carryOn: false }).accept({ order }))
  tell({ order })
  return dryRun(
    async () => (await services()).checkAcceptance(order),
    `Accepting the open proposal in thread ${order}`,
  )
}

/**
 * `avow-sandbox negotiate --offer <file> [--quantity n] [--price <dollars>] [--lead-hours <h>]`,
 * or `negotiate <order>` to carry on a thread this agent opened. It prints each step, and exits 1
 * when the proposal is refused or the thread ends with nothing committed. A dry run checks a new
 * proposal as `negotiate` would before it signs it, or reads where a thread stands, and funds
 * nothing either way.
 */
export async function negotiateCommand(
  args: readonly string[],
  o: {
    services: () => Promise<SandboxServices>
    readOffer: (file: string) => ServiceOfferVersion
    signal?: AbortSignal
    dryRun?: boolean
  },
): Promise<void> {
  const read = readNegotiateFlags(args)
  const mine = await o.services()
  if (o.dryRun) {
    if ('order' in read) {
      const { order, problem } = await mine.readThread(read.order)
      tell(threadFacts(order, nowSeconds()))
      if (problem) {
        tellReason(problem)
        console.error(`The thread doesn't replay (${problem}), so don't act on it.`)
        process.exit(1)
      }
      console.log(
        `${stands(order)} ${order.status === 'agreed' ? 'Carrying it on would fund the agreed terms once they pass your mandate again.' : 'Carrying it on would wait on the thread as it stands.'} ${DRY_RUN_WORDS}`,
      )
      return
    }
    const offer = o.readOffer(read.offer)
    tell({ supplier: offer.supplier, item: offer.item.name })
    return dryRun(
      () => mine.checkProposal({ offer, ...readProposalArgs(read.proposal) }),
      `Opening a thread order on ${offer.item.name} from ${offer.supplier} with a proposal of`,
    )
  }
  const onStep = (step: ThreadBuyStep) => {
    if (step.step === 'opened')
      console.log(`Opened thread order ${step.order.orderId}. ${stands(step.order)}`)
    else if (step.step === 'agreed') console.log('Agreed. Checking the terms and funding them.')
    else if (step.step === 'reserved') console.log('Funded. Waiting for the seller to accept.')
    else console.log('Accepted.')
  }
  let outcome: ThreadBuyOutcome
  try {
    outcome = await mine.negotiate({
      ...('order' in read
        ? { resume: read.order }
        : { offer: o.readOffer(read.offer), ...readProposalArgs(read.proposal) }),
      onStep,
      ...(o.signal ? { signal: o.signal } : {}),
    })
  } catch (error) {
    const answer = refused(error)
    if (!answer) throw error
    return print(answer)
  }
  tell({
    ...threadFacts(outcome.order, nowSeconds()),
    committed: outcome.ok,
    ended: outcome.ok ? 'accepted' : outcome.turn === 'buyer' ? null : outcome.reason,
  })
  const said = threadOutcomeSentence(outcome, COMMAND_MOVES)
  if (!outcome.ok && outcome.turn === 'buyer') {
    console.log(`${said} Then run negotiate ${outcome.order.orderId} to carry it on.`)
    return
  }
  if (!outcome.ok) tellReason(outcome.reason)
  print({ text: said, structured: {}, isError: !outcome.ok })
}
