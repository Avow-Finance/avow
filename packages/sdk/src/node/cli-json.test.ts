import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  NegotiationMove,
  ServiceOfferVersion,
  ServiceOrder,
  ThreadOrder,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServicePreflight } from '../sandbox/agent.js'
import type { AuctionOutcome } from '../sandbox/auction-reading.js'
import { AuctionRefusal, type SandboxAuctions } from '../sandbox/auctions.js'
import type { LoopOutcome } from '../sandbox/loop.js'
import type { SellerStanding } from '../sandbox/seller-mandate.js'
import type { SandboxServices } from '../sandbox/services.js'
import type { SetupStanding } from '../sandbox/setup-request.js'
import { ThreadMoveRefusal } from '../sandbox/thread-moves.js'
import { h100 } from '../test/want-setup-avow.js'
import { readAskToChangeArgs } from './ask-to-change.js'
import { auctionCommand, bidCommand, READ_AFTER_CLOSE, tenderCommand } from './auction-commands.js'
import {
  commandName,
  DRY_RUN_COMMANDS,
  documentText,
  forgetTold,
  jsonDocument,
  readCommandLine,
  reasonOf,
  takesDryRun,
  tell,
  tellProblem,
  tellReason,
  told,
  usd,
} from './cli-output.js'
import { HELP, HELP_ALL } from './help.js'
import { loopFacts } from './loop.js'
import { searchFacts } from './offer-search.js'
import { salesFacts } from './sales.js'
import { runSellLoop } from './sell-loop.js'
import {
  offerFacts,
  orderCheckFacts,
  orderCheckLines,
  orderFacts,
  threadFacts,
} from './services.js'
import { standingFacts } from './set-up.js'
import { testSellersFacts } from './test-sellers.js'
import { acceptCommand, counterCommand, negotiateCommand } from './thread-commands.js'
import { wantFacts } from './want.js'

/**
 * What `--json` prints and what `--dry-run` leaves alone, for every command the command line
 * runs. A command with fakes to hand runs whole and its document's facts are read back. A command
 * that reaches Avow through the folder alone has the builder of its facts pinned here instead, and
 * the built command line is run for what needs no network.
 */

const NOW = 1_800_000_000n
const HASH = `0x${'ab'.repeat(32)}` as Hex
const OFFER = `0x${'cd'.repeat(32)}` as Hex
const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node', 'cli.js')

/** Every amount a document carries is a decimal string of dollars, never a number of them. */
const AMOUNT_KEYS =
  /^(price|reserve|reserved|unitPrice|total|floor|ceiling|amount|held|lateCharge|reserveEach|listedUnitPrice|openingUnitPrice|reserveAtMost|asked|budget|winningUnitPrice|winningTotal|to|per_commitment|at_once|in_period)$/
function amountsAreDecimalStrings(value: unknown, key = ''): void {
  if (Array.isArray(value)) {
    for (const v of value) amountsAreDecimalStrings(v, key)
    return
  }
  if (value !== null && typeof value === 'object') {
    // A change's reasons sit under the names of the amounts they explain, and are words.
    for (const [k, v] of Object.entries(value)) if (k !== 'reasons') amountsAreDecimalStrings(v, k)
    return
  }
  if (AMOUNT_KEYS.test(key) && value !== null) {
    expect(value, key).toEqual(expect.stringMatching(/^-?[0-9]+\.[0-9]{2,6}$/))
  }
}

/**
 * The fields of a document that name something by a 32-byte digest: an offer, a notice, a
 * commitment, a transaction or an award. A key is 32 bytes of hex too, so any other field that
 * holds one fails the test that reads it.
 */
const DIGEST_FIELDS = new Set(['offer', 'notice', 'commitmentId', 'transaction', 'digest'])
function holdsNoKey(value: unknown, key = ''): void {
  if (Array.isArray(value)) {
    for (const v of value) holdsNoKey(v, key)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) holdsNoKey(v, k)
    return
  }
  if (typeof value === 'string' && /(0x)?[0-9a-fA-F]{64}/.test(value)) {
    expect(DIGEST_FIELDS.has(key), `${key} holds 32 bytes of hex`).toBe(true)
  }
}

/** The facts told since the last `forgetTold`, checked to go through JSON as they are. */
function result(): Record<string, unknown> {
  const facts = told().result
  amountsAreDecimalStrings(facts)
  holdsNoKey(facts)
  // A bigint or anything else JSON can't write would throw here, as it would when the process exits.
  return JSON.parse(JSON.stringify(facts))
}

beforeEach(() => forgetTold())

