import { formatUsd } from '@avow-finance/spec'
import type { Hex } from 'viem'
import {
  type AwardRead,
  awardReadBefore,
  readAfterClose,
  type SandboxAuctions,
} from '../sandbox/auctions.js'
import { micros } from '../sandbox/terms.js'
import {
  auctionRefusalSentence,
  awardDeclinedSentence,
  awardOrderedFacts,
  awardOrderedLines,
  keptSentence,
  noticeFacts,
  outcomeFacts,
  outcomeSentence,
} from './auction-words.js'
import { type Namer, namerFrom, type TestBusinesses } from './business-words.js'
import {
  DRY_RUN_FLAG,
  DRY_RUN_WORDS,
  reasonOf,
  seconds,
  tell,
  tellReason,
  usd,
} from './cli-output.js'

/**
 * The auction commands, `tender`, `auction` and `bid`. Each posts or bids once and exits, and each
 * given only a notice's digest reads where that notice stands, which is also what makes Avow's
 * award once bidding has closed. `tender <notice> --order` and `bid <notice> --order` place the one
 * order an award for the agent's key lets through and see it through, and `bid <notice> --decline`
 * hands the award the agent's bid won to the next bid. None of them awards, declines for a person
 * or picks a bid.
 *
 * A dry run of a post, a bid or an order under an award runs the SDK's check of it, which signs,
 * keeps and sends nothing. Reading a notice and declining an award have no dry run, since a read
 * after the close is what makes Avow's award and a decline is the agent's own choice to send. A
 * dry run of a bid or of an order under an award still reads the notice, so it says what that read
 * showed of the award, or that it came after the close.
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
  /** Whether to run the checks alone, with nothing signed, kept or sent. */
  dryRun?: boolean
}

async function run(io: AuctionCommandIo, step: (a: SandboxAuctions) => Promise<string>) {
  try {
    io.print(await step(await io.auctions()))
  } catch (error) {
    const said = auctionRefusalSentence(error, io.now())
    if (said === null) throw error
    const code = reasonOf(error)
    if (code) tellReason(code)
    // A check refused after its read still says what the read showed, or that it came after
    // the close, since either way the read may have made Avow's award.
    const read = awardReadBefore(error)
    const after = io.dryRun && !read && readAfterClose(error)
    if (after) tell({ readAfterClose: true })
    io.fail(
      [said, ...(read ? awardReadSaid(read) : []), ...(after ? [READ_AFTER_CLOSE] : [])].join(' '),
    )
  }
}

/** What a dry run says when it refused after reading a notice Avow answered as closed. */
export const READ_AFTER_CLOSE =
  "This dry run read the notice after its close, and a read after the close may have made Avow's award."

/**
 * Says what a dry run's read of a notice showed of its award, in the document and in a line, as
 * the signed award states it: when Avow made it, and until when its window runs while it does.
 * It never says whose read made the award, which no reader can tell.
 */
function awardReadSaid(read: AwardRead): string[] {
  tell({
    awardedAt: seconds(read.awardedAt),
    awardExpiresAt: seconds(read.expiresAt),
    awardWindowRunning: read.windowRunning,
  })
  const at = (unix: bigint) => new Date(Number(unix) * 1000).toISOString()
  return [
    `The award was made at ${at(read.awardedAt)}.${read.windowRunning ? ` Its window is running, until ${at(read.expiresAt)}.` : ''}`,
  ]
}

/** Refuses a dry run of a form that has none, before anything is read. */
function noDryRun(io: AuctionCommandIo, form: string, why: string): void {
  if (io.dryRun)
    throw new RangeError(`${form} takes no ${DRY_RUN_FLAG}, since ${why}. Nothing ran.`)
}

/**
 * Orders under the award standing for this agent's key and sees the order through, saying each
 * step as it's taken. Running it again carries the same order on.
 */
async function orderUnder(a: SandboxAuctions, notice: Hex, io: AuctionCommandIo): Promise<string> {
  if (io.dryRun) return wouldOrderUnder(a, notice)
  const ordered = await a.orderAward(notice, {
    onStep: (step) => {
      if (step.step === 'opened') {
        io.print(
          `Ordered under the award on ${notice}, as order ${step.order.orderId}. Waiting on the supplier.`,
        )
      }
      if (step.step === 'agreed') io.print('The supplier agreed. Reserving under your mandate.')
    },
  })
  const named = await namerFrom(io.testBusinesses)
  tell(awardOrderedFacts(ordered, io.now(), named.name, usd))
  return said(awardOrderedLines(ordered, io.now(), named.name), named)
}

/**
 * What ordering under the award would do, from the SDK's check of it. It reads the notice from
 * Avow once, which is also what makes the award once bidding has closed, and signs, keeps and
 * sends nothing.
 */
async function wouldOrderUnder(a: SandboxAuctions, notice: Hex): Promise<string> {
  const checked = await a.checkAwardOrder(notice)
  const m = checked.award.message
  const award = {
    round: m.round,
    supplier: m.supplier,
    quantity: m.quantity,
    unitPrice: usd(m.unitPrice),
    expiresAt: seconds(m.expiresAt),
  }
  const read = [
    'It read the notice from Avow, as reading where it stands does.',
    ...awardReadSaid(checked.read),
  ].join(' ')
  if ('opened' in checked) {
    tell({ notice, award, order: checked.opened, wouldSend: null })
    return `This folder already ordered under the award on ${notice}, as order ${checked.opened}, so a run would carry that order on and open no other. ${read} ${DRY_RUN_WORDS}`
  }
  const { proposal } = checked
  tell({
    notice,
    award,
    order: null,
    wouldSend: {
      kind: 'order_under_award',
      quantity: proposal.quantity,
      unitPrice: usd(proposal.unitPrice),
      total: usd(proposal.unitPrice * BigInt(proposal.quantity)),
    },
  })
  return `An order under the award on ${notice}, ${proposal.quantity} at ${formatUsd(proposal.unitPrice)} a unit from ${m.supplier}, passed the award, the thread's rules and your mandate. A run would send it and reserve once the supplier agrees. ${read} ${DRY_RUN_WORDS}`
}

