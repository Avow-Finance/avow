import type { Hex } from 'viem'
import type { SandboxAuctions } from '../sandbox/auctions.js'
import { micros } from '../sandbox/terms.js'
import {
  auctionRefusalSentence,
  awardDeclinedSentence,
  awardOrderedLines,
  keptSentence,
  outcomeSentence,
} from './auction-words.js'
import { type Namer, namerFrom, type TestBusinesses } from './business-words.js'
import { refusalCodeOf, withNextStep } from './next-step.js'
import { askedLine } from './person-words.js'

/**
 * The auction commands, `tender`, `auction` and `bid`. Each posts or bids once and exits, and each
 * given only a notice's digest reads where that notice stands, which is also what makes Avow's
 * award once bidding has closed. `tender <notice> --order` and `bid <notice> --order` place the one
 * order an award for the agent's key lets through and see it through, and `bid <notice> --decline`
 * hands the award the agent's bid won to the next bid. None of them awards, declines for a person
 * or picks a bid.
 */

/** A notice's digest, as a tool or a command takes it. */
export const NOTICE_HASH = /^0x[0-9a-fA-F]{64}$/
/** An offer version's id, as `offer list` and the `offers` tool show it. */
export const OFFER_ID = /^0x[0-9a-fA-F]{64}$/

/** The flags a command was given, each with its value, or the reason they don't read. */
function flagsOf(args: readonly string[], command: string, known: readonly string[]) {
  const given: Record<string, string> = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    if (!known.includes(flag)) throw new RangeError(`${command} doesn't take ${flag}`)
    if (value === undefined || value.startsWith('--')) throw new RangeError(`${flag} needs a value`)
    given[flag] = value
  }
  return given
}

const need = (given: Record<string, string>, flag: string, command: string): string => {
  const value = given[flag]
  if (value === undefined) throw new RangeError(`${command} needs ${flag}`)
  return value
}

function count(text: string, flag: string): number {
  if (!/^[1-9][0-9]*$/.test(text)) throw new RangeError(`${flag} takes a whole number`)
  return Number(text)
}

function dollars(text: string, flag: string): bigint {
  if (!/^[0-9]+(\.[0-9]{1,2})?$/.test(text))
    throw new RangeError(`${flag} takes dollars, such as 40 or 12.50`)
  return micros(Number(text), flag.slice(2))
}

/** How long a notice takes bids for, from `--open-minutes`, or the default when it's left out. */
const openFor = (given: Record<string, string>): { openFor?: bigint } =>
  given['--open-minutes'] === undefined
    ? {}
    : { openFor: BigInt(count(given['--open-minutes'], '--open-minutes')) * 60n }

/** What `tender` takes: a tender to post, a notice's digest to read, or one to order under. */
export function readTenderArgs(args: readonly string[], now: bigint) {
  const [first, ...rest] = args
  if (first && NOTICE_HASH.test(first)) {
    const notice = first.toLowerCase() as Hex
    if (rest.length === 1 && rest[0] === '--order') return { order: notice }
    if (rest.length > 0) throw new RangeError('tender <notice> takes nothing more but --order')
    return { read: notice }
  }
  const command = 'tender'
  const given = flagsOf(args, command, [
    '--item',
    '--quantity',
    '--deliver-in-hours',
    '--invite',
    '--ceiling',
    '--open-minutes',
  ])
  return {
    tender: {
      item: need(given, '--item', command),
      quantity: count(need(given, '--quantity', command), '--quantity'),
      deliverBy:
        now +
        BigInt(count(need(given, '--deliver-in-hours', command), '--deliver-in-hours')) * 3600n,
      suppliers: need(given, '--invite', command)
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
      ...(given['--ceiling'] === undefined
        ? {}
        : { ceiling: dollars(given['--ceiling'], '--ceiling') }),
      ...openFor(given),
    },
  }
}

/** What `auction` takes: an auction to post, or a notice's digest to read. */
export function readAuctionArgs(args: readonly string[]) {
  const [first, ...rest] = args
  if (first && NOTICE_HASH.test(first)) {
    if (rest.length > 0) throw new RangeError('auction <notice> takes nothing more')
    return { read: first.toLowerCase() as Hex }
  }
  const command = 'auction'
  const given = flagsOf(args, command, ['--offer', '--units', '--floor', '--open-minutes'])
  const offer = need(given, '--offer', command)
  if (!OFFER_ID.test(offer)) throw new RangeError('--offer takes the id offer list shows')
  return {
    auction: {
      offer: offer.toLowerCase() as Hex,
      units: count(need(given, '--units', command), '--units'),
      floor: dollars(need(given, '--floor', command), '--floor'),
      ...openFor(given),
    },
  }
}

/**
 * What `bid` takes: a notice's digest, then a price on an auction or an offer on a tender, or
 * `--order` or `--decline` once an award stands.
 */