describe('the flags every command reads', () => {
  it('reads --json and --dry-run from anywhere and leaves the command its own arguments', () => {
    expect(readCommandLine(['want', '--what', 'x', '--json', '--quantity', '2'])).toEqual({
      args: ['want', '--what', 'x', '--quantity', '2'],
      json: true,
      dryRun: false,
    })
    expect(readCommandLine(['--dry-run', 'bid', HASH, '--price', '3'])).toEqual({
      args: ['bid', HASH, '--price', '3'],
      json: false,
      dryRun: true,
    })
    expect(readCommandLine(['verify', 'link'])).toMatchObject({ json: false, dryRun: false })
  })

  it('names a command by its words, so a document says which one printed it', () => {
    expect(commandName(['want', '--what', 'x'])).toBe('want')
    expect(commandName(['offer', 'publish', '--name', 'x'])).toBe('offer publish')
    expect(commandName(['set-up', 'status'])).toBe('set-up status')
    expect(commandName(['set-up', '--proposal', 'p.json'])).toBe('set-up')
    expect(commandName(['mcp', 'add', 'config'])).toBe('mcp add')
    expect(commandName(['try', 'limits'])).toBe('try limits')
    expect(commandName([])).toBe('start')
    expect(commandName(['--scripted'])).toBe('start')
    expect(commandName(['--help'])).toBe('help')
  })

  it('writes an amount as a decimal string of dollars, exact to the micro', () => {
    expect(usd(384_000_000n)).toBe('384.00')
    expect(usd(12_500_000n)).toBe('12.50')
    expect(usd(1n)).toBe('0.000001')
    expect(usd(1_234_567_890_123n)).toBe('1234567.890123')
    expect(usd(-2_050_000n)).toBe('-2.05')
    expect(usd(0n)).toBe('0.00')
  })

  it('reads a reason code from the refusals the SDK throws, and from nothing else', () => {
    expect(reasonOf(new AuctionRefusal('auction.below_floor', 'notice', 'x'))).toBe(
      'auction.below_floor',
    )
    expect(reasonOf(new ThreadMoveRefusal('order.out_of_step', 'thread', 'x'))).toBe(
      'order.out_of_step',
    )
    // A code with a digit in it is a reason code like any other.
    expect(reasonOf({ code: 'mandate.ap2_mismatch' })).toBe('mandate.ap2_mismatch')
    expect(reasonOf(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBeNull()
    expect(reasonOf(new Error('x'))).toBeNull()
    expect(reasonOf('mandate.expired')).toBeNull()
  })

  it('builds one document with the same envelope whatever the command', () => {
    tell({ status: 'would_book', order: null })
    expect(jsonDocument('want', true, 0)).toEqual({
      command: 'want',
      ok: true,
      dryRun: true,
      result: { status: 'would_book', order: null },
    })
    tellReason('mandate.over_commitment_cap')
    tellProblem("Your agent's check refuses it.")
    expect(jsonDocument('want', false, 1)).toEqual({
      command: 'want',
      ok: false,
      dryRun: false,
      result: { status: 'would_book', order: null },
      error: { message: "Your agent's check refuses it.", code: 'mandate.over_commitment_cap' },
    })
  })

  it('prints a document whatever a command told, a bigint or a fact JSON cannot write among them', () => {
    tell({ reserve: 26_400_000n, nested: { until: 1_800_000_000n } })
    expect(JSON.parse(documentText(jsonDocument('want', false, 0)))).toEqual({
      command: 'want',
      ok: true,
      dryRun: false,
      result: { reserve: '26400000', nested: { until: '1800000000' } },
    })
    forgetTold()
    const loop: Record<string, unknown> = {}
    loop.self = loop
    tell({ loop })
    tellProblem('The order lapsed.')
    const printed = JSON.parse(documentText(jsonDocument('order', true, 1)))
    expect(printed).toMatchObject({ command: 'order', ok: false, dryRun: true, result: {} })
    expect(printed.error.message).toMatch(
      /^The order lapsed\.\nThe command's facts couldn't be written as JSON/,
    )
  })

  it('names both flags in the short help and describes them in the full one', () => {
    expect(HELP).toContain('--json')
    expect(HELP).toContain('--dry-run')
    expect(HELP_ALL).toMatch(/^ {2}--json {2,}on any command, prints one JSON document/m)
    const dryRun = HELP_ALL.slice(HELP_ALL.indexOf('  --dry-run'), HELP_ALL.indexOf('  --provider'))
    for (const command of DRY_RUN_COMMANDS) {
      expect(dryRun, command).toMatch(new RegExp(`[ ,]${command}[ ,\\n]`))
    }
    expect(dryRun).toContain('signs, sends and reserves nothing')
    expect(dryRun.replace(/\s+/g, ' ')).toContain("a read after the close makes Avow's award")
  })

  it('hands --dry-run to exactly the commands that take it', () => {
    const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
    // Each command's branch of `main`, from its test of `args[0]` to the next one.
    const branches = source.split(/\n {2}(?=if \(args\[0\] === ')/).slice(1)
    const handed = new Set<string>()
    for (const branch of branches) {
      const body = branch.slice(0, branch.indexOf('\n  const help = helpFor(args)') >>> 0)
      if (!/\bdryRun\b/.test(body)) continue
      const head = body.slice(0, body.indexOf(')'))
      for (const [, name] of head.matchAll(/args\[0\] === '([a-z-]+)'/g)) handed.add(name as string)
    }
    expect([...handed].sort()).toEqual([...DRY_RUN_COMMANDS].sort())
    expect(takesDryRun('want')).toBe(true)
    expect(takesDryRun('connect')).toBe(false)
    expect(takesDryRun(undefined)).toBe(false)
  })
})

/** A thread order with the moves given, as Avow holds one. */
function threadOrder(moves: Partial<NegotiationMove>[], status = 'open'): ThreadOrder {
  return {
    orderId: 'a'.repeat(32),
    status,
    buyer: { businessId: 'buyer', chainId: 42431, lock: `0x${'00'.repeat(19)}c4` },
    thread: {
      base: h100,
      moves: moves.map((m, seq) => ({
        move: {
          seq,
          quantity: 2,
          leadTime: 3600n,
          builtAt: NOW,
          expiry: NOW + 600n,
          ...m,
        },
      })),
    },
  } as unknown as ThreadOrder
}

const proposed: Partial<NegotiationMove> = { side: 'buyer', kind: 'propose', unitPrice: 1_200_000n }
const countered: Partial<NegotiationMove> = {
  side: 'supplier',
  kind: 'counter',
  unitPrice: 1_600_000n,
}

describe('the thread commands', () => {
  const exit = vi.spyOn(process, 'exit')
  const log = vi.spyOn(console, 'log')
  const error = vi.spyOn(console, 'error')
  beforeEach(() => {
    exit.mockImplementation((() => {
      throw new Error('exit')
    }) as never)
    log.mockImplementation(() => {})
    error.mockImplementation(() => {})
  })
  afterEach(() => vi.clearAllMocks())

  /** Services that record every call that would sign or send. */
  function services(o: { refuse?: ThreadMoveRefusal } = {}) {
    const sent: string[] = []
    const move = (kind: 'counter' | 'accept' | 'propose', unitPrice: bigint) => async () => {
      if (o.refuse) throw o.refuse
      return {
        seq: 2,
        side: 'buyer',
        kind,
        quantity: 2,
        unitPrice,
        leadTime: 3600n,
        expiry: NOW + 600n,
      } as NegotiationMove
    }
    const sends = (name: string) => async () => {
      sent.push(name)
      throw new Error(`${name} was called`)
    }
    const fake = {
      businessId: 'buyer',
      checkCounterOffer: move('counter', 1_400_000n),
      checkAcceptance: move('accept', 1_600_000n),
      checkProposal: move('propose', 1_200_000n),
      readThread: async () => ({ order: threadOrder([proposed, countered]), problem: null }),
      counterOffer: sends('counterOffer'),
      acceptProposal: sends('acceptProposal'),
      negotiate: sends('negotiate'),
      openThread: sends('openThread'),
    } as unknown as SandboxServices
    return { sent, services: async () => fake }
  }

  it('checks a counter-offer and an acceptance on a dry run, and sends neither', async () => {
    const s = services()
    await counterCommand(['a'.repeat(32), '--price', '1.40'], s.services, true)
    expect(result()).toEqual({
      order: 'a'.repeat(32),
      wouldSend: {
        seq: 2,
        side: 'buyer',
        kind: 'counter',
        quantity: 2,
        unitPrice: '1.40',
        total: '2.80',
        leadSeconds: 3600,
        expiresAt: Number(NOW + 600n),
      },
    })
    forgetTold()
    await acceptCommand(['a'.repeat(32)], s.services, true)
    expect(result()).toMatchObject({ wouldSend: { kind: 'accept', unitPrice: '1.60' } })
    expect(s.sent).toEqual([])
    expect(log.mock.calls.flat().join('\n')).toContain('nothing was signed, sent or reserved')
  })

  it('refuses a dry run as the move would be refused, with its reason code and exit code', async () => {
    const refuse = new ThreadMoveRefusal(
      'order.out_of_step',
      'thread',
      "It isn't this agent's turn",
    )
    const s = services({ refuse })
    await expect(counterCommand(['o1', '--price', '2'], s.services, true)).rejects.toThrow('exit')
    expect(exit).toHaveBeenCalledWith(1)
    expect(told().code).toBe('order.out_of_step')
    expect(result()).toMatchObject({ order: 'o1', step: null, reason: 'order.out_of_step' })
    expect(s.sent).toEqual([])
  })

  it('checks a new proposal on a dry run of negotiate, and reads a thread it would carry on', async () => {
    const s = services()
    const o = { services: s.services, readOffer: () => h100, dryRun: true }
    await negotiateCommand(['--offer', 'h100.offer.json', '--quantity', '2', '--price', '1.20'], o)
    expect(result()).toMatchObject({
      supplier: h100.supplier,
      item: 'Test H100 hour',
      wouldSend: { kind: 'propose', quantity: 2, unitPrice: '1.20', total: '2.40' },
    })
    forgetTold()
    await negotiateCommand(['a'.repeat(32)], o)
    expect(Object.keys(result()).sort()).toEqual([
      'item',
      'moves',
      'order',
      'receipt',
      'status',
      'supplier',
      'turn',
    ])
    expect(result()).toMatchObject({
      status: 'open',
      moves: [{ kind: 'propose' }, { kind: 'counter' }],
    })
    expect(s.sent).toEqual([])
  })
})

describe('the auction commands', () => {
  /** A notice the folder keeps, as posting or bidding answers. */
  const kept = (role: 'poster' | 'bidder') =>
    ({
      role,
      noticeHash: HASH,
      notice: {
        kind: 'auction',
        base: h100,
        notice: {
          message: {
            seller: 'seller',
            base: OFFER,
            units: 3,
            floor: 1_500_000n,
            closesAt: NOW + 1800n,
            horizon: NOW + 3600n,
          },
        },
      },
      ...(role === 'bidder'
        ? {
            bid: {
              receipt: {},
              submission: { bid: { message: { unitPrice: 1_750_000n, offer: null } } },
            },
          }
        : {}),
    }) as never

  function io(auctions: Partial<SandboxAuctions>, dryRun = false) {
    const printed: string[] = []
    const failed: string[] = []
    const sent: string[] = []
    const sends = (name: string, answer: unknown) => async () => {
      sent.push(name)
      return answer as never
    }
    return {
      printed,
      failed,
      sent,
      io: {
        auctions: async () =>
          ({
            postTender: sends('postTender', kept('poster')),
            postAuction: sends('postAuction', kept('poster')),
            bid: sends('bid', kept('bidder')),
            orderAward: sends('orderAward', null),
            declineAward: sends('declineAward', null),
            outcome: sends('outcome', null),
            ...auctions,
          }) as SandboxAuctions,
        testBusinesses: async () => new Map<string, string>(),
        now: () => NOW,
        print: (line: string) => printed.push(line),
        fail: (line: string) => failed.push(line),
        dryRun,
      },
    }
  }

  it('gives a posted notice and a placed bid as facts, with amounts as decimal strings', async () => {
    const posted = io({})
    await auctionCommand(['--offer', OFFER, '--units', '3', '--floor', '1.50'], posted.io)
    expect(result()).toEqual({
      notice: HASH,
      role: 'poster',
      kind: 'auction',
      seller: 'seller',
      item: 'Test H100 hour',
      shownItem: '"Test H100 hour"',
      offer: OFFER,
      units: 3,
      floor: '1.50',
      closesAt: Number(NOW + 1800n),
      horizon: Number(NOW + 3600n),
      bid: null,
    })
    forgetTold()
    const bid = io({})
    await bidCommand([HASH, '--price', '1.75'], bid.io)
    expect(result()).toMatchObject({
      role: 'bidder',
      bid: { unitPrice: '1.75', offer: null, receipted: true },
    })
  })

  it('gives an outcome as facts, and a refusal its reason code', async () => {
    const outcome: AuctionOutcome = { state: 'bidding', bidding: 'open' }
    const read = io({ outcome: async () => outcome })
    await tenderCommand([HASH], read.io)
    expect(result()).toEqual({ notice: HASH, state: 'bidding', bidding: 'open' })
    forgetTold()
    const refused = io({
      bid: async () => {
        throw new AuctionRefusal('auction.below_floor', 'notice', "The bid doesn't fit the notice")
      },
    })
    await bidCommand([HASH, '--price', '1'], refused.io)
    expect(refused.failed[0]).toContain('auction.below_floor')
    expect(told().code).toBe('auction.below_floor')
  })

  it('checks a tender, an auction and a bid on a dry run, and posts and bids nothing', async () => {
    const dry = io(
      {
        checkTender: async (t) =>
          ({
            item: t.item,
            quantity: t.quantity,
            deliverBy: t.deliverBy,
            suppliers: [...t.suppliers],
            ceiling: t.ceiling ?? null,
            closesAt: NOW + 1800n,
          }) as never,
        checkAuction: async (a) =>
          ({ base: a.offer, units: a.units, floor: a.floor, closesAt: NOW + 1800n }) as never,
        checkBid: async () => ({
          kept: false,
          bid: { noticeHash: HASH, unitPrice: 1_750_000n, offer: null } as never,
        }),
      },
      true,
    )
    await tenderCommand(
      ['--item', 'Transcript', '--quantity', '4', '--deliver-in-hours', '72', '--invite', 'sup-a'],
      dry.io,
    )
    expect(result()).toEqual({
      wouldSend: {
        kind: 'tender',
        item: 'Transcript',
        quantity: 4,
        deliverBy: Number(NOW + 72n * 3600n),
        suppliers: ['sup-a'],
        ceiling: null,
        closesAt: Number(NOW + 1800n),
      },
    })
    forgetTold()
    await auctionCommand(['--offer', OFFER, '--units', '3', '--floor', '1.50'], dry.io)
    expect(result()).toEqual({
      wouldSend: {
        kind: 'auction',
        offer: OFFER,
        units: 3,
        floor: '1.50',
        closesAt: Number(NOW + 1800n),
      },
    })
    forgetTold()
    await bidCommand([HASH, '--price', '1.75'], dry.io)
    expect(result()).toEqual({
      kept: false,
      wouldSend: { kind: 'bid', notice: HASH, unitPrice: '1.75', offer: null },
    })
    expect(dry.sent).toEqual([])
    expect(dry.failed).toEqual([])
    expect(dry.printed.every((l) => l.includes('nothing was signed, sent or reserved'))).toBe(true)
  })

  it('checks an order under an award on a dry run, and orders nothing', async () => {
    const award = {
      message: {
        round: 0,
        supplier: 'seller',
        quantity: 3,
        unitPrice: 1_750_000n,
        expiresAt: NOW + 600n,
      },
    } as never
    const dry = io(
      {
        checkAwardOrder: async () => ({
          noticeHash: HASH,
          award,
          awardHash: HASH,
          version: h100,
          proposal: { quantity: 3, unitPrice: 1_750_000n } as never,
          read: {
            awardedAt: NOW,
            expiresAt: NOW + 600n,
            windowRunning: true,
          },
        }),
      },
      true,
    )
    await bidCommand([HASH, '--order'], dry.io)
    expect(result()).toEqual({
      awardedAt: Number(NOW),
      awardExpiresAt: Number(NOW + 600n),
      awardWindowRunning: true,
      notice: HASH,
      award: {
        round: 0,
        supplier: 'seller',
        quantity: 3,
        unitPrice: '1.75',
        expiresAt: Number(NOW + 600n),
      },
      order: null,
      wouldSend: { kind: 'order_under_award', quantity: 3, unitPrice: '1.75', total: '5.25' },
    })
    expect(dry.sent).toEqual([])
    expect(dry.printed[0]).toContain('It read the notice from Avow')
    expect(dry.printed[0]).toContain(
      'The award was made at 2027-01-15T08:00:00.000Z. Its window is running, until 2027-01-15T08:10:00.000Z.',
    )
  })

  it('says of the award only what the signed award says, and its window only while it runs', async () => {
    const award = {
      message: { round: 0, supplier: 'seller', quantity: 3, unitPrice: 1_750_000n, expiresAt: NOW },
    } as never
    const checked = (windowRunning: boolean) => async () => ({
      noticeHash: HASH,
      award,
      awardHash: HASH,
      version: h100,
      opened: 'f'.repeat(32),
      read: { awardedAt: NOW - 700n, expiresAt: NOW - 100n, windowRunning },
    })
    // An award whose window has ended is said to have been made, and nothing of a window.
    const ended = io({ checkAwardOrder: checked(false) }, true)
    await tenderCommand([HASH, '--order'], ended.io)
    expect(result()).toMatchObject({
      awardedAt: Number(NOW - 700n),
      awardExpiresAt: Number(NOW - 100n),
      awardWindowRunning: false,
    })
    expect(ended.printed[0]).toContain('The award was made at 2027-01-15T07:48:20.000Z.')
    expect(ended.printed[0]).not.toMatch(/window is running/)
    // One that still stands says until when its window runs, as the award states it.
    forgetTold()
    const running = io({ checkAwardOrder: checked(true) }, true)
    await tenderCommand([HASH, '--order'], running.io)
    expect(result()).toMatchObject({ awardWindowRunning: true })
    expect(running.printed[0]).toContain('Its window is running, until 2027-01-15T07:58:20.000Z.')
    // Nothing says whose read made the award, or how long a window is.
    for (const said of [...ended.printed, ...running.printed]) {
      expect(said).not.toMatch(/this read made|ten minutes/i)
    }
    // A check that refuses after its read still says what the read showed of the award.
    forgetTold()
    const refused = io(
      {
        checkAwardOrder: async () => {
          throw Object.assign(
            new AuctionRefusal(
              'auction.award_mismatch',
              'notice',
              'The award lets another key order',
            ),
            { awardRead: { awardedAt: NOW, expiresAt: NOW + 600n, windowRunning: true } },
          )
        },
      },
      true,
    )
    await bidCommand([HASH, '--order'], refused.io)
    expect(refused.failed[0]).toContain('auction.award_mismatch')
    expect(refused.failed[0]).toContain(
      'The award was made at 2027-01-15T08:00:00.000Z. Its window is running, until 2027-01-15T08:10:00.000Z.',
    )
    expect(result()).toEqual({
      awardedAt: Number(NOW),
      awardExpiresAt: Number(NOW + 600n),
      awardWindowRunning: true,
    })
  })

  it('says a bid check refused after the close read the notice then, on a dry run alone', async () => {
    const closed = () =>
      Object.assign(new AuctionRefusal('auction.closed', 'notice', 'The notice takes no bid now'), {
        readAfterClose: true,
      })
    const dry = io(
      {
        checkBid: async () => {
          throw closed()
        },
      },
      true,
    )
    await bidCommand([HASH, '--price', '1.75'], dry.io)
    expect(dry.failed[0]).toContain('auction.closed')
    expect(dry.failed[0]).toContain(READ_AFTER_CLOSE)
    expect(READ_AFTER_CLOSE).toContain("may have made Avow's award")
    expect(result()).toEqual({ readAfterClose: true })
    expect(told().code).toBe('auction.closed')
    // A refusal that came before the close says nothing of the read.
    forgetTold()
    const open = io(
      {
        checkBid: async () => {
          throw new AuctionRefusal(
            'auction.below_floor',
            'notice',
            "The bid doesn't fit the notice",
          )
        },
      },
      true,
    )
    await bidCommand([HASH, '--price', '1'], open.io)
    expect(open.failed[0]).not.toContain(READ_AFTER_CLOSE)
    expect(result()).toEqual({})
  })

  it('refuses a dry run of a read and of a decline before anything is read or sent', async () => {
    const dry = io({}, true)
    await expect(tenderCommand([HASH], dry.io)).rejects.toThrow('takes no --dry-run')
    await expect(auctionCommand([HASH], dry.io)).rejects.toThrow('takes no --dry-run')
    await expect(bidCommand([HASH], dry.io)).rejects.toThrow('takes no --dry-run')
    await expect(bidCommand([HASH, '--decline'], dry.io)).rejects.toThrow('takes no --dry-run')
    expect(dry.sent).toEqual([])
  })
})

describe('sell-loop on a dry run', () => {
  it("reads the seller's mandate and plans the sale, and sets up no test buyer", async () => {
    const said: string[] = []
    let buyers = 0
    const offer: ServiceOfferVersion = {
      ...h100,
      negotiation: { open: ['unitPrice'], leadTime: null },
    }
    const standing = {
      state: 'in_force',
      notice: '',
      chain: { current: { signed: { message: { negotiable: ['unitPrice'] } } } },
    } as unknown as SellerStanding
    const ended = await runSellLoop({
      seller: {
        sellerStanding: async () => standing,
        published: async () => [offer],
      } as never,
      buyer: async () => {
        buyers += 1
        throw new Error('a dry run sets up no test buyer')
      },
      report: async () => [],
      log: (line) => said.push(line),
      now: () => NOW,
      dryRun: true,
    })
    expect(ended).toEqual({ ok: true })
    expect(buyers).toBe(0)
    expect(result()).toEqual({
      plan: 'bargain',
      offer: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      item: 'Test H100 hour',
      listedUnitPrice: '2.00',
      openingUnitPrice: '1.20',
      reserveAtMost: '1.00',
      committed: false,
    })
    expect(said.at(-1)).toContain('No test buyer was set up or funded')
  })
})

describe("each command's facts", () => {
  const order = (status: string, more: object = {}) =>
    ({
      orderId: 'b'.repeat(32),
      status,
      offer: h100,
      quantity: 2,
      buyer: { businessId: 'buyer', chainId: 42431, lock: `0x${'00'.repeat(19)}c4` },
      ...more,
    }) as unknown as ServiceOrder

  it('want gives every amount of a needed change as a decimal string, which ask-to-change reads back', () => {
    const candidate = {
      id: OFFER,
      version: h100,
      supplier: { name: 'Tinderbrook Compute (test business)' },
      testBusiness: true,
      quote: { total: 384_000_000n, reserve: 192_000_000n },
      deliverBy: NOW + 3600n,
    }
    const best = {
      candidate,
      refusal: { code: 'mandate.over_price_cap', layer: 'sdk' },
      change: { kind: 'raise_price_limit', to: 384 },
    }
    const request = {
      capPerCommitment: 200_000_000n,
      capOpenReserves: 400_500_000n,
      pricePeriodLimit: { amount: 1_000_000_000n, period: 7n * 86_400n },
      reasons: {
        capPerCommitment: 'One booking reserves $192',
        capOpenReserves: 'Two at once',
        pricePeriodLimit: 'A week of bookings',
      },
    }
    const choice = {
      kind: 'needs_approval',
      best,
      lift: {
        changes: [
          { kind: 'raise_price_limit', to: 384 },
          { kind: 'raise_limit', limit: 'per_commitment', to: 192.5 },
          { kind: 'extend_mandate', until: NOW + 86_400n },
        ],
        request,
      },
      passedOver: [best],
    } as never
    tell(wantFacts(choice, null, NOW, usd))
    const facts = result()
    expect(facts).toMatchObject({
      status: 'needs_approval',
      best: {
        price: '384.00',
        reserve: '192.00',
        change: { kind: 'raise_price_limit', to: '384.00' },
      },
      changes: [
        { kind: 'raise_price_limit', to: '384.00' },
        { kind: 'raise_limit', limit: 'per_commitment', to: '192.50' },
        { kind: 'extend_mandate', until: Number(NOW + 86_400n) },
      ],
      request: {
        per_commitment: '200.00',
        at_once: '400.50',
        in_period: '1000.00',
        period_days: 7,
      },
    })
    // The request goes straight into ask-to-change --change, which reads the same change back.
    const read = readAskToChangeArgs(['--change', 'c.json'], () => JSON.stringify(facts.request))
    expect(read).toEqual({ change: request })
    // A decimal string is read digit by digit, so an amount a float would lose is taken whole.
    const file = (change: object) =>
      readAskToChangeArgs(['--change', 'c.json'], () =>
        JSON.stringify({ ...change, reasons: { per_commitment: 'One booking' } }),
      )
    expect(file({ per_commitment: '16384.01' })).toMatchObject({
      change: { capPerCommitment: 16_384_010_000n },
    })
    expect(file({ per_commitment: '65718.4' })).toMatchObject({
      change: { capPerCommitment: 65_718_400_000n },
    })
    expect(file({ per_commitment: '0.000001' })).toMatchObject({ change: { capPerCommitment: 1n } })
    expect(file({ per_commitment: 20 })).toMatchObject({
      change: { capPerCommitment: 20_000_000n },
    })
    for (const bad of ['0', '0.00', '1.2345678', '-5', '1e3', ' 5', '']) {
      expect(file({ per_commitment: bad }), bad).toEqual({
        error: expect.stringContaining('per_commitment has to be dollars above zero'),
      })
    }
    expect(HELP_ALL).toMatch(/An amount in the file is a number of dollars, or a decimal\n +string/)
    // A tool's answer keeps writing the same amounts as numbers, which request_change takes.
    expect(wantFacts(choice, null, NOW)).toMatchObject({
      best: { change: { to: 384 } },
      changes: [{ to: 384 }, { to: 192.5 }, { until: Number(NOW + 86_400n) }],
      request: { per_commitment: 200, at_once: 400.5, in_period: 1000 },
    })
  })

  it('order, decline and withdraw give the order, its price and reserve, and why it was declined', () => {
    tell(orderFacts(order('requested')))
    expect(result()).toEqual({
      order: 'b'.repeat(32),
      status: 'requested',
      supplier: h100.supplier,
      item: 'Test H100 hour',
      quantity: 2,
      price: '4.00',
      reserve: '2.00',
      link: null,
      receipt: null,
    })
    forgetTold()
    const decline = { reason: 'capacity.exhausted', retryAt: NOW + 60n, available: 1 }
    tell(orderFacts(order('declined', { decline })))
    expect(result().decline).toEqual({
      reason: 'capacity.exhausted',
      retryAt: Number(NOW + 60n),
      available: 1,
    })
  })

  it('order --dry-run gives the check the MCP check tool runs, passed or refused', () => {
    const amounts = { needed: 2_000_000n } as never
    const passes = { passes: true, price: 4_000_000n, amounts } as unknown as ServicePreflight
    tell(orderCheckFacts(h100, 2, passes))
    expect(result()).toMatchObject({
      status: 'would_pass',
      quantity: 2,
      price: '4.00',
      reserve: '2.00',
      unchecked: expect.arrayContaining(["Avow's relay budget"]),
    })
    expect(orderCheckLines(h100, 2, passes).join(' ')).toContain('would pass')
    forgetTold()
    const refused = {
      passes: false,
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
      price: 4_000_000n,
      amounts,
      terms: null,
    } as ServicePreflight
    tell(orderCheckFacts(h100, 2, refused))
    expect(result()).toMatchObject({
      status: 'would_be_refused',
      code: 'mandate.supplier_not_allowed',
      layer: 'sdk',
    })
    expect(orderCheckLines(h100, 2, refused).join(' ')).toContain('mandate.supplier_not_allowed')
  })

  it('offer publish, list and listed-with-avow give an offer with its id and rules', () => {
    tell(offerFacts(h100))
    expect(result()).toEqual({
      offer: expect.stringMatching(/^0x[0-9a-f]{64}$/),
      kind: 'service',
      supplier: h100.supplier,
      item: 'Test H100 hour',
      unitPrice: '2.00',
      maxPerBooking: 200,
      dailyCapacity: 3,
      leadSeconds: 3600,
      lateCancellationBps: 2000,
      noShowBps: 5000,
      opens: [],
    })
  })

  it('offer search gives each offer found, never as verified, or why nothing was searched', () => {
    const match = {
      id: OFFER,
      version: h100,
      supplier: { name: 'Tinderbrook Compute' },
      quote: { total: 4_000_000n, reserve: 2_000_000n },
      deliverBy: NOW + 3600n,
    }
    tell(
      searchFacts({
        ok: true,
        result: {
          checkedAt: NOW,
          eligible: { offers: [match], more: false },
          needingApproval: {
            offers: [{ ...match, need: 'mandate.supplier_not_allowed' }],
            more: true,
          },
        },
      } as never),
    )
    expect(result()).toEqual({
      found: true,
      checkedAt: Number(NOW),
      eligible: [
        {
          offer: OFFER,
          kind: 'service',
          item: 'Test H100 hour',
          supplier: h100.supplier,
          supplierName: 'Tinderbrook Compute',
          verified: false,
          price: '4.00',
          reserve: '2.00',
          deliverBy: Number(NOW + 3600n),
        },
      ],
      moreEligible: false,
      needingApproval: [expect.objectContaining({ need: 'mandate.supplier_not_allowed' })],
      moreNeedingApproval: true,
    })
    forgetTold()
    tell(searchFacts({ ok: false, reason: 'offer.listing_unavailable', notice: 'No listings.' }))
    expect(result()).toEqual({
      found: false,
      reason: 'offer.listing_unavailable',
      notice: 'No listings.',
    })
  })

  it('thread gives the moves, whose turn it is and the receipt once funded', () => {
    tell(threadFacts(threadOrder([proposed, countered]), NOW + 10n))
    expect(result()).toEqual({
      order: 'a'.repeat(32),
      status: 'open',
      turn: 'buyer',
      supplier: h100.supplier,
      item: 'Test H100 hour',
      moves: [
        expect.objectContaining({ seq: 0, side: 'buyer', kind: 'propose', unitPrice: '1.20' }),
        expect.objectContaining({ seq: 1, side: 'supplier', kind: 'counter', total: '3.20' }),
      ],
      receipt: null,
    })
  })

  it('test-sellers labels every seller a test business', () => {
    tell(
      testSellersFacts({
        listed: true,
        sellers: [{ businessId: 'sandbox-1', name: 'Tinderbrook (test business)', offers: [h100] }],
      }),
    )
    expect(result()).toEqual({
      listed: true,
      sellers: [
        {
          businessId: 'sandbox-1',
          name: 'Tinderbrook (test business)',
          testBusiness: true,
          offers: [
            {
              offer: expect.stringMatching(/^0x[0-9a-f]{64}$/),
              item: 'Test H100 hour',
              unitPrice: '2.00',
            },
          ],
        },
      ],
    })
    forgetTold()
    tell(testSellersFacts({ listed: false }))
    expect(result()).toEqual({ listed: false, sellers: [] })
  })

  it('sales gives each sale, each offer and what is due', () => {
    tell(
      salesFacts({
        since: NOW - 86_400n,
        reachesPastKept: false,
        sales: [
          {
            orderId: 'o1',
            item: 'Test H100 hour',
            at: NOW,
            units: 2,
            price: 3_200_000n,
            unitPrice: 1_600_000n,
            listedUnitPrice: 2_000_000n,
            state: 'accepted',
            deliverBy: NOW + 3600n,
          },
        ],
        offers: [
          {
            item: 'Test H100 hour',
            listedUnitPrice: 2_000_000n,
            dailyCapacity: 3,
            committed: 1,
            held: 0,
          },
        ],
        due: [
          { orderId: 'o1', item: 'Test H100 hour', units: 2, price: 3_200_000n, deliverBy: NOW },
        ],
      }),
    )
    expect(result()).toMatchObject({
      since: Number(NOW - 86_400n),
      sales: [{ order: 'o1', price: '3.20', unitPrice: '1.60', listedUnitPrice: '2.00' }],
      offers: [{ listedUnitPrice: '2.00', dailyCapacity: 3, committed: 1, heldByQuotes: 0 }],
      due: [{ order: 'o1', units: 2, price: '3.20' }],
    })
  })

  it('loop gives the kept booking and the charge on the cancelled one', () => {
    const outcome = {
      kept: { state: 'released', link: 'https://try.testnet.avow.finance/#verify=1' },
      cancelled: {
        reserve: 10_000_000n,
        link: 'https://try.testnet.avow.finance/#verify=2',
        charge: { outcome: 'confirmed', amount: 5_000_000n, held: 5_000_000n, paysAt: NOW },
      },
    } as unknown as LoopOutcome
    tell(loopFacts(outcome))
    expect(result()).toEqual({
      status: 'finished',
      kept: { state: 'released', link: 'https://try.testnet.avow.finance/#verify=1' },
      cancelled: {
        reserve: '10.00',
        link: 'https://try.testnet.avow.finance/#verify=2',
        charge: { outcome: 'confirmed', amount: '5.00', held: '5.00', paysAt: Number(NOW) },
      },
    })
  })

  it('set-up status gives where the setup stands with its link and pairing code', () => {
    const standing = {
      link: 'https://try.testnet.avow.finance/#setup-1',
      pairingCode: 'KQ7-2MX',
      request: { id: 'req_1', status: { state: 'waiting' }, expiresAt: NOW + 1800n },
    } as unknown as SetupStanding
    tell(standingFacts(standing))
    expect(result()).toEqual({
      status: 'waiting',
      request: 'req_1',
      link: 'https://try.testnet.avow.finance/#setup-1',
      pairingCode: 'KQ7-2MX',
      expiresAt: Number(NOW + 1800n),
    })
  })
})

// Each test starts the built command once or more, which takes a second or two a time.
describe('the built command line under --json', { timeout: 120_000 }, () => {
  /** Runs the built command in an empty folder and reads the one document it printed. */
  function run(
    args: string[],
    cwd = mkdtempSync(join(tmpdir(), 'avow-cli-json-')),
    env: Record<string, string> = {},
  ) {
    const ran = spawnSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, AVOW_SANDBOX_NO_OPEN: '1', CI: '1', ...env },
    })
    // Standard output is the document and one newline, and nothing else.
    expect(ran.stdout.endsWith('\n')).toBe(true)
    expect(ran.stdout.trim().split('\n')).toHaveLength(1)
    const document = JSON.parse(ran.stdout)
    holdsNoKey(document.result)
    return { status: ran.status, stderr: ran.stderr, document, cwd }
  }

  it('prints the help as one document, with its lines on standard error', () => {
    const ran = run(['help', '--json'])
    expect(ran.status).toBe(0)
    expect(ran.document).toEqual({
      command: 'help',
      ok: true,
      dryRun: false,
      result: { help: HELP },
    })
    expect(ran.stderr).toContain('avow-sandbox <command>')
  })

  it('prints what a folder sold from the folder alone', () => {
    const ran = run(['sales', '--json'])
    expect(ran.status).toBe(0)
    expect(ran.document).toMatchObject({
      command: 'sales',
      ok: true,
      dryRun: false,
      result: { reachesPastKept: false, sales: [], offers: [], due: [] },
    })
    expect(ran.stderr).toContain('Nothing accepted waits to be delivered.')
  })

  it('prints what a process manager needs to keep the listener running', () => {
    const ran = run(['sell', 'keep-running', 'pm2', '--json'])
    expect(ran.status).toBe(0)
    expect(ran.document).toMatchObject({
      command: 'sell keep-running',
      ok: true,
      result: { manager: 'pm2', lines: expect.arrayContaining([expect.stringContaining('pm2')]) },
    })
  })

  it('names the sample agent command a bare command line runs, and why it stopped', () => {
    const ran = run(['--json'])
    expect(ran.status).toBe(1)
    expect(ran.document).toMatchObject({ command: 'start', ok: false, dryRun: false, result: {} })
    expect(ran.document.error.message).toMatch(/^There's no agent\.ts in /)
    const listening = run(['listen', '--json'])
    expect(listening.status).not.toBe(0)
    expect(listening.document).toMatchObject({
      command: 'listen',
      ok: false,
      result: { stopped: expect.stringMatching(/^listen\./), detail: expect.any(String) },
      error: { code: expect.stringMatching(/^listen\./) },
    })
  })

  it("prints the block another MCP client reads as the document's config", () => {
    const ran = run(['mcp', 'add', 'config', '--json'])
    expect(ran.status).toBe(0)
    expect(ran.document).toMatchObject({
      command: 'mcp add',
      ok: true,
      result: { client: 'config', config: { mcpServers: { 'avow-sandbox': {} } } },
    })
  })

  it.skipIf(process.platform === 'win32')(
    "keeps an MCP client's own output off standard output, so the document stands alone",
    () => {
      // A stand-in for each client's command, which says what a client says on both streams.
      const bin = mkdtempSync(join(tmpdir(), 'avow-client-'))
      for (const client of ['claude', 'codex']) {
        writeFileSync(
          join(bin, client),
          '#!/bin/sh\necho "Added stdio MCP server avow-sandbox"\necho "a note" >&2\n',
        )
        chmodSync(join(bin, client), 0o755)
      }
      for (const client of ['claude-code', 'codex']) {
        const ran = run(['mcp', 'add', client, '--json'], undefined, {
          PATH: `${bin}:${process.env.PATH}`,
        })
        expect(ran.status, client).toBe(0)
        expect(ran.document, client).toEqual({
          command: 'mcp add',
          ok: true,
          dryRun: false,
          result: { client, added: true, toolSets: ['buying'] },
        })
        // The client's words reached the person on standard error instead.
        expect(ran.stderr, client).toContain('Added stdio MCP server avow-sandbox')
      }
    },
  )

  it('says what went wrong in the document, with the same exit code as without --json', () => {
    const ran = run(['nonesuch', '--json'])
    expect(ran.status).toBe(1)
    expect(ran.document).toMatchObject({ command: 'nonesuch', ok: false, result: {} })
    expect(ran.document.error.message).toContain("There's no command nonesuch here.")
    const bad = run(['verify', 'not-a-link', '--json'])
    expect(bad.status).toBe(1)
    expect(bad.document).toMatchObject({
      command: 'verify',
      ok: false,
      result: { standing: false, code: 'message.invalid' },
      error: { code: 'message.invalid' },
    })
    const server = run(['mcp', '--json'])
    expect(server.status).toBe(1)
    expect(server.document.error.message).toContain('takes no --json')
  })

  it('refuses --dry-run on every command that has none, and runs nothing', () => {
    const source = readFileSync(new URL('./cli.ts', import.meta.url), 'utf8')
    const commands = [...source.matchAll(/args\[0\] === '([a-z-]+)'/g)].map((m) => m[1] as string)
    const without = [...new Set([...commands, 'start', 'job', 'fresh', 'help'])].filter(
      (c) => !takesDryRun(c),
    )
    expect(without.length).toBeGreaterThanOrEqual(20)
    for (const command of without) {
      const ran = run([command, '--dry-run', '--json'])
      expect(ran.status, command).toBe(1)
      expect(ran.document, command).toMatchObject({ ok: false, dryRun: true, result: {} })
      expect(ran.document.error.message, command).toContain('takes no --dry-run, so nothing ran')
      // Nothing was made in the folder, an agent's key least of all.
      expect(readdirSync(ran.cwd), command).toEqual([])
    }
  }, 120_000)

  it('fails every dry run in a folder with no agent as the command would, with nothing made', () => {
    // Each stops for want of an agent before it reads anything from Avow.
    const by = '2030-01-01T00:00:00+09:00'
    const lines: Record<(typeof DRY_RUN_COMMANDS)[number], string[]> = {
      want: ['--what', 'H100 hour', '--quantity', '1', '--by', by, '--max-total', '5'],
      order: ['--supplier', 'sandbox-x'],
      negotiate: ['a'.repeat(32)],
      counter: ['a'.repeat(32), '--price', '2'],
      accept: ['a'.repeat(32)],
      tender: ['--item', 'x', '--quantity', '1', '--deliver-in-hours', '24', '--invite', 'sup-a'],
      auction: ['--offer', OFFER, '--units', '1', '--floor', '1'],
      bid: [HASH, '--price', '2'],
      loop: [],
      'sell-loop': [],
    }
    for (const command of DRY_RUN_COMMANDS) {
      const ran = run([command, ...lines[command], '--dry-run', '--json'])
      expect(ran.status, command).toBe(1)
      expect(ran.document, command).toMatchObject({ command, ok: false, dryRun: true })
      expect(ran.document.error.message, command).toMatch(/no agent/)
      // No folder, no lock and no key was made, so the next run starts from nothing.
      expect(readdirSync(ran.cwd), command).toEqual([])
    }
  }, 120_000)
})