/** Where a notice stands, with each business it names as the sandbox names it. */
async function outcomeOf(a: SandboxAuctions, notice: Hex, io: AuctionCommandIo): Promise<string> {
  noDryRun(io, 'Reading a notice', "a read after the close is what makes Avow's award")
  const seen = await a.outcome(notice)
  const named = await namerFrom(io.testBusinesses)
  tell({ notice, ...outcomeFacts(seen, usd) })
  return said([outcomeSentence(seen, io.now(), named.name)], named)
}

/** Lines that named businesses, then what the namer adds after them. */
const said = (lines: string[], named: Namer): string => [...lines, ...named.words()].join(' ')

/** A notice or a bid the folder now keeps, said and told. */
function keptSaid(kept: Parameters<typeof keptSentence>[0], io: AuctionCommandIo): string {
  tell(noticeFacts(kept, usd))
  return keptSentence(kept, io.now())
}

/**
 * `avow-sandbox tender --item <name> --quantity <n> --deliver-in-hours <h> --invite <id,...>
 * [--ceiling <dollars>] [--open-minutes <m>]`, `tender <notice>` to read where it stands, or
 * `tender <notice> --order` to order under the award.
 */
export function tenderCommand(args: readonly string[], io: AuctionCommandIo): Promise<void> {
  const read = readTenderArgs(args, io.now())
  return run(io, async (a) => {
    if ('order' in read) return orderUnder(a, read.order, io)
    if ('read' in read) return outcomeOf(a, read.read, io)
    if (!io.dryRun) return keptSaid(await a.postTender(read.tender), io)
    const notice = await a.checkTender(read.tender)
    tell({
      wouldSend: {
        kind: 'tender',
        item: notice.item,
        quantity: notice.quantity,
        deliverBy: seconds(notice.deliverBy),
        suppliers: notice.suppliers,
        ceiling: notice.ceiling === null ? null : usd(notice.ceiling),
        closesAt: seconds(notice.closesAt),
      },
    })
    return `A tender for ${notice.quantity} of ${notice.item}, inviting ${notice.suppliers.join(', ')}, is one Avow takes. Posting checks no mandate, since the award checks yours on each bid as it stands then. ${DRY_RUN_WORDS}`
  })
}

/**
 * `avow-sandbox auction --offer <id> --units <n> --floor <dollars> [--open-minutes <m>]`, or
 * `auction <notice>` to read where it stands.
 */
export function auctionCommand(args: readonly string[], io: AuctionCommandIo): Promise<void> {
  const read = readAuctionArgs(args)
  return run(io, async (a) => {
    if ('read' in read) return outcomeOf(a, read.read, io)
    if (!io.dryRun) return keptSaid(await a.postAuction(read.auction), io)
    const notice = await a.checkAuction(read.auction)
    tell({
      wouldSend: {
        kind: 'auction',
        offer: notice.base,
        units: notice.units,
        floor: usd(notice.floor),
        closesAt: seconds(notice.closesAt),
      },
    })
    return `An auction of ${notice.units} of offer ${notice.base} at or above ${formatUsd(notice.floor)} a unit is one Avow takes, and its version at the floor passed this agent's check of its seller's mandate. ${DRY_RUN_WORDS}`
  })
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
    if ('decline' in read) {
      noDryRun(io, 'Declining an award', 'it only sends the decline')
      const declined = await a.declineAward(read.decline)
      tell({
        notice: declined.noticeHash,
        declined: true,
        award: { round: declined.award.message.round, digest: declined.awardHash },
      })
      return awardDeclinedSentence(declined)
    }
    if ('read' in read) return outcomeOf(a, read.read, io)
    if (!io.dryRun) return keptSaid(await a.bid(read.bid), io)
    const checked = await a.checkBid(read.bid)
    const bid = {
      kind: 'bid',
      notice: checked.bid.noticeHash,
      unitPrice: usd(checked.bid.unitPrice),
      offer: checked.bid.offer,
    }
    const read1 = 'It read the notice from Avow, as a bid does.'
    if (checked.kept) {
      tell({ kept: true, received: checked.received, wouldSend: checked.received ? null : bid })
      return `This folder already keeps a bid of ${formatUsd(checked.bid.unitPrice)} a unit on ${checked.bid.noticeHash}, and a bid can't be taken back or replaced. ${checked.received ? 'Avow receipted it, so a run would send nothing.' : "Avow's answer to it never came back, so a run would send the same bid again."} ${DRY_RUN_WORDS}`
    }
    tell({ kept: false, wouldSend: bid })
    return `A bid of ${formatUsd(checked.bid.unitPrice)} a unit on ${checked.bid.noticeHash} passed the notice's rules, the open bids this folder holds and this agent's own mandate. A bid holds and can't be taken back once it's sent. ${read1} ${DRY_RUN_WORDS}`
  })
}