export function readBidArgs(args: readonly string[]) {
  const [notice, ...rest] = args
  if (!notice || !NOTICE_HASH.test(notice))
    throw new RangeError("bid takes a notice's digest first")
  const noticeHash = notice.toLowerCase() as Hex
  if (rest.length === 0) return { read: noticeHash }
  if (rest.length === 1 && rest[0] === '--order') return { order: noticeHash }
  if (rest.length === 1 && rest[0] === '--decline') return { decline: noticeHash }
  const given = flagsOf(rest, 'bid', ['--price', '--offer'])
  if ((given['--price'] === undefined) === (given['--offer'] === undefined)) {
    throw new RangeError('bid takes --price <dollars> on an auction or --offer <id> on a tender')
  }
  if (given['--offer'] !== undefined) {
    if (!OFFER_ID.test(given['--offer']))
      throw new RangeError('--offer takes the id offer list shows')
    return { bid: { noticeHash, offer: given['--offer'].toLowerCase() as Hex } }
  }
  return { bid: { noticeHash, unitPrice: dollars(given['--price'] as string, '--price') } }
}

/** How a command prints, which a test replaces. */
export interface AuctionCommandIo {
  auctions: () => Promise<SandboxAuctions>
  /** Avow's test sellers by business id, each with the name the sandbox lists. */
  testBusinesses: () => Promise<TestBusinesses>
  now: () => bigint
  print: (line: string) => void
  fail: (line: string) => void
}

async function run(io: AuctionCommandIo, step: (a: SandboxAuctions) => Promise<string>) {
  try {
    io.print(await step(await io.auctions()))
  } catch (error) {
    const said = auctionRefusalSentence(error, io.now())
    if (said === null) throw error
    io.fail(withNextStep(said, refusalCodeOf(error)))
  }
}

/**
 * Orders under the award standing for this agent's key and sees the order through, saying each
 * step as it's taken. Running it again carries the same order on.
 */
async function orderUnder(a: SandboxAuctions, notice: Hex, io: AuctionCommandIo): Promise<string> {
  const ordered = await a.orderAward(notice, {
    onStep: (step) => {
      if (step.step === 'opened') {
        io.print(
          `Ordered under the award on ${notice}, as order ${step.order.orderId}. Waiting on the supplier.`,
        )
      }
      if (step.step === 'agreed') io.print('The supplier agreed. Reserving under your mandate.')
      if (step.step === 'asked') io.print(askedLine(step.asked))
    },
  })
  const named = await namerFrom(io.testBusinesses)
  return said(awardOrderedLines(ordered, io.now(), named.name), named)
}

/** Where a notice stands, with each business it names as the sandbox names it. */
async function outcomeOf(a: SandboxAuctions, notice: Hex, io: AuctionCommandIo): Promise<string> {
  const seen = await a.outcome(notice)
  const named = await namerFrom(io.testBusinesses)
  return said([outcomeSentence(seen, io.now(), named.name)], named)
}

/** Lines that named businesses, then what the namer adds after them. */
const said = (lines: string[], named: Namer): string => [...lines, ...named.words()].join(' ')

/**
 * `avow-sandbox tender --item <name> --quantity <n> --deliver-in-hours <h> --invite <id,...>
 * [--ceiling <dollars>] [--open-minutes <m>]`, `tender <notice>` to read where it stands, or
 * `tender <notice> --order` to order under the award.
 */
export function tenderCommand(args: readonly string[], io: AuctionCommandIo): Promise<void> {
  const read = readTenderArgs(args, io.now())
  return run(io, async (a) =>
    'order' in read
      ? orderUnder(a, read.order, io)
      : 'read' in read
        ? outcomeOf(a, read.read, io)
        : keptSentence(await a.postTender(read.tender), io.now()),
  )
}

/**
 * `avow-sandbox auction --offer <id> --units <n> --floor <dollars> [--open-minutes <m>]`, or
 * `auction <notice>` to read where it stands.
 */
export function auctionCommand(args: readonly string[], io: AuctionCommandIo): Promise<void> {
  const read = readAuctionArgs(args)
  return run(io, async (a) =>
    'read' in read
      ? outcomeOf(a, read.read, io)
      : keptSentence(await a.postAuction(read.auction), io.now()),
  )
}

/**
 * `avow-sandbox bid <notice> --price <dollars>` on an auction, `bid <notice> --offer <id>` on a
 * tender, `bid <notice>` to read where the notice stands for this agent's bid, `bid <notice>
 * --order` to order under an auction's award as its winning buyer, or `bid <notice> --decline` to
 * hand the award this agent's bid won to the next bid.
 */
export function bidCommand(args: readonly string[], io: AuctionCommandIo): Promise<void> {
  const read = readBidArgs(args)
  return run(io, async (a) => {
    if ('order' in read) return orderUnder(a, read.order, io)
    if ('decline' in read) return awardDeclinedSentence(await a.declineAward(read.decline))
    return 'read' in read
      ? outcomeOf(a, read.read, io)
      : keptSentence(await a.bid(read.bid), io.now())
  })
}
