import {
  AGENT_LABEL_RULE,
  type ApprovalRequest,
  type ApprovalRule,
  agentLabelOf,
  agentLabelProblem,
  buyerApprovalWords,
  DECLINE_RETRY_MAX,
  type DeclineReason,
  describeReason,
  formatPeriod,
  formatUsd,
  GPU_RESERVATION,
  isApprovalRequestId,
  isJobOfferVersion,
  isOrderId,
  type OfferVersion,
  type OrderDeclineRequest,
  offerIdOf,
  offerItemOf,
  offerVersionId,
  PRICE_LIMIT_ENFORCED_BY,
  PRICE_LIMIT_LAYERS,
  pairingCode,
  publishedOffer,
  quotedText,
  type RefusalAmounts,
  refusalSentence,
  SANDBOX_TOOLS,
  type SandboxTool,
  SERVICE_QUANTITY_MAX,
  type SellerMandateTerms,
  type ServiceOfferVersion,
  type ServiceOrder,
  sellerMandateTermsJson,
  serviceOfferQuote,
  shownJson,
  shownText,
  TEST_BUSINESS_LABEL,
  toWire,
} from '@avow-finance/spec'
import type { Hex } from 'viem'
import { type JsonFacts, wireFacts } from '../json-facts.js'
import {
  agentRequest,
  agentTopUp,
  PREFLIGHT_UNCHECKED,
  Refusal,
  type SandboxAgent,
  SERVICE_PREFLIGHT_UNCHECKED,
  sandboxAgent,
} from '../sandbox/agent.js'
import { sandboxAuctions } from '../sandbox/auctions.js'
import { sandboxCommitmentEvents } from '../sandbox/commitment-events.js'
import { approvalRequestLink, SANDBOX_CONSOLE_URL } from '../sandbox/connect.js'
import { loadSandboxDeployment, processFetch } from '../sandbox/deployment.js'
import { DroppedUnread, drops, WithdrawalUnconfirmed } from '../sandbox/dropped.js'
import { heldBooking, heldRequests, personOffset } from '../sandbox/held-bookings.js'
import { type HeldMoney, isOver } from '../sandbox/held-money.js'
import { AlreadyBought, type BuyingIntent } from '../sandbox/intents.js'
import { REVOKED_KEY_LEAD } from '../sandbox/key-standing.js'
import { AgentOnlySells, onlySells } from '../sandbox/only-sells.js'
import { openOrderFor, openWork } from '../sandbox/open-work.js'
import type { OrderClaim } from '../sandbox/order-claim.js'
import {
  type AskedChange,
  awaitRequest,
  changeRowText,
  changeWords,
  hasSettled,
  isUsable,
} from '../sandbox/requests.js'
import { SELLER_MANDATE_HELD_BY, SellerMandateRefusal } from '../sandbox/seller-mandate.js'
import { sellingOf } from '../sandbox/seller-terms.js'
import {
  canOrderAgain,
  SALE_ASK_ELSEWHERE,
  type SandboxServices,
  SellAskWaiting,
  type ServiceBuyOutcome,
  type ServiceBuyStep,
  sandboxServices,
} from '../sandbox/services.js'
import { checkShared, isPayee, sharedJson, sharedSentences } from '../sandbox/shared.js'
import { type AgentItem, loadAgentItem, type SandboxSupplier } from '../sandbox/store.js'
import { sandboxSupplierNames } from '../sandbox/supplier-profile.js'
import { toDollars } from '../sandbox/terms.js'
import { sandboxTestBusinesses, sandboxTestSellers } from '../sandbox/test-sellers.js'
import { offsetsOf } from '../sandbox/time-words.js'
import { waitingBooking } from '../sandbox/waiting-bookings.js'
import { wantReceipt } from '../sandbox/want.js'
import { loadPendingWant } from '../sandbox/want-setup.js'
import { listed } from '../sandbox/words.js'
import { setAcceptAt } from './accept-at.js'
import { unnamedAgentIn } from './agent-name.js'
import { askedRequests, keepAsked } from './asked-requests.js'
import type { McpToolName } from './availability.js'
import { bookedHeadFacts, bookedHeadLines, commitmentHead, unheardWords } from './booked-report.js'
import { namesConstraints, orderNamesConstraints } from './booking-input.js'
import { bookingTools } from './booking-tools.js'
import { retryFacts } from './booking-words.js'
import {
  BUSINESS_NAME_WORDS,
  businessLabel,
  maybeTestBusiness,
  type Namer,
  namedBusinessWords,
  namerFrom,
} from './business-words.js'
import { approvedFirst, carryOn, readWait, waitSentence } from './carry-on.js'
import { readChangeArgs, readChangeInput } from './change-input.js'
import { reservable } from './commitments-allowance.js'
import { connectedAnswer, connectedTool, isConnectedApp } from './connected-tools.js'
import { type ConsoleLinks, withConsole } from './console-links.js'
import { eventSentence } from './event-words.js'
import {
  type BargainAsk,
  bargainAsk,
  bargainWayOut,
  ignoredWords,
  openedByAll,
} from './guided-bargain.js'
import {
  askLines,
  GUIDED_TOOL,
  type GuidedInput,
  guidedNeeds,
  keepAnswered,
  problemWords,
  readGuidedInput,
  soldCategory,
  termsLines,
  waitingAskLines,
} from './guided-setup.js'
import { endedWords, heldSentence } from './held-words.js'
import { CONNECTED_LIMIT_MS, CONNECTED_STEP_MS, CONNECTED_WAIT, inHostCalls } from './host-calls.js'
import { alreadyBoughtAnswer, readIntentArgs } from './intent-input.js'
import { AUCTION_TOOLS, type AuctionTool, auctionTools } from './mcp-auctions.js'
import { CARDS, type ServedCard } from './mcp-cards.js'
import { commitmentsTool } from './mcp-commitments.js'
import { type Connection, mcpConnection } from './mcp-connection.js'
import { type BuyRun, type HeldAnswer, heldBookings, SELLER_ANSWERS_MS } from './mcp-held.js'
import { KEY_STAYS, type McpHost, type McpWords } from './mcp-host.js'
import { NOT_CONNECTED } from './mcp-instructions.js'
import { SETUP_TOOLS, type SetupTool, setupTools } from './mcp-setup.js'
import {
  type ConfirmTool,
  EVENT_TOOLS,
  type EventTool,
  FUNDS_TOOLS,
  type FundsTool,
  MCP_TOOLS,
  REQUEST_TOOLS,
  type RequestTool,
  SERVICE_TOOLS,
  type ServiceTool,
  testSellersTool,
} from './mcp-tools.js'
import { wantBooking } from './mcp-want.js'
import { refusalCodeOf, refusedAnswer } from './next-step.js'
import { AMOUNTS_IN, howToUseIds, withOfferById } from './offer-by-id.js'
import { readSearchInput, STRANGERS_WORDS, searchSentences } from './offer-search.js'
import { linkToo, NO_OPENER, openedLead, openedSentence, pairingHeadline } from './open-approval.js'
import { type OrderTelling, orderChat } from './order-chat.js'
import {
  awaitingPersonSentence,
  nearWords,
  personFacts,
  turnedDownSentence,
  unapprovedSentence,
  unconfirmedSentence,
  withdrawableAt,
} from './person-words.js'
import { quotedSpans } from './quoted-spans.js'
import {
  bookingSentence,
  declineSentence,
  declineWaiting,
  type OfferInput,
  offerSentences,
  orderLink,
  orderReceipt,
  orderSentence,
  outcomeRefusal,
  outcomeSentence,
  readOfferInput,
  readSharedOffer,
  SELLER_DECLINE_REASONS,
  soldOut,
  soldOutWhileDeciding,
  threadReceipt,
  unfinishedFor,
} from './services.js'
import { sellingProposal } from './setup-input.js'
import { SLICE_TOOLS, type SliceTool } from './slice-tool-defs.js'
import { threadFacts, threadMoves, threadStanding } from './thread-facts.js'
import { sellerThreadLines, sellThreadTool, threadMoveTools } from './thread-tools.js'
import { sendable, type ToolAnswer, usd } from './tool-answer.js'
import { listedTool } from './tool-description.js'
import {
  keepToolSets,
  keptToolSets,
  NEGOTIATE_NEEDS_SET,
  opensTerms,
  readToolSets,
  TOOL_SET_OF,
  TOOL_SET_PURPOSE,
  TOOL_SET_SENTENCES,
  TOOL_SETS,
  TOOL_SETS_SENTENCE,
  type ToolSet,
  type ToolSetTool,
  toolSetsAnswer,
  toolSetsInUse,
  toolsIn,
  WANT_NEEDS_NO_SET,
} from './tool-sets.js'
import { bargainReceipt } from './want-bargain.js'
import { folderNamesDemoGpu, onceConnected, WANT_FIRST } from './want-first.js'
import { wantSetupTool } from './want-setup.js'
import { wantTenderTool, withTenderDeferred, withTenderPick } from './want-tender.js'

/** How many of the folder's newest requests an earlier purchase's answer looks through for a no. */
const TURNED_DOWN_READ = 5
/** How long that answer waits on those reads, in milliseconds. */
const TURNED_DOWN_WAIT_MS = 2_000

/** How long a booking waits for the supplier's acceptance before it answers. */
const ACCEPTANCE_WAIT_MS = 45_000
/** How long ordering a service waits for the other agent's next step before it answers. */
const ORDER_WAIT_MS = 45_000

/**
 * A mandate's price limit as a tool's structured answer gives it, in dollars, with the two layers
 * that hold the agent to it, or null when the mandate has none.
 */
const priceLimit = (dollars: number | null) =>
  dollars === null ? null : { limit: dollars, enforcedBy: [...PRICE_LIMIT_ENFORCED_BY] }

/**
 * A mandate's limit over a period as a tool's structured answer gives it, in dollars, with what
 * the agent committed within it, or null when it has none.
 */
const periodLimit = (
  limit: { limit: number; periodSeconds: bigint } | null,
  committed: number | null,
) =>
  limit === null
    ? null
    : {
        limit: limit.limit,
        periodSeconds: Number(limit.periodSeconds),
        committed,
        enforcedBy: [...PRICE_LIMIT_ENFORCED_BY],
      }

/** A refusal's or a check's limit over a period, in dollars, as a tool's structured answer gives it. */
const periodOfAmounts = (p: RefusalAmounts['pricePeriodLimit'] | undefined) =>
  p == null
    ? null
    : periodLimit(
        { limit: Number(p.limit) / 1_000_000, periodSeconds: p.period },
        p.committed === null ? null : Number(p.committed) / 1_000_000,
      )

/** The figures of a count that couldn't be read. */
const NOTHING_COUNTED = { committedInPeriod: null, dailyLeft: null, oneTimeLeft: null } as const

/** What a key that only signs can and can't do, which its person's connected app holds. */
const SIGNS_ONLY_WORDS =
  'Its key only signs and moves no money. Your passkey pays for each booking you approve, one at a time.'

/** Whose count a figure comes from, as a sentence says it. */
const COUNTED_BY = {
  avow: "by Avow's count, which leaves a booking out only once it can never become a commitment, so one your business took back before the seller's deadline to accept still counts",
  folder:
    "by this folder's own count, since Avow gave none, so Avow may count more when it decides",
}

/**
 * What a mandate's limit over a period means for the agent, in a sentence that names whose count
 * the figure is where the caller knows it, or nothing.
 */
const periodLimitSentence = (
  limit: { limit: number; periodSeconds: bigint } | null,
  committed: number | null,
  countedBy: keyof typeof COUNTED_BY | null = null,
) =>
  limit === null
    ? []
    : [
        `What it commits within any ${formatPeriod(limit.periodSeconds)} can come to at most ${usd(limit.limit)}, a limit ${PRICE_LIMIT_LAYERS} hold it to${committed === null ? '' : `, and ${usd(committed)} is committed now${countedBy === null ? '' : `, ${COUNTED_BY[countedBy]}`}`}.`,
      ]

/** The period sentence for a check's answer, from the limit as its structured answer gives it. */
const periodSentenceOf = (p: ReturnType<typeof periodLimit>) =>
  p === null
    ? []
    : periodLimitSentence({ limit: p.limit, periodSeconds: BigInt(p.periodSeconds) }, p.committed)

/** What a check read as left, held at once and, for a key with a daily limit, of today's. */
const leftNowSentence = (
  a: Record<
    'heldAtOnceLeft' | 'heldAtOnce' | 'movedTodayLeft' | 'movedPerDay',
    number | null
  > | null,
) => {
  const today =
    a === null || a.movedPerDay === null
      ? ''
      : `, and its key ${usd(a.movedTodayLeft)} of today's ${usd(a.movedPerDay)}`
  return `Your agent has ${usd(a?.heldAtOnceLeft ?? null)} left of its ${usd(a?.heldAtOnce ?? null)} held at once${today}.`
}

/** What a mandate's price limit means for the agent, in a sentence, or that it has none. */
const priceLimitSentence = (dollars: number | null) =>
  dollars === null
    ? 'Its mandate puts no limit on the price of a commitment, so weigh the price against what your person asked for.'
    : `One commitment's price can come to at most ${usd(dollars)}, a limit ${PRICE_LIMIT_LAYERS} hold it to, since the lock never reads a price.`

/**
 * What the mandate's approval rule means for the agent, in a sentence, or nothing when it asks no
 * one. It hands a booking to the administrator only after every limit has passed, so it widens
 * nothing. The agent asks the administrator about that one GPU booking or order of a service, who
 * approves it with the passkey, and nothing is booked until then. An order under an award can't be
 * put to a person, so one the rule hands to the administrator is refused.
 */
const askSentence = (rule: ApprovalRule, abovePrice: bigint | undefined): string[] =>
  rule.kind === 'never' && abovePrice === undefined
    ? []
    : [
        `Its mandate asks your administrator before a booking, with the rule "${buyerApprovalWords(rule, abovePrice)}".${abovePrice === undefined ? '' : ` ${PRICE_LIMIT_LAYERS[0]?.toUpperCase()}${PRICE_LIMIT_LAYERS.slice(1)} hold it to that price, and no chain does.`} That never lifts a limit above. For such a GPU booking or order of a service your agent asks your administrator about that one booking, and they approve it with their passkey, within every limit. Nothing is booked until they do. An order under an award that it hands to them can't be put to them, so it's refused.`,
      ]

/**
 * What a plain GPU booking asks for, as `check` and `book` read it from a call. A value of the
 * wrong type is refused, never replaced with a default. With no supplier named, the agent's one
 * eligible supplier is used, a mandate with none is refused, and with several the supplier is
 * null, so the agent chooses one and asks again. Nothing picks among several, by list order or
 * any other way. Left out, or null, the GPU is an H100, the count 8 and the length an hour, as the
 * tools say.
 */
export function readGpuBooking(
  args: Record<string, unknown>,
  suppliers: readonly { id: string }[],
): { gpu: string; count: number; hours: number; supplier: string | null } {
  // Some clients send null for an input the model left out, which counts as left out.
  const given = (key: string) => args[key] ?? undefined
  const {
    gpu = 'H100',
    count = 8,
    hours = 1,
    supplier,
  } = {
    gpu: given('gpu'),
    count: given('count'),
    hours: given('hours'),
    supplier: given('supplier'),
  }
  if (typeof gpu !== 'string') throw new RangeError('gpu has to be a GPU model, such as H100')
  if (typeof count !== 'number') throw new RangeError('count has to be a number of GPUs, such as 8')
  if (typeof hours !== 'number')
    throw new RangeError('hours has to be a number of hours, such as 1')
  if (supplier !== undefined && typeof supplier !== 'string') {
    throw new RangeError("supplier has to be a supplier's business id")
  }
  if (supplier === undefined && suppliers.length === 0) {
    throw new RangeError(
      "Your agent's mandate names no supplier, so it can't book. Nothing was booked.",
    )
  }
  const only = suppliers.length === 1 ? (suppliers[0]?.id ?? null) : null
  return { gpu, count, hours, supplier: supplier ?? only }
}

/**
 * The suppliers an agent may book a GPU with now, as its `bookable` says, sorted by id so that
 * nothing reads their order as a preference. The sandbox keeps no supplier's name, so each name is
 * null until a directory gives one.
 */
async function eligibleSuppliers(
  agent: SandboxAgent,
): Promise<{ id: string; name: string | null }[]> {
  return (await bookableById(agent)).map((s) => ({ id: s.id, name: null }))
}

/** The suppliers the agent's newest mandate lets it book with, sorted by id, never by list order. */
async function bookableById(agent: SandboxAgent) {
  return [...(await agent.bookable())].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

/**
 * Every supplier the mandate in force names, sorted by id so that nothing reads their order as a
 * preference, each as the answer says it, with whether it's one of Avow's test businesses and the
 * adapter URL the folder books a GPU at, where it reaches one. Any other business goes by the name
 * in `registered`, labelled as one no check has verified, or by its id where that holds none.
 */
function mandateSuppliers(
  named: readonly string[],
  reached: readonly SandboxSupplier[],
  namer: Namer,
  registered: ReadonlyMap<string, string>,
) {
  return [...new Set(named)]
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((id) => {
      const testName = namer.testName(id)
      const own = testName === undefined ? registered.get(id) : undefined
      return {
        id,
        said: own === undefined ? namer.name(id) : namedBusinessWords(id, own),
        name: testName ?? own ?? null,
        testBusiness: testName !== undefined,
        label: businessLabel(namer, id),
        url: reached.find((s) => s.id === id)?.url ?? null,
      }
    })
}

/**
 * The answer when a booking names no supplier and the mandate allows several. It speaks to the
 * agent, which chooses one within its authority and asks again, and lists every eligible supplier.
 */
function supplierRequired(suppliers: { id: string; name: string | null }[]): ToolAnswer {
  const code = 'booking.supplier_required' as const
  return refusedAnswer(
    {
      text: `Your mandate allows several suppliers, ${suppliers.map((s) => s.id).join(', ')}. Choose one of these suppliers and ask again, with supplier set to its id. Nothing was booked.`,
      structured: { status: 'needs_supplier', code, sentence: describeReason(code), suppliers },
      isError: false,
    },
    code,
  )
}

const when = (seconds: number) => new Date(seconds * 1000).toISOString()

/** What an agent that only sells does next, once it's connected. */
const SELLS_ON =
  "It can't buy anything. Publish what it sells with publish_offer, then call sell to answer orders."

/** The tools that only ever buy, change what may be bought or hand out authority to buy. */
const BUYING_ONLY: ReadonlySet<string> = new Set<McpToolName>([
  'want',
  'check',
  'order',
  'book',
  'confirm_booking',
  'negotiate',
  'search_offers',
  'request_change',
  'top_up',
  'delegate',
  'post_tender',
  'order_award',
])

/**
 * What the model hears about the agent's connection. `asked` is the business a connect call named,
 * so a folder already connected elsewhere says so.
 */
function connectionAnswer(
  words: McpWords,
  c: Connection,
  asked?: string,
  opened = false,
  demoGpu = false,
): ToolAnswer {
  // A card shows the name as `quotedText` gives it, so a name Avow held from before the rule for
  // new names can't hide or reorder what the card says.
  // A page that opened by itself leads with its pairing code, on a line of its own.
  const lead = c.at === 'waiting' && opened ? `${openedLead(c.pairingCode)}\n\n` : ''
  const answer = (text: string | string[], isError = false): ToolAnswer => ({
    text: lead + (Array.isArray(text) ? text.join(' ') : text),
    structured:
      c.at === 'waiting'
        ? {
            ...c,
            shownLabel: quotedText(c.label),
            opened,
            ...(opened ? { sayFirst: pairingHeadline(c.pairingCode) } : {}),
            next: onceConnected(demoGpu),
          }
        : // A client that hands the model the structured answer alone still points it at want.
          c.at === 'none'
          ? { ...c, next: WANT_FIRST }
          : { ...c },
    isError,
  })
  switch (c.at) {
    case 'none':
      return answer(NOT_CONNECTED)
    case 'saved':
      return answer(
        c.businessId
          ? `This agent asked ${c.businessId} for authority earlier, and nothing is waiting on that request now. Call connect with the same business to keep waiting, with the same pairing code.`
          : 'This agent asked for authority earlier without naming a business, and nothing is waiting on that request now. Call connect with no business to keep waiting, with the same pairing code.',
      )
    case 'waiting':
      return answer([
        c.businessId
          ? `Asked ${c.businessId} for authority, as ${quotedText(c.label)}, with pairing code ${c.pairingCode}.`
          : `Asked for authority, as ${quotedText(c.label)}, with pairing code ${c.pairingCode}, from whichever business approves it.`,
        ...(opened
          ? [
              openedSentence(c.link),
              'The console shows the same code, so they can check the request came from you. Only their passkey approves.',
            ]
          : [
              c.businessId
                ? `Send your person this link to review the request, on their phone or anywhere else: ${c.link}`
                : `Send your person this link, on their phone or anywhere else. They sign in, or set up their business, and approve there: ${c.link}`,
              'The console shows the same code, so they can check the request came from you. The link grants nothing by itself, and only their passkey approves.',
            ]),
        `Avow holds the request until ${when(c.expiresAt)}.`,
        waitSentence('status', opened),
        onceConnected(demoGpu),
        KEY_STAYS,
      ])
    case 'enrolling':
      return answer(
        `${c.businessId} approved this agent as ${c.agentId}. It's picking up its authority from Avow. Call status with wait_seconds to hear the moment it has.`,
      )
    case 'connected':
      return answer(
        asked !== undefined && asked !== c.businessId
          ? `This folder's agent is already connected to ${c.businessId} as ${c.agentId}. Connect another agent for ${asked}, ${words.anotherAgent}.`
          : c.onlySells
            ? `Connected to ${c.businessId} as ${c.agentId}, to sell for it until ${when(c.expiry)} unless the business stops it first. ${SELLS_ON}`
            : `Connected to ${c.businessId} as ${c.agentId}, under a mandate that runs until ${when(c.expiry)} unless the business revokes it first. ${carryOn(demoGpu)}`,
      )
    case 'revoked':
      return refusedAnswer(answer(REVOKED_KEY_LEAD, true), 'agent.revoked')
    case 'failed':
      return answer(
        `Connecting${c.businessId ? ` to ${c.businessId}` : ''} failed. ${c.reason} Call connect to try again.`,
        true,
      )
  }
}

/**
 * Avow's MCP tools for one agent, wherever the server that serves them runs. `host` says where that
 * agent's records are, how answers speak of the place, which client a person works in and what only
 * some places have, such as workers. It reads no folder, no setting and no argument of the process
 * by itself, so a server that holds many agents makes one of these for each.
 */
export function mcpAgentOn(host: McpHost) {
  const { store, words, workers, ...options } = host
  const opener = options.opener ?? NO_OPENER
  /**
   * Whether this server saw the agent without authority, and whether it has told the model the
   * approval landed, so the first answer after it lands leads with it, once.
   */
  const approval = { unconnected: false, told: false }
  const isSliceTool = (name: string): name is SliceTool =>
    (SLICE_TOOLS as readonly string[]).includes(name)
  const has = (name: string) =>
    (options.tools === undefined || options.tools.includes(name)) &&
    (workers !== undefined || !isSliceTool(name))
  /** Whether an offer that opens terms may name the tool that bargains over them. */
  const bargains = () => ({ negotiate: has('negotiate') })
  const noteStanding = (at: string) => {
    // A revoked key held authority once and never will again, so no approval is on its way.
    if (at !== 'connected' && at !== 'revoked') approval.unconnected = true
  }
  /** The answer, led by the approval when it landed since this server last saw none, once. */
  async function announced(answer: ToolAnswer): Promise<ToolAnswer> {
    if (!approval.unconnected || approval.told) return answer
    if ((await connection.state()).at !== 'connected') return answer
    approval.told = true
    return approvedFirst(answer)
  }
  const launchSets = options.toolSets ?? []
  const connected = isConnectedApp(has)
  // Read once here, so an address that isn't one stops the server and never an answer.
  const consoleUrl = new URL(options.consoleUrl ?? SANDBOX_CONSOLE_URL).origin
  /** A connected app's calls each end inside one limit, so no wait inside one takes it all. */
  const within = (ms: number) => (connected ? Math.min(ms, CONNECTED_STEP_MS) : ms)
  const orderWait = within(options.orderWait ?? ORDER_WAIT_MS)
  const bargainWait = connected
    ? within(options.wantBargainWait ?? CONNECTED_STEP_MS)
    : options.wantBargainWait
  const clock = options.now ?? (() => BigInt(Math.floor(Date.now() / 1000)))
  const dropped = drops(store, clock)
  const log = options.log ?? ((line: string) => console.error(line))
  // An agent nobody named goes by its client's name, so the chat and the page say the same one.
  const unnamed = () => unnamedAgentIn(options.client?.() ?? null)
  const connection = mcpConnection({
    store,
    unnamed,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  const setup = setupTools({
    store,
    opener,
    unnamed,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  const { bookWant, bookApproved, carryUnderWay } = wantBooking({
    store,
    clock,
    anotherAgent: words.anotherAgent,
    asksChange: () => has('request_change'),
    services: () => services(),
    sendOnce,
    standing,
    order,
    buyHeld: (mine, booking) => heldTools.buy(mine, booking),
    followHeld: (requestId, how) => heldTools.carryOn(requestId, how),
    seeThread: (orderId) => threadTools.keepSeeing(orderId),
    askLead,
    telling,
    ...(options.pollEvery ? { pollEvery: options.pollEvery } : {}),
    ...(bargainWait === undefined ? {} : { wantBargainWait: bargainWait }),
    ...(options.wantAcceptanceWait === undefined
      ? {}
      : { wantAcceptanceWait: options.wantAcceptanceWait }),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  const wantSetup = wantSetupTool({
    store,
    setup: setup.setup,
    book: bookWant,
    bookApproved,
    wantUnderWay: carryUnderWay,
    clock,
    ...(options.zone ? { zone: options.zone } : {}),
    opener,
    unnamed,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })
  const isSetupTool = (name: string): name is SetupTool =>
    (SETUP_TOOLS as readonly string[]).includes(name)

  async function connect(args: Record<string, unknown>): Promise<ToolAnswer> {
    // Left out, the agent asks whoever opens its link. Given, it has to be an ID.
    const business = typeof args.business === 'string' ? args.business.trim() : null
    if (business === '') {
      throw new RangeError(
        'Leave business out to ask whoever approves through the link, or give the business ID from the console.',
      )
    }
    // Left out or blank, the agent asks under the name it asked before, or the default one.
    const named = typeof args.name === 'string' && args.name.trim() !== '' ? args.name : null
    const label = named === null ? null : agentLabelOf(named)
    if (named !== null && label === null) {
      throw new RangeError(
        `The name can't be used, since ${agentLabelProblem(named) ?? "it isn't plain text"}. ${AGENT_LABEL_RULE}.`,
      )
    }
    // One folder holds one agent, so it connects or sets up, never both at once.
    if (setup.setup.running()) {
      throw new Error(
        'This agent is setting up a new business. Call setup_status, or cancel_setup before connecting.',
      )
    }
    // The page opens only for a request this call made, never for one the folder held before.
    const before = (await connection.state()).at
    noteStanding(before)
    const fresh = before === 'none'
    // An agent that only sells proposes what it sells and nothing to buy, so it connects to sell.
    const selling = args.seller == null ? undefined : sellingProposal(args.seller)
    if (selling && args.try === true) {
      throw new RangeError(
        "Give seller or set try, not both. try proposes Avow's trial, which buys",
      )
    }
    const sell = args.sell === true || selling !== undefined
    const c = await connection.start({
      businessId: business,
      label,
      sell,
      trial: args.try === true,
      ...(selling ? { selling } : {}),
    })
    // An agent that connects to sell gets the selling tools listed, as if it had asked for them.
    if (sell) await keepToolSets(store, ['selling'])
    const opened =
      fresh &&
      c.at === 'waiting' &&
      (await opener.open({ kind: 'connect', agentKey: c.agentKey }, c.link)).opened
    return connectionAnswer(
      words,
      c,
      business ?? undefined,
      opened,
      await folderNamesDemoGpu(store),
    )
  }

  /** The tool sets on now, as `toolSets` on the agent describes them. */
  async function agentSets(): Promise<ToolSet[]> {
    const on = new Set<ToolSet>([
      'buying',
      ...launchSets,
      ...(await keptToolSets(store)),
      ...(await toolSetsInUse(store, async () => (await workers?.ids()) ?? [])),
    ])
    return [...on]
  }

  /**
   * Turns tool sets on for this folder, or says which are on when it names none. It needs no
   * connection and changes nothing an agent may do, only what the server lists.
   */
  async function enableTools(args: Record<string, unknown>): Promise<ToolAnswer> {
    const given = args.sets ?? []
    if (!Array.isArray(given) || given.some((w) => typeof w !== 'string')) {
      throw new RangeError(`sets has to be a list of set names. ${TOOL_SETS_SENTENCE}`)
    }
    const { sets, unknown } = readToolSets(given as string[])
    if (unknown.length > 0) {
      // The refusal names every set and what it's for, so the next call can be the right one.
      return {
        text: `There's no tool set named ${unknown.join(', ')}. Nothing was turned on. ${TOOL_SETS_SENTENCE} ${TOOL_SET_SENTENCES} ${WANT_NEEDS_NO_SET}`,
        structured: {
          unknown,
          sets: TOOL_SETS.filter((s) => s !== 'buying').map((s) => ({
            set: s,
            for: TOOL_SET_PURPOSE[s],
          })),
          added: [],
        },
        isError: true,
      }
    }
    const before = await agentSets()
    await keepToolSets(store, sets)
    const after = await agentSets()
    return toolSetsAnswer(
      after,
      after.filter((s) => !before.includes(s)),
    )
  }

  /** Answers for a tool that needs authority, while the agent has none yet. */
  async function unready(): Promise<ToolAnswer | null> {
    const c = await connection.state()
    if (c.at === 'connected') return null
    const told = connectionAnswer(words, c, undefined, false, await folderNamesDemoGpu(store))
    return {
      ...told,
      text: c.at === 'none' ? told.text : `This agent has no authority yet. ${told.text}`,
      isError: true,
    }
  }

  /**
   * The agent for a tool that needs its mandate. A tool the runner's screen shows reports a run to
   * it, and `null` opens the agent without one.
   */
  async function open(tool: SandboxTool | null): Promise<SandboxAgent> {
    return sandboxAgent({
      store,
      session: tool === null ? null : (options.run?.() ?? null),
      source: 'mcp',
      tool,
      log,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    })
  }

  const screen = options.screen ?? (() => null)

  /**
   * What an agent that only sells may do. Its folder's record says it, so nothing is read from the
   * chain and no buying limit is told, since it has none to use.
   */
  function sellingAuthority({ mandate: { message: m }, mandateHash }: AgentItem): ToolAnswer {
    return {
      text: [
        `This agent only sells for ${m.businessId}, until ${when(Number(m.expiry))} unless the business stops it first.`,
        "It can't buy, and its key can't pay for anything.",
        `What it may sell is its seller's mandate, which its own SDK holds it to. ${SELLER_MANDATE_HELD_BY}`,
        'To buy, your person connects a second agent under a name of its own.',
      ].join(' '),
      structured: {
        onlySells: true,
        businessId: m.businessId,
        agentId: m.agentId,
        expiry: Number(m.expiry),
        mandateHash,
        screen: screen(),
      },
      isError: false,
    }
  }

  async function authority(): Promise<ToolAnswer> {
    const item = await loadAgentItem(store)
    if (item && onlySells(item)) return sellingAuthority(item)
    return authorityAnswer(await open('authority'))
  }

  /** The names Avow serves for these suppliers, by business id, and none when it can't be asked. */
  async function registeredNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map()
    const send = options.fetch ?? processFetch
    try {
      const { apiUrl } = await loadSandboxDeployment(undefined, send)
      return await sandboxSupplierNames(apiUrl, [...new Set(ids)], send)
    } catch {
      return new Map()
    }
  }

  /** The name Avow serves for a seller that's none of the test businesses an answer knows. */
  const registeredName = async (supplier: string, { testName }: Pick<Namer, 'testName'>) =>
    testName(supplier) === undefined
      ? ((await registeredNames([supplier])).get(supplier) ?? null)
      : null

  /** What the agent can commit now, under the newest mandate it holds. */
  async function authorityAnswer(agent: SandboxAgent): Promise<ToolAnswer> {
    const { approvalRule: rule, approvalAbovePrice: abovePrice } = agent.mandate.message
    const left = await agent.left()
    // One read, so a figure is never told as the other's count.
    const counted = await agent.counted()
    const read = counted.by === 'unread' ? null : counted
    const { committedInPeriod: committed, dailyLeft, oneTimeLeft } = read ?? NOTHING_COUNTED
    const limit = agent.pricePeriodLimit
    // A count Avow couldn't give leaves what the agent can commit unknown, never all of it.
    const now =
      read && reservable({ left, dailyLeft, oneTimeLeft, period: limit && { ...limit, committed } })
    // Read whole or not at all, so a key that moves nothing is never told as one that spends.
    const signsOnly = await agent.signsOnly()
    const limits = await agent.limits()
    const named = await namerFrom(() =>
      sandboxTestBusinesses({
        suppliers: agent.suppliers,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      }),
    )
    const registered = await registeredNames(
      limits.suppliers.filter((id) => named.testName(id) === undefined),
    )
    const suppliers = mandateSuppliers(limits.suppliers, agent.suppliers, named, registered)
    return {
      text: [
        now === null
          ? "How much more your agent can commit right now isn't known, since Avow's count of what it committed and had approved can't be read. Try again in a minute."
          : signsOnly
            ? `Your agent can ask you to book up to ${usd(now)} more right now.`
            : `Your agent can commit up to ${usd(now)} more right now.`,
        `It holds at most ${usd(agent.authority)} in bookings at once, which Avow refuses past and the lock checks against Avow's approval, and ${usd(left)} of that is free.`,
        // A key with a one-time limit has no daily one, so nothing is said of a day.
        ...(signsOnly ? [SIGNS_ONLY_WORDS] : []),
        ...(agent.dailyLimit === null || signsOnly
          ? []
          : [
              `Its key moves at most ${usd(agent.dailyLimit)} a day, a limit your business set on chain${read ? `, and ${usd(dailyLeft)} of today's is left` : ''}.`,
            ]),
        ...(oneTimeLeft === null
          ? []
          : [
              `Its key has a one-time limit${agent.dailyLimit === null ? '' : ' too'}, with ${usd(oneTimeLeft)} of it left for good.`,
            ]),
        priceLimitSentence(agent.priceCapPerCommitment),
        ...periodLimitSentence(agent.pricePeriodLimit, committed, read?.by),
        suppliers.length === 0
          ? 'Its mandate names no supplier.'
          : `Its mandate lets it commit only with ${listed(suppliers.map((s) => s.said))}.`,
        ...new Set([...named.words(), ...(registered.size > 0 ? [BUSINESS_NAME_WORDS] : [])]),
        ...askSentence(rule, abovePrice),
      ].join(' '),
      structured: {
        canCommitNow: now,
        heldAtOnce: { limit: agent.authority, left },
        movedPerDay: signsOnly
          ? { limit: 0, left: 0 }
          : { limit: agent.dailyLimit, left: dailyLeft },
        ...(signsOnly ? { signsOnly } : {}),
        movedOnceLeft: oneTimeLeft,
        countedBy: counted.by,
        pricePerCommitment: priceLimit(agent.priceCapPerCommitment),
        pricePerPeriod: periodLimit(agent.pricePeriodLimit, committed),
        suppliers: suppliers.map(({ said: _, ...s }) => s),
        askBefore: {
          kind: rule.kind,
          reserveAbove: rule.kind === 'above' ? Number(rule.amount) / 1_000_000 : null,
          // Left out when the mandate asks above no price, so the answer reads as it did before.
          ...(abovePrice === undefined
            ? {}
            : { priceAbove: priceLimit(Number(abovePrice) / 1_000_000) }),
          words: buyerApprovalWords(rule, abovePrice),
        },
        business: agent.business,
        mandateHash: agent.mandateHash,
        screen: screen(),
      },
      isError: false,
    }
  }

  /** Whether an order from an offer would pass, as `check` answers for a service. */
  async function checkOrder(args: Record<string, unknown>): Promise<ToolAnswer> {
    const offer = readSharedOffer(args.offer)
    if (!offer) throw new RangeError("Give the offer, whole, as the supplier's agent gave it.")
    const quantity = args.quantity === undefined ? 1 : args.quantity
    if (typeof quantity !== 'number') throw new RangeError('The quantity is a number of units')
    const agent = await open('check')
    const answer = await agent.checkOrder({ offer, quantity, forPerson: true })
    const dollars = (micros: bigint | null) => (micros === null ? null : Number(micros) / 1_000_000)
    const amounts = answer.amounts && {
      needed: dollars(answer.amounts.needed),
      heldAtOnceLeft: dollars(answer.amounts.left),
      heldAtOnce: dollars(answer.amounts.authority),
      perCommitment: dollars(answer.amounts.capPerCommitment),
      movedPerDay: dollars(answer.amounts.dailyLimit),
      movedTodayLeft: dollars(answer.amounts.dailyLeft),
      price: dollars(answer.amounts.price ?? null),
      pricePerCommitment: priceLimit(dollars(answer.amounts.priceCapPerCommitment ?? null)),
      pricePerPeriod: periodOfAmounts(answer.amounts.pricePeriodLimit),
    }
    const what = `${quantity} of ${quotedText(offer.item.name)} from ${offer.supplier}`
    const price = dollars(answer.price)
    const unchecked = `It can't check ${SERVICE_PREFLIGHT_UNCHECKED.join(', ')}. The order can still be refused or lapse for any of those.`
    const shared = { supplier: offer.supplier, item: offer.item.name, quantity, price, amounts }
    if (answer.passes) {
      return {
        text: [
          `Ordering ${what} would pass now, and nothing was ordered.`,
          ...(answer.needsAdministrator
            ? ['Your mandate asks your person before this one, so an order of it waits on them.']
            : []),
          `It would reserve ${usd(amounts?.needed ?? null)}, which is what your mandate's reserve limits count. The price is ${usd(price)}, paid outside the lock.`,
          priceLimitSentence(amounts?.pricePerCommitment?.limit ?? null),
          ...periodSentenceOf(amounts?.pricePerPeriod ?? null),
          leftNowSentence(amounts),
          unchecked,
        ].join(' '),
        structured: {
          status: 'would_pass',
          ...(answer.needsAdministrator ? { needsAdministrator: true } : {}),
          ...shared,
          unchecked: [...SERVICE_PREFLIGHT_UNCHECKED],
        },
        isError: false,
      }
    }
    const layer = answer.layer === 'sdk' ? 'the SDK' : answer.layer
    const refused = answer.amounts && {
      code: answer.code,
      layer: answer.layer,
      amounts: answer.amounts,
    }
    return refusedAnswer(
      {
        text: [
          `Ordering ${what} wouldn't pass: ${layer} would refuse it, with reason code ${answer.code}. Nothing was ordered.`,
          refused
            ? refusalSentence(refused, answer.resumesAt ?? null)
            : "The offer can't be priced in that quantity, so check the offer and how many units it takes in one booking.",
        ].join(' '),
        structured: {
          status: 'would_be_refused',
          code: answer.code,
          layer: answer.layer,
          ...(refused
            ? {
                sentence: refusalSentence(refused, answer.resumesAt ?? null),
                ...retryFacts(refused, answer.resumesAt ?? null),
              }
            : {}),
          ...shared,
        },
        isError: false,
      },
      answer.code,
    )
  }

  async function check(args: Record<string, unknown>): Promise<ToolAnswer> {
    if (namesConstraints(args)) return tools.quoteGpu('check', args)
    if (args.offer !== undefined) {
      if (args.reserve !== undefined) {
        throw new RangeError('Give a reserve to check a GPU booking, or an offer to check an order')
      }
      return checkOrder(args)
    }
    const reserve = args.reserve
    if (typeof reserve !== 'number') {
      throw new RangeError('The check needs a reserve in dollars, or an offer to order from')
    }
    const agent = await open('check')
    const eligible = await eligibleSuppliers(agent)
    const { gpu, count, hours, supplier } = readGpuBooking(args, eligible)
    if (supplier === null) return supplierRequired(eligible)
    const answer = await agent.check({ supplier, resource: { gpu, count, hours }, reserve })
    const dollars = (micros: bigint | null) => (micros === null ? null : Number(micros) / 1_000_000)
    const amounts = {
      needed: dollars(answer.amounts.needed),
      heldAtOnceLeft: dollars(answer.amounts.left),
      heldAtOnce: dollars(answer.amounts.authority),
      perCommitment: dollars(answer.amounts.capPerCommitment),
      movedPerDay: dollars(answer.amounts.dailyLimit),
      movedTodayLeft: dollars(answer.amounts.dailyLeft),
      price: dollars(answer.amounts.price ?? null),
      pricePerCommitment: priceLimit(dollars(answer.amounts.priceCapPerCommitment ?? null)),
      pricePerPeriod: periodOfAmounts(answer.amounts.pricePeriodLimit),
    }
    const unchecked = `It doesn't check ${PREFLIGHT_UNCHECKED.join(' or ')}, so booking can still be refused there.`
    if (answer.passes) {
      return {
        text: [
          `Booking ${usd(reserve)} with ${supplier} for ${count} ${shownText(gpu)} for ${hours} hour${hours === 1 ? '' : 's'} would pass now, and nothing was booked.`,
          leftNowSentence(amounts),
          `Its price comes to ${usd(amounts.price)} at the supplier's rate, paid outside the lock.`,
          priceLimitSentence(amounts.pricePerCommitment?.limit ?? null),
          ...periodSentenceOf(amounts.pricePerPeriod),
          unchecked,
        ].join(' '),
        structured: {
          status: 'would_pass',
          supplier,
          resource: { gpu, count, hours },
          amounts,
          unchecked: [...PREFLIGHT_UNCHECKED],
        },
        isError: false,
      }
    }
    const refused = { code: answer.code, layer: answer.layer, amounts: answer.amounts }
    return refusedAnswer(
      {
        text: [
          `Booking ${usd(reserve)} with ${supplier} wouldn't pass: ${answer.layer === 'sdk' ? 'the SDK' : answer.layer} would refuse it, with reason code ${answer.code}. Nothing was booked.`,
          refusalSentence(refused, answer.resumesAt ?? null),
        ].join(' '),
        structured: {
          status: 'would_be_refused',
          code: answer.code,
          layer: answer.layer,
          sentence: refusalSentence(refused, answer.resumesAt ?? null),
          ...retryFacts(refused, answer.resumesAt ?? null),
          supplier,
          amounts,
        },
        isError: false,
      },
      answer.code,
    )
  }

  async function book(args: Record<string, unknown>): Promise<ToolAnswer> {
    if (namesConstraints(args)) return tools.quoteGpu('book', args)
    const reserve = args.reserve
    if (typeof reserve !== 'number') throw new RangeError('The booking needs a reserve in dollars')
    const agent = await open('book')
    const eligible = await eligibleSuppliers(agent)
    const { gpu, count, hours, supplier } = readGpuBooking(args, eligible)
    if (supplier === null) return supplierRequired(eligible)
    try {
      const intent = readIntentArgs(args)
      const c = await agent.book({ supplier, resource: { gpu, count, hours }, reserve, ...intent })
      const checks = await c.verify()
      const accepted = await Promise.race([
        c.accepted(),
        new Promise<null>((done) => setTimeout(() => done(null), ACCEPTANCE_WAIT_MS).unref()),
      ])
      const passed = checks.filter((k) => k.passed).length
      const head = commitmentHead(
        c,
        accepted === true ? 'accepted' : accepted === false ? 'missed' : 'awaited',
      )
      return {
        text: [
          ...bookedHeadLines(head),
          `It holds ${count} ${shownText(gpu)} for ${hours} hour${hours === 1 ? '' : 's'} with ${supplier}.`,
          accepted === true
            ? 'The supplier checked the commitment and accepted it on the lock.'
            : accepted === false
              ? "The supplier didn't accept it in time, so the reserve goes back to the business."
              : "The supplier hasn't accepted it yet, and the commitments tool shows when it does.",
          `On this machine the open verifier passed ${passed} of ${checks.length} checks.`,
          `Your agent has ${usd(c.left)} left of its ${usd(agent.authority)} held at once.`,
          `Anyone can check the commitment against the chain at ${c.link}`,
        ].join(' '),
        structured: {
          status: 'committed',
          reserve: c.amount,
          supplier,
          resource: { gpu, count, hours },
          accepted,
          checks: checks.map((k) => ({ ...k })),
          reference: wireFacts(c.reference),
          link: c.link,
          ...bookedHeadFacts(head),
          left: c.left,
          screen: screen(),
        },
        isError: false,
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      const dollars = (micros: bigint | null) =>
        micros === null ? null : Number(micros) / 1_000_000
      // A reserve that never landed with no reason given is a failure, and nothing refused it.
      const failed = error.layer === 'unknown'
      const answer: ToolAnswer = {
        text: failed
          ? `The booking failed, with reason code ${error.code}. ${error.message}`
          : `Refused by ${error.layer === 'sdk' ? 'the SDK' : error.layer}, with reason code ${error.code}. ${error.message}`,
        structured: {
          status: failed ? 'failed' : 'refused',
          code: error.code,
          layer: error.layer,
          sentence: error.message,
          ...retryFacts(error, error.resumesAt),
          amounts: {
            needed: dollars(error.amounts.needed),
            left: dollars(error.amounts.left),
            heldAtOnce: dollars(error.amounts.authority),
            perCommitment: dollars(error.amounts.capPerCommitment),
            movedPerDay: dollars(error.amounts.dailyLimit),
            movedToday: dollars(error.amounts.dailyLeft),
            price: dollars(error.amounts.price ?? null),
            pricePerCommitment: priceLimit(dollars(error.amounts.priceCapPerCommitment ?? null)),
            pricePerPeriod: periodOfAmounts(error.amounts.pricePeriodLimit),
          },
          screen: screen(),
        },
        isError: false,
      }
      return refusedAnswer(answer, error.code)
    }
  }

  async function verify(args: Record<string, unknown>): Promise<ToolAnswer> {
    const link = typeof args.link === 'string' ? args.link : ''
    if (link.trim() === '') throw new RangeError('The check needs the link the other agent shared')
    const payee =
      typeof args.payee === 'string' && args.payee.trim() !== '' ? args.payee.trim() : null
    if (payee !== null && !isPayee(payee)) throw new RangeError(`${payee} isn't an address`)
    const checked = await checkShared(payee ? { link, payee } : { link })
    const answer = {
      text: sharedSentences(checked).join(' '),
      structured: sharedJson(checked),
      isError: false,
    }
    return checked.standing ? answer : refusedAnswer(answer, checked.reason)
  }

  async function commitmentEvents(args: Record<string, unknown>): Promise<ToolAnswer> {
    const id = typeof args.commitmentId === 'string' ? args.commitmentId.trim() : ''
    if (!/^0x[0-9a-fA-F]{64}$/.test(id)) {
      throw new RangeError("The read needs a commitment's id, 0x and 64 hex characters")
    }
    const from = typeof args.from === 'string' ? args.from.trim() : ''
    if (from !== '' && !/^[0-9]{1,20}$/.test(from))
      throw new RangeError(`${from} isn't a block number`)
    const read = await sandboxCommitmentEvents(id as Hex, {
      store,
      ...(from !== '' ? { from: BigInt(from) } : {}),
    })
    const lines = read.events.map(
      (e) =>
        `${e.code} at ${new Date(Number(e.at) * 1000).toISOString()}, block ${e.blockNumber}, transaction ${e.transactionHash}. ${eventSentence(e)}`,
    )
    const more =
      read.next === null
        ? 'That reads up to the latest final block.'
        : `The read stopped at block ${read.readTo}. Call again with from ${read.next} for later blocks.`
    const unread =
      read.unread.length === 0
        ? ''
        : ` The lock also logged ${read.unread.length} step${read.unread.length === 1 ? '' : 's'} for it that this SDK can't state.`
    return {
      text: `${
        lines.length === 0
          ? 'The lock logged nothing for that commitment in the blocks read.'
          : lines.join('\n')
      }\n${more}${unread} These are notices of what the lock logged. They grant nothing and prove nothing on their own, so check the commitment with verify before you act on one.`,
      structured: {
        reference: wireFacts(read.reference),
        events: wireFacts(read.events),
        readTo: read.readTo.toString(),
        next: read.next === null ? null : read.next.toString(),
        unread: read.unread,
      },
      isError: false,
    }
  }

  async function topUp(): Promise<ToolAnswer> {
    const t = await agentTopUp({ store, ...(options.fetch ? { fetch: options.fetch } : {}) })
    const next = new Date(Number(t.nextAt) * 1000).toISOString()
    if (t.state === 'not_yet') {
      return {
        text: `Your business had its top-up for today, so nothing was sent. It can ask again at ${next}.`,
        structured: { state: t.state, nextAt: Number(t.nextAt) },
        isError: false,
      }
    }
    const dollars = toDollars(BigInt(t.amount))
    return {
      text: `The sandbox faucet is sending your business ${usd(dollars)} in test dollars, to its account and not its lock, so your agent's limits are the same. The transfer is ${t.outcome === 'landed' ? 'on Tempo' : 'on its way to Tempo'}: ${t.transactionHash}. Your business can top up again at ${next}.`,
      structured: {
        state: t.state,
        amount: dollars,
        transactionHash: t.transactionHash,
        outcome: t.outcome,
        nextAt: Number(t.nextAt),
      },
      isError: false,
    }
  }

  /** Where a request stands, in the words an agent acts on. */
  function requestSentence(asked: AskedChange): string {
    const { request, link } = asked
    const s = request.status
    // One sale changes no limit, so none of the words about a change landing fit it.
    if (request.kind === 'sale') return saleSentence(request.status.state, link)
    if (request.kind === 'booking')
      return bookingRequestSentence(
        request.id,
        request.status.state,
        link,
        request.terms.terms.template !== GPU_RESERVATION,
      )
    switch (s.state) {
      case 'waiting':
        return `It waits for your business's administrator until ${new Date(Number(request.expiresAt) * 1000).toISOString()}. Send your person this link to decide it with their passkey: ${link}. Keep within your current limits until it's active.`
      case 'approved':
        return "It's approved, and the administrator's passkey still has to sign the new limit within an hour of approving. Keep within your current limits until it's active."
      case 'executing':
        return "It's approved and the change is landing. Keep within your current limits until it's active."
      case 'active':
        return request.kind === 'seller_mandate'
          ? `It is active. Your agent reads its seller's mandate before it next publishes, quotes or accepts, and holds itself to it. ${SELLER_MANDATE_HELD_BY}`
          : 'It is active. Your agent picks up the new limit the next time it reads its mandates, within half a minute.'
      case 'declined':
        return 'Your business declined it, so nothing changed.'
      case 'expired':
        return 'It lapsed before the change landed, so nothing changed.'
      case 'stale':
        return "Your agent's limits changed since it asked, so it can never apply. Check authority and ask again if you still need to."
      case 'failed':
        return `The change didn't land, so nothing changed. ${describeReason(s.reason)}.`
      case 'cancelled':
        return 'It was taken back before anyone decided it, so nothing changed.'
    }
  }

  /** Where a request to approve one sale stands. It can be made while approved, once. */
  function saleSentence(state: ApprovalRequest['status']['state'], link: string): string {
    switch (state) {
      case 'waiting':
        return `It waits for your business's administrator. Send your person this link to decide it with their passkey: ${link}. Don't make the sale until it's approved.`
      case 'approved':
        return 'Your administrator approved this one sale. It can be made once, within a day of the approval, and no limit changed.'
      case 'active':
        return 'This sale was made on its approval, which is now used up.'
      case 'declined':
        return 'Your business declined this sale.'
      case 'expired':
        return 'It lapsed, so this sale needs asking for again.'
      case 'stale':
        return "The seller's mandate changed since it was asked, so this approval can never be used."
      case 'executing':
      case 'failed':
        throw new RangeError('a request for one sale has no change to land')
      case 'cancelled':
        throw new RangeError('only a setup is ever cancelled')
    }
  }

  /**
   * Where a request to approve one booking stands. It's funded while approved, once, and the
   * approval changes no limit.
   */
  function bookingRequestSentence(
    id: string,
    state: ApprovalRequest['status']['state'],
    link: string,
    /** Whether it's an order from a seller's agent, which this server funds by itself. */
    ordered: boolean,
  ): string {
    switch (state) {
      case 'waiting':
        return `It waits for your business's administrator. Send your person this link to review it on Avow, where they approve or decline it with their passkey: ${link}. Nothing is booked until it's approved.`
      case 'approved':
        if (ordered)
          return `Your administrator approved this one booking, and none of your limits changed. Your agent books it by itself while this server runs. Call confirm_booking with request ${id} to hear where it got to, or to carry it on.`
        return `Your administrator approved this one booking, and none of your limits changed. Call confirm_booking with request ${id} to book it. The approval lasts an hour at most.`
      case 'active':
        return 'This booking was funded on its approval, which is now used up.'
      case 'declined':
        return 'Your business declined this booking.'
      case 'expired':
        return ordered ? 'It lapsed.' : 'It lapsed. Call book again for a new card.'
      case 'stale':
        return `Your agent's mandate changed since it asked, so this approval can never be used.${ordered ? '' : ' Call book again for a new card.'}`
      case 'executing':
        return "Your administrator's passkey sent this booking's reserve, and Avow hasn't read it on the lock yet. It's booked only once it's there and the seller accepts."
      case 'failed':
        return "The reserve your administrator's passkey sent never reached the lock."
      case 'cancelled':
        throw new RangeError('only a setup is ever cancelled')
    }
  }

  function requestFacts(asked: AskedChange) {
    const { request, link } = asked
    return {
      id: request.id,
      kind: request.kind,
      state: request.status.state,
      expiresAt: Number(request.expiresAt),
      link,
      change: { ...changeWords(request) },
      sentence: requestSentence(asked),
    }
  }

  /**
   * How an answer about a request a tool just asked for opens: the link and what it approves, so
   * the person never digs it out of a paragraph. The request's id is kept for request_status, and
   * the page opens in the person's browser only for a request this call made that waits, once,
   * where the opener allows it. Opening grants nothing, since the page still asks for the passkey.
   */
  async function askLead(
    made: AskedChange,
    madeNow = true,
  ): Promise<{ lead: string; opened: boolean }> {
    const { request, link } = made
    const fresh = (await keepAsked(store, request.id)) && madeNow
    const waits = request.status.state === 'waiting'
    const opened =
      fresh && waits && (await opener.open({ kind: 'request', requestId: request.id }, link)).opened
    const what = changeWords(request).title.toLowerCase()
    if (!waits) return { lead: `Request ${request.id} asks your business to ${what}.`, opened }
    return {
      lead: opened
        ? `Opened the page where your person approves this with their passkey, in the default browser on this computer. It asks your business to ${what}. ${linkToo(link)}`
        : `Send your person this link, where they approve with their passkey: ${link}. It asks your business to ${what}, and the link grants nothing by itself.`,
      opened,
    }
  }

  /** What an answer needs to name the sellers and say a time as the person reads it. */
  async function telling(): Promise<OrderTelling> {
    // The demo GPU supplier is known only from the suppliers the agent was connected with.
    const suppliers = (await loadAgentItem(store))?.suppliers ?? []
    const { aloud, testName, unread, words } = await namerFrom(() =>
      sandboxTestBusinesses({ suppliers, ...(options.fetch ? { fetch: options.fetch } : {}) }),
    )
    const zone = options.zone?.() ?? null
    // Where this computer isn't the person's, their last want says the time where they are.
    const theirs = zone === null ? await personOffset(store) : null
    const offsetAt =
      zone !== null
        ? { offsetAt: offsetsOf(zone) }
        : theirs === null
          ? {}
          : { offsetAt: () => theirs }
    const name = unread ? maybeTestBusiness : aloud
    return { name, testName, unread, words, now: clock(), passkeyPays: connected, ...offsetAt }
  }

  /** The change the model asked for, from the tool's arguments, refused when they don't fit. */
  async function asked(agent: SandboxAgent, given: Record<string, unknown>): Promise<AskedChange> {
    const args = readChangeArgs(given)
    switch (args.kind) {
      case 'raise_limit': {
        const limit = args.limit
        if (limit !== 'per_commitment' && limit !== 'open_reserves') {
          throw new RangeError('limit is per_commitment or open_reserves')
        }
        if (typeof args.to !== 'number') throw new RangeError('to is the new limit in dollars')
        return agent.askToRaise({ limit, to: args.to })
      }
      case 'name_supplier':
        if (typeof args.supplier !== 'string' || args.supplier.trim() === '') {
          throw new RangeError("supplier is the supplier's Avow business id")
        }
        return agent.askToNameSupplier(args.supplier.trim())
      case 'open_mode':
        if (typeof args.cap !== 'number') throw new RangeError('cap is the most in dollars')
        return agent.askToOpen(args.cap)
      case 'change':
        return agent.askToChange(readChangeInput(args))
    }
  }

  async function requestChange(args: Record<string, unknown>): Promise<ToolAnswer> {
    // Asking reads the authority the agent holds now, which is where a raise starts from.
    const made = await asked(await open('authority'), args)
    const facts = requestFacts(made)
    const rows = facts.change.rows.map(changeRowText)
    const { lead, opened } = await askLead(made)
    return {
      text: `${lead}\n\nAsked your business to ${facts.change.title.toLowerCase()}${rows.length ? `: ${rows.join(', ')}` : ''}, request ${made.request.id}. ${facts.sentence}`,
      structured: { ...facts, opened },
      isError: false,
    }
  }

  /** How a model finishes guided setup, in place of a command it can't run. */
  const HOW_TO_ASK = `call ${GUIDED_TOOL} with guided answers from your person`

  /**
   * Guided setup from a tool. A model can't ask its person a question here, so answers still
   * missing come back named, with the exact call to make, and nothing is asked until all are in.
   */
  async function guidedTerms(
    input: GuidedInput,
  ): Promise<(BargainAsk & { kept?: string }) | { needs: ReturnType<typeof guidedNeeds> }> {
    const mine = await services()
    // Under a mandate in force, guided setup asks only for one that replaces it and lets the
    // agent bargain over the terms the person named, with every other limit as it stands.
    const standing = await mine.sellerStanding()
    // The accept-at price is the folder's own, so with no mandate to ask for it's set by itself.
    const { accept_at: acceptAt, ...others } = input
    if (standing.state !== 'missing' && acceptAt !== undefined) {
      const set = await setAcceptAt(mine, acceptAt, { asking: others.may_bargain !== undefined })
      if ('stop' in set || Object.values(others).every((v) => v === undefined)) return set
      const next: Awaited<ReturnType<typeof guidedTerms>> = await guidedTerms(others)
      if ('shown' in next) return { ...next, shown: [set.said, ...next.shown] }
      if ('said' in next) return { said: `${set.said} ${next.said}` }
      return 'stop' in next ? { stop: `${set.said} ${next.stop}` } : next
    }
    if (standing.state === 'in_force' && input.may_bargain !== undefined) {
      const ignored = (Object.keys(input) as (keyof GuidedInput)[]).filter(
        (key) => key !== 'may_bargain' && input[key] !== undefined,
      )
      const unused = ignoredWords(ignored, `call ${GUIDED_TOOL} with terms written whole`)
      const asked = bargainAsk(
        standing.chain.current.signed.message,
        input.may_bargain,
        openedByAll(await mine.published()),
      )
      if (!unused) return asked
      if ('shown' in asked) return { ...asked, shown: [unused, ...asked.shown] }
      return 'said' in asked
        ? { said: `${unused} ${asked.said}` }
        : { stop: `${unused} ${asked.stop}` }
    }
    const published = await mine.published()
    const category = soldCategory(published)
    const selling = sellingOf(published, category)
    if ('ok' in selling) return { stop: problemWords(selling) }
    const read = readGuidedInput(input, selling, BigInt(Math.floor(Date.now() / 1000)))
    if ('error' in read) throw new RangeError(read.error)
    if (!read.ok) return { needs: guidedNeeds(input, selling, read.missing) }
    const built = await mine.termsToSell(read.answers, category)
    if (!built.ok) return { stop: problemWords(built) }
    const kept = await keepAnswered(mine, selling, read.acceptAt)
    return {
      terms: built.terms,
      shown: [...termsLines(built.terms, selling), ...(kept ? [kept] : [])],
      ...(kept && read.acceptAt !== undefined ? { kept } : {}),
    }
  }

  async function requestSellerMandate(args: Record<string, unknown>): Promise<ToolAnswer> {
    let terms: SellerMandateTerms
    let shown: string[] = []
    let priceSaid: string | null = null
    if (args.terms === undefined) {
      const guided = typeof args.guided === 'object' && args.guided !== null ? args.guided : {}
      const built = await guidedTerms(guided as GuidedInput)
      if ('needs' in built) {
        const { text, structured } = built.needs
        return { text, structured: { asked: false, guidedSetup: structured }, isError: false }
      }
      if ('stop' in built) {
        return { text: built.stop, structured: { asked: false, notice: built.stop }, isError: true }
      }
      if ('said' in built) {
        return {
          text: built.said,
          structured: { asked: false, notice: built.said },
          isError: false,
        }
      }
      terms = built.terms
      shown = built.shown
      priceSaid = 'kept' in built && built.kept ? built.kept : null
    } else {
      const read = sellerMandateTermsJson.safeParse(args.terms)
      if (!read.success) {
        throw new RangeError(
          "terms has to be a seller's mandate's terms as the spec writes them, with amounts and times as decimal strings",
        )
      }
      terms = read.data
    }
    const outcome = await (await services()).askToSell(terms).catch((error: unknown) => {
      if (error instanceof SellAskWaiting) return error
      throw error
    })
    // One ask is open at a time. These terms weren't sent, so the answer says nothing was asked,
    // shows what the ask that waits carries, and says how to change it.
    if (outcome instanceof SellAskWaiting) {
      const facts = requestFacts(outcome.asked)
      // This ask waited from before, so its page isn't opened again.
      const { lead, opened } = await askLead(outcome.asked, false)
      return {
        // The price is the folder's own, so it was set though nothing was asked.
        text: `${lead}\n\n${[...waitingAskLines(outcome.asked, outcome.terms), ...(priceSaid ? [priceSaid] : [])].join(' ')}`,
        structured: { ...facts, asked: false, waiting: outcome.asked.request.id, opened },
        isError: false,
      }
    }
    if (!outcome.ok) {
      return refusedAnswer(
        {
          text: outcome.notice,
          structured: { asked: false, reason: outcome.reason, notice: outcome.notice },
          isError: false,
        },
        outcome.reason,
      )
    }
    const facts = requestFacts(outcome.asked)
    const { lead, opened } = await askLead(outcome.asked)
    return {
      text: `${lead}\n\n${[
        `Asked your business to ${facts.change.title.toLowerCase()}, request ${outcome.asked.request.id}.`,
        ...shown,
        ...askLines(outcome.asked, HOW_TO_ASK, false).slice(1),
      ].join(' ')}`,
      structured: { asked: true, ...facts, opened },
      isError: false,
    }
  }

  /**
   * What `sell` answers for an order while Avow holds no seller's mandate for the agent. An ask
   * that waits is said to, and the order waits with it. With no ask yet, guided setup's answers
   * are named with the exact call. An ask that ended with no mandate declines the order, so its
   * buyer hears why now and can order elsewhere. A kept ask that reads as signed ended the same
   * way, since Avow serves this agent no mandate, and nothing here says one is in force.
   */
  async function sellWithoutMandate(
    orderId: string,
    facts: JsonFacts,
    kept: Awaited<ReturnType<SandboxServices['keptSellAsk']>>,
  ) {
    const mine = await services()
    const answer = (text: string, more: JsonFacts = {}): ToolAnswer => ({
      text,
      structured: {
        ...facts,
        step: null,
        acceptedIn: null,
        refused: 'seller_mandate.missing',
        ...more,
      },
      isError: true,
    })
    if (kept?.asked) {
      const { request } = kept.asked
      const lines = askLines(kept.asked, HOW_TO_ASK, false)
      if (!hasSettled(request)) {
        return answer(
          `${lines.join(' ')} Order ${orderId} waits. Call sell again once request_status says the request is active, and it's quoted if the signed limits cover it.`,
          { request: request.id },
        )
      }
      const sent = { reason: 'supplier.not_authorized', retryAt: null, available: null } as const
      await mine.decline(orderId, { ...sent, current: null })
      return answer(
        `${lines.join(' ')} Declined order ${orderId}, so its buyer hears supplier.not_authorized now.`,
        { request: request.id, step: 'declined', reason: sent.reason },
      )
    }
    const built = await guidedTerms({})
    if ('needs' in built) {
      return answer(
        `No quote was sent for order ${orderId}, and it wasn't declined. ${built.needs.text} Order ${orderId} waits meanwhile. Call sell again once the mandate is signed, and it's quoted if the signed limits cover it.`,
        { guidedSetup: built.needs.structured },
      )
    }
    return answer(
      `No quote was sent for order ${orderId}, and it wasn't declined. ${'stop' in built ? built.stop : ''}`.trim(),
    )
  }

  async function requestSaleApproval(args: Record<string, unknown>): Promise<ToolAnswer> {
    const orderId = typeof args.order === 'string' ? args.order.trim() : ''
    if (orderId === '') throw new RangeError('Give the id of the order, from orders')
    const mine = await services()
    const waiting = (await mine.inbox()).find((o) => o.orderId === orderId)
    if (waiting?.status !== 'requested') {
      return {
        text: `No new order ${orderId} is waiting on your business, so there's no sale to ask about. It may have lapsed, been quoted, or its next step is the buyer's.`,
        structured: { order: orderId, asked: false },
        isError: true,
      }
    }
    const outcome = await mine.askToApproveSale(waiting)
    if (!outcome.ok) {
      return refusedAnswer(
        {
          text: outcome.notice,
          structured: {
            order: orderId,
            asked: false,
            reason: outcome.reason,
            notice: outcome.notice,
          },
          isError: false,
        },
        outcome.reason,
      )
    }
    const facts = requestFacts(outcome.asked)
    // A sale already waiting on a person keeps its link, and its page opens only for a fresh ask.
    const { lead, opened } = await askLead(outcome.asked, outcome.askedNow)
    return {
      text: `${lead}\n\n${saleWaitSentence(orderId, outcome.asked)} ${requestSentence(outcome.asked)}`,
      structured: { order: orderId, asked: true, ...facts, opened },
      isError: false,
    }
  }

  /** What an agent is told of an order that waits on a person to approve its one sale. */
  const saleWaitSentence = (orderId: string, asked: AskedChange | null) =>
    `Order ${orderId} waits on your administrator to approve this one sale, which your seller's mandate hands to a person${asked ? `, request ${asked.request.id}` : ''}. No quote was sent, and the order stays open with nothing new said to its buyer. Call sell again once ${asked ? 'request_status says it is approved' : 'that ask is approved'}, and it's quoted, once. An order lapses ten minutes after it was built, and its buyer can send the same order again for up to an hour, so the order of the same units from the same offer version open when the sale is approved is quoted on it, or the buyer's next one within a day. If the sale is declined or lapses, sell declines the order with supplier.not_authorized.`

  /**
   * The request `request_status` reads: the id it was given, or with none, the one request this
   * folder's tools asked for that hasn't settled. Several, or none, are named instead.
   */
  async function requestToRead(
    given: unknown,
    read: (id: string) => Promise<AskedChange>,
  ): Promise<AskedChange | ToolAnswer> {
    const id = typeof given === 'string' ? given.trim() : given
    if (id !== undefined && id !== null && id !== '') {
      if (typeof id !== 'string' || !isApprovalRequestId(id)) {
        throw new RangeError(
          'id is the request id request_change, request_seller_mandate, request_sale_approval, sell or confirm_booking answered with, 32 lower-case hex characters',
        )
      }
      return read(id)
    }
    const open: AskedChange[] = []
    for (const kept of (await askedRequests(store)).reverse()) {
      const asked = await read(kept).catch(() => null)
      if (asked && !hasSettled(asked.request)) open.push(asked)
    }
    const only = open.length === 1 ? open[0] : undefined
    if (only) return only
    return {
      text:
        open.length === 0
          ? 'No request this folder asked for still waits, so give the id of the request you mean, from the answer that asked for it. Nothing was read.'
          : `${open.length} requests this folder asked for still wait, ${open.map((a) => `${a.request.id} to ${changeWords(a.request).title.toLowerCase()}`).join('; ')}. Call request_status again with the id of the one you mean.`,
      structured: {
        waiting: open.map((a) => ({
          id: a.request.id,
          kind: a.request.kind,
          state: a.request.status.state,
        })),
      },
      isError: open.length === 0,
    }
  }

  /**
   * What the answer about an earlier purchase says when the person turned down the same item from
   * the same seller in the last day, by Avow's record of what this folder asked. A read that fails
   * says nothing, since the answer stands without it.
   */
  async function turnedDownBefore(bought: {
    supplier: string
    item: string
  }): Promise<string | null> {
    const calls = { store, ...(options.fetch ? { fetch: options.fetch } : {}) }
    const ids = (await askedRequests(store)).slice(-TURNED_DOWN_READ).reverse()
    // A read is tried again for a while when Avow is slow, and the answer never waits that long.
    const late = new Promise<null>((done) => setTimeout(done, TURNED_DOWN_WAIT_MS, null).unref())
    const read = await Promise.all(
      ids.map((id) => Promise.race([agentRequest(id, calls).catch(() => null), late])),
    )
    const requests = read.flatMap((r) => (r ? [r.request] : []))
    return turnedDownSentence(requests, bought, await telling())
  }

  async function requestStatus(args: Record<string, unknown>): Promise<ToolAnswer> {
    const asksToWait = readWait(args)
    const waitMs = connected ? Math.min(asksToWait, CONNECTED_WAIT * 1000) : asksToWait
    const calls = { store, ...(options.fetch ? { fetch: options.fetch } : {}) }
    const read = (id: string) => agentRequest(id, calls)
    const found = await requestToRead(args.id, read)
    if ('text' in found) return found
    const over = await letGoHere(found)
    if (over) return over
    const until = Date.now() + waitMs
    const pauseMs = options.pollEvery ?? 2000
    const asked =
      waitMs <= 0
        ? found
        : await awaitRequest({
            first: found,
            read: () => read(found.request.id),
            pause: () =>
              new Promise((r) => setTimeout(r, Math.min(pauseMs, Math.max(0, until - Date.now())))),
            signal: AbortSignal.timeout(waitMs),
          })
    // Read before the booking is carried on, since the folder lets go of one that ended.
    const money = await endedMoney(asked)
    // Without confirm_booking this is the call that carries a decided booking on, or hears it did.
    if (asked.request.kind === 'booking' && !has('confirm_booking')) {
      const { state } = asked.request.status
      const carries = state !== 'declined' || (await keptAsk(asked.request.id)) === 'kept'
      if (state !== 'waiting' && carries) {
        // Waiting on the person and then on the seller comes out of the one wait asked for.
        const carried = await carryBooking(
          asked.request.id,
          Math.max(1000, until - Date.now()),
        ).catch((error: unknown) => {
          // Their no is said all the same, beside what the lock shows or that it couldn't be read.
          if (state !== 'declined' || error instanceof AlreadyBought) throw error
          return null
        })
        // A no is the answer, unless the lock holds the booking all the same.
        if (carried && (state !== 'declined' || money?.at === 'on_lock')) return carried
      }
    }
    const sentence = await decidedSentence(asked, money)
    const structured = { ...requestFacts(asked), sentence }
    const answer = { text: sentence, structured, isError: false }
    const { status } = asked.request
    // A change that failed to land says why, so it ends with what to do next about that code.
    return status.state === 'failed' ? refusedAnswer(answer, status.reason) : answer
  }

  /** Whether the folder still keeps the booking a request asks about, saw it end, or holds none. */
  async function keptAsk(requestId: string): Promise<'kept' | 'ended' | 'unknown'> {
    const held = await heldBooking(store, requestId)
    if (held) return held.ended ? 'ended' : 'kept'
    const item = await loadAgentItem(store)
    if (!item) return 'unknown'
    const { chainId, lock } = item.business
    const waits = await waitingBooking(store, { chainId, verifyingContract: lock }, requestId)
    return waits ? 'kept' : 'unknown'
  }

  /** Whether its person dropped the booking a request asks about, by this folder's own record. */
  async function bookingDropped(requestId: string): Promise<boolean> {
    const commitmentId = await commitmentAsked(requestId)
    return commitmentId !== null && dropped.has(commitmentId)
  }

  /** What an answer says of a booking its person dropped, in place of the link to approve it. */
  async function droppedAnswer(requestId: string): Promise<ToolAnswer> {
    const calls = { store, ...(options.fetch ? { fetch: options.fetch } : {}) }
    const { request } = await agentRequest(requestId, calls)
    if (request.kind !== 'booking') throw new Error(`Request ${requestId} asks about no booking.`)
    const money = await (await services()).heldForRequest(request)
    return {
      text: `Your person dropped the order this request asked about, so this agent funds nothing new for it. Don't send its link to your person, and if they were sent it, tell them to leave it${isOver(money) ? '' : ', since approving there can still book it'}. ${heldSentence(money)} If they want it after all, ask them first.`,
      structured: { id: request.id, kind: request.kind, state: 'order_dropped', held: money.at },
      isError: false,
    }
  }

  /**
   * An answer with no way to approve a booking its person dropped. Every answer passes here as it
   * leaves, so whichever tool or run wrote the link, a dropped booking's never goes out.
   */
  async function withoutDropped(answer: ToolAnswer): Promise<ToolAnswer> {
    const signing = /#sign-([0-9a-f]{32})\b/g
    const said = quotedSpans(answer.text)
      .map((part) => (part.quoted ? '' : part.text))
      .join(' ')
    const { approval, link } = answer.structured as {
      approval?: { link?: unknown }
      link?: unknown
    }
    const asks = `${said} ${String(approval?.link ?? '')}`
    for (const [, id] of asks.matchAll(signing)) {
      if (id && (await bookingDropped(id))) return droppedAnswer(id)
    }
    // A request decided since is said as it stands, without the link to it. With a record that can't
    // be read the link goes too, and what became of the booking is still said.
    const [, decided] = String(link ?? '').match(/#sign-([0-9a-f]{32})$/) ?? []
    const gone = (id: string) =>
      bookingDropped(id).catch((error: unknown) => {
        if (error instanceof DroppedUnread) return true
        throw error
      })
    if (!decided || !(await gone(decided))) return answer
    const { link: _, ...structured } = answer.structured
    return { ...answer, structured }
  }

  /** The commitment a request asks about, by this folder's own record, or null where it keeps none. */
  async function commitmentAsked(requestId: string): Promise<Hex | null> {
    const held = await heldBooking(store, requestId)
    if (held) return held.commitmentId
    const item = await loadAgentItem(store)
    if (!item) return null
    const { chainId, lock } = item.business
    const waits = await waitingBooking(store, { chainId, verifyingContract: lock }, requestId)
    return waits?.agreement.message.commitmentId ?? null
  }

  /** How the agent takes an order back while its person decides, in the calls this server lists. */
  async function withdrawStep(orderId: string): Promise<string> {
    const listed =
      options.tools !== undefined || (await agentSets()).includes(TOOL_SET_OF.withdraw_order)
    return `If your person changes their mind before they approve, call ${listed ? '' : 'enable_tools with ["advanced"], then '}withdraw_order with order ${orderId}. That id is only for the call, so leave it out of what you tell them.`
  }

  /**
   * An answer that leaves a booking waiting on its person, with the id of the order that went out for
   * it and how to take it back. An ask made before any order went out has none, and its person's no
   * is what ends it. Every answer passes here, so whichever tool put the booking to them says it.
   */
  async function withWithdrawal(answer: ToolAnswer): Promise<ToolAnswer> {
    const { approval, id, kind, state, order } = answer.structured as {
      approval?: { request?: unknown; state?: unknown }
      id?: unknown
      kind?: unknown
      state?: unknown
      order?: unknown
    }
    const asks = approval ?? (kind === 'booking' ? { request: id, state } : null)
    if (asks?.state !== 'waiting' || typeof asks.request !== 'string') return answer
    if (!has('withdraw_order')) return answer
    // The answer stands without the id where the store can't be read for it.
    const kept = async (request: string) => {
      const commitmentId = await commitmentAsked(request)
      return commitmentId && openOrderFor(store, commitmentId)
    }
    const sent = typeof order === 'string' ? order : await kept(asks.request).catch(() => null)
    if (!sent) return answer
    return {
      ...answer,
      text: `${answer.text} ${await withdrawStep(sent)}`,
      structured: { ...answer.structured, order: sent },
    }
  }

  /** What's held for a booking whose request came to nothing, or null for any other request. */
  async function endedMoney({ request }: AskedChange): Promise<HeldMoney | null> {
    const ended = ['declined', 'expired', 'stale', 'failed'].includes(request.status.state)
    return request.kind === 'booking' && ended ? (await services()).heldForRequest(request) : null
  }

  /** Where a request stands, and for a booking that came to nothing, what's held for it. */
  async function decidedSentence(asked: AskedChange, money: HeldMoney | null): Promise<string> {
    if (!money) return requestSentence(asked)
    // A booking turned down is named, so the person hears which one.
    return asked.request.status.state === 'declined'
      ? unapprovedSentence(asked, money, await telling())
      : `${requestSentence(asked)} ${heldSentence(money)}`
  }

  /**
   * The answer about a booking still waiting on the person whose order this agent withdrew or saw
   * end, or null for one it still keeps. Its link would have them approve what nobody funds.
   */
  async function letGoHere({ request }: AskedChange): Promise<ToolAnswer | null> {
    if (request.kind !== 'booking' || request.status.state !== 'waiting') return null
    const asked = await keptAsk(request.id)
    // A drop Avow hasn't confirmed keeps the booking, since a reserve for it may still land.
    if (asked === 'kept' && (await bookingDropped(request.id))) return droppedAnswer(request.id)
    // One this folder never asked about is another agent's to carry on.
    if (asked === 'kept') return null
    if (asked === 'unknown' && !(await askedRequests(store)).includes(request.id)) return null
    const money = await (await services()).heldForRequest(request)
    // An order is let go only once nothing of it could land, so only a reserve or a failed read adds.
    const more = money.at === 'on_lock' || money.at === 'unread' ? ` ${heldSentence(money)}` : ''
    return {
      text: `The order this request asked about is over, so there's nothing left to approve. Don't send its link to your person, and if they were sent it, tell them to leave it.${more} If they still want it, ask for it again.`,
      structured: { id: request.id, kind: request.kind, state: 'order_over' },
      isError: false,
    }
  }

  const commitments = commitmentsTool({
    store,
    connection,
    open,
    unready,
    clock,
    ...(options.zone ? { zone: options.zone } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  })

  const services = (): Promise<SandboxServices> =>
    sandboxServices({ store, ...(options.fetch ? { fetch: options.fetch } : {}) })

  // A booking or an order a person confirms, which `check`, `book`, `order` and `confirm_booking`
  // hand to.
  const tools = bookingTools({
    clock,
    open,
    // A card's order goes through the same send as a plain one. An order already open for the
    // offer and quantity, built at another moment, isn't the card's, so the card doesn't send.
    sendCard: async (o) => {
      const sent = await sendOnce(await services(), o)
      return sent.carried && sent.builtAt !== o.builtAt
        ? { open: sent.orderId }
        : { orderId: sent.orderId }
    },
    carryOn: (orderId) => order({ order: orderId }),
    carryBooking,
    afterReserve,
    screen,
    askLead,
  })

  /** Carries on the order or the thread a request asked about, or null when the folder keeps none. */
  async function carryBooking(
    requestId: string,
    /** How long it may wait on the booking, in milliseconds. */
    wait?: number,
  ): Promise<ToolAnswer | null> {
    const held = await carryHeld(requestId, wait)
    if (held) return held
    const item = await loadAgentItem(store)
    const domain = item && {
      chainId: item.business.chainId,
      verifyingContract: item.business.lock,
    }
    // The folder keeps what each request asked about, so a GPU booking is funded as it always was.
    const kept = domain && (await waitingBooking(store, domain, requestId))
    if (!kept || kept.terms.template === GPU_RESERVATION) return null
    const id = kept.agreement.message.commitmentId.toLowerCase()
    const mine = await services()
    const sent = (await mine.unfinished()).find((r) => r.commitmentId.toLowerCase() === id)
    if (sent) return order({ order: sent.orderId }, undefined, wait)
    const thread = (await mine.threads()).find(
      (r) => r.proposal.move.commitmentId.toLowerCase() === id,
    )
    if (thread) return threadTools.negotiate({ order: thread.orderId }, wait)
    const after = await afterReserve(requestId)
    if (after) return after
    return {
      text: `The order this request asked about is over, so there's nothing to carry on. Call commitments to hear what this agent booked.`,
      structured: { status: 'ended', request: requestId },
      isError: false,
    }
  }

  /**
   * What became of a booking whose approval Avow already took for its reserve, read from the
   * purchase and the lock, or null for a request Avow approved no reserve on. The folder lets the
   * booking go once its order ends, so Avow's own copy of the request names it.
   */
  async function afterReserve(requestId: string): Promise<ToolAnswer | null> {
    const calls = { store, ...(options.fetch ? { fetch: options.fetch } : {}) }
    const { request } = await agentRequest(requestId, calls)
    if (request.kind !== 'booking' || request.status.state !== 'active') return null
    const mine = await services()
    const purchase = await mine.purchaseId(request.terms.commitmentId)
    const at = purchase === null ? null : await mine.purchaseAt(purchase)
    if (at?.standing) throw new AlreadyBought(at.standing, clock(), null)
    return {
      text: `Avow already approved the reserve this request asked for, so nothing new was sent. Call commitments to hear where that booking stands.`,
      structured: { status: 'already_used', request: requestId },
      isError: false,
    }
  }

  const shared = (version: OfferVersion) => ({
    id: offerIdOf(version),
    offer: wireFacts(version),
  })

  async function publishOffer(args: Record<string, unknown>): Promise<ToolAnswer> {
    const draft = readOfferInput(args as OfferInput)
    if ('error' in draft) throw new RangeError(draft.error)
    const { version, id, standing } = await (await services()).publish(draft).catch((error) => {
      const way = bargainWayOut(
        error,
        draft,
        (answer) =>
          `Once your person agrees, call ${GUIDED_TOOL} with ${JSON.stringify({ guided: { may_bargain: answer } })} to ask your administrator for a mandate that replaces it, with every other limit as it stands and those terms open to bargaining.`,
      )
      throw way ? new RangeError(way) : error
    })
    return {
      text: [
        `Published offer ${id}, kept in ${words.keptIn}. The offer wasn't sent to Avow, and list_offer lists it there.`,
        ...(standing ? [standing.notice] : []),
        ...offerSentences(version, bargains()),
        `${
          standing?.state === 'missing'
            ? `Guided setup of the seller's mandate comes next: call ${GUIDED_TOOL} with an empty guided, and it names each answer to ask your person for. Once the mandate is signed, hand the buyer's agent the offer below`
            : "Hand the buyer's agent the offer below"
        }, whole, and it orders from it with its order tool. Call orders to see what comes, and sell to quote and accept.`,
        shownJson(toWire(version)),
      ].join(' '),
      structured: shared(version),
      isError: false,
    }
  }

  async function offers(): Promise<ToolAnswer> {
    const published = await (await services()).published()
    return {
      text:
        published.length === 0
          ? `Your business has published no offers from ${words.keptIn}. Call publish_offer to make one.`
          : published
              .map((v) =>
                [
                  `Offer ${offerIdOf(v)}.`,
                  ...offerSentences(v, bargains()),
                  shownJson(toWire(v)),
                ].join(' '),
              )
              .join('\n'),
      structured: { offers: published.map(shared) },
      isError: false,
    }
  }

  /** The id a tool was given, read as a version's id, or why it isn't one. */
  const versionIdOf = (args: Record<string, unknown>): Hex => {
    const id = args.id
    if (typeof id !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(id)) {
      throw new RangeError("Give the offer's id, as publish_offer or offers answered with it.")
    }
    return id.toLowerCase() as Hex
  }

  async function listOffer(args: Record<string, unknown>): Promise<ToolAnswer> {
    const listed = await (await services()).listWithAvow(versionIdOf(args))
    if (!listed.ok) {
      return refusedAnswer(
        {
          text: listed.notice,
          structured: { listed: false, reason: listed.reason },
          isError: false,
        },
        listed.reason,
      )
    }
    const { listing, standing } = listed
    return {
      text: [
        `Avow lists offer ${listing.id} as its item's current listing, checked against seller's mandate ${listing.sellerMandate}.`,
        ...(listing.replaced
          ? [`It replaces ${listing.replaced}, which Avow no longer lists.`]
          : []),
        standing.notice,
        'A listing grants nothing, and every order is checked again.',
      ].join(' '),
      structured: { listed: true, listing: wireFacts(listing) },
      isError: false,
    }
  }

  async function withdrawListing(args: Record<string, unknown>): Promise<ToolAnswer> {
    const { id, withdrawnAt } = await (await services()).withdrawFromAvow(versionIdOf(args))
    return {
      text: `Avow no longer lists offer ${id}. It stays published in ${words.keptIn}, and a booking already accepted stands.`,
      structured: wireFacts({ id, withdrawnAt }),
      isError: false,
    }
  }

  /** The item's name of each offer a search here showed, by id, which only narrows a look-up. */
  const shownOffers = new Map<string, string>()

  /** The inputs with the offer `offer_id` names read from Avow again, for the tools that take one. */
  const offered = (args: Record<string, unknown>) =>
    withOfferById(
      args,
      async (input) => (await open(null)).searchOffers(input),
      (id) => shownOffers.get(id),
    )

  /**
   * A search of Avow's directory under the agent's mandate. It opens the agent without the
   * runner's screen, since a search commits nothing.
   */
  async function searchOffers(args: Record<string, unknown>): Promise<ToolAnswer> {
    const input = readSearchInput(args)
    if ('error' in input) throw new RangeError(input.error)
    const outcome = await (await open(null)).searchOffers(input)
    const found = outcome.ok
      ? [...outcome.result.eligible.offers, ...outcome.result.needingApproval.offers]
      : []
    for (const m of found) shownOffers.set(m.id, offerItemOf(m.version).name)
    const ids = found.some((m) => !isJobOfferVersion(m.version)) ? howToUseIds(has) : null
    const answer = {
      text: [...searchSentences(outcome, bargains()), ...(ids ? [ids] : [])].join(' '),
      structured: outcome.ok
        ? {
            listed: true,
            amountsIn: AMOUNTS_IN,
            ...(ids ? { howToUse: `${ids} ${STRANGERS_WORDS}` } : {}),
            ...wireFacts(outcome.result),
          }
        : { listed: false, reason: outcome.reason, notice: outcome.notice },
      isError: false,
    }
    return outcome.ok ? answer : refusedAnswer(answer, outcome.reason)
  }

  /** How to buy one of the test sellers' offers, with the tools this server has for it. */
  function howToBuy(): string[] {
    const steps = [
      has('want') && WANT_FIRST,
      has('check') &&
        has('order') &&
        'To order one of these offers by hand, call check with it, whole, and a quantity, then order with the same two once it would pass.',
      has('check') &&
        has('request_change') &&
        "Your mandate has to name the seller's business. When check says it isn't allowed, ask your person with request_change to name it.",
    ].filter((step) => step !== false)
    return steps.length > 0 ? [steps.join(' ')] : []
  }

  /**
   * The test sellers the sandbox lists, each as a test business with its offers whole, for the
   * model to order from. A sandbox that lists none says so.
   */
  async function testSellers(): Promise<ToolAnswer> {
    const found = await sandboxTestSellers(options.fetch ? { fetch: options.fetch } : {})
    if (!found.listed) {
      return {
        text: has('order')
          ? 'The sandbox lists no test sellers, so there is none to order from here. Order from an offer another business gave you instead.'
          : 'The sandbox lists no test sellers right now.',
        structured: { sellers: [] },
        isError: false,
      }
    }
    return {
      text: [
        ...found.sellers.map((s) =>
          [
            `${shownText(s.name)}, the ${TEST_BUSINESS_LABEL} ${s.businessId}. Nothing it sells is delivered or billed.`,
            ...s.offers.map((v) =>
              [
                `Offer ${offerVersionId(v)}.`,
                ...offerSentences(v, bargains()),
                shownJson(toWire(v)),
              ].join(' '),
            ),
          ].join('\n'),
        ),
        ...howToBuy(),
        ...(has('enable_tools' satisfies ToolSetTool) &&
        found.sellers.some((s) => s.offers.some(opensTerms)) &&
        !(await agentSets()).includes('negotiation')
          ? [NEGOTIATE_NEEDS_SET]
          : []),
      ].join('\n\n'),
      structured: {
        sellers: found.sellers.map((s) => ({
          businessId: s.businessId,
          name: s.name,
          label: TEST_BUSINESS_LABEL,
          offers: s.offers.map(shared),
        })),
      },
      isError: false,
    }
  }

  /**
   * The orders this server is seeing through, by id. Buying waits on another agent, so it runs
   * past the tool call that started it, and a later call reads how it ended. An order outlives
   * the server in the folder, where the next call picks it up again.
   */
  const buying = new Map<string, BuyRun>()
  /**
   * Stops every buy this server sees through, at its next wait. A buy checks the signal only
   * between steps, so stopping never cuts a reserve short between signing and recording it.
   */
  const stopping = new AbortController()
  /** The buys running now, which `stop` waits for. */
  const seeing = new Set<Promise<void>>()

  /** An order that went out: its id, whether it was open already, and when its terms were built, if known. */
  interface Sent {
    orderId: string
    carried: boolean
    builtAt: bigint | null
  }
  type Units = { offer: ServiceOfferVersion; quantity: number } & BuyingIntent

  /** The orders being sent now, or put to a person first, by offer version and quantity. */
  const sending = new Map<string, Promise<Sent | { held: HeldAnswer }>>()
  const sendKey = (o: Units) => `${offerVersionId(o.offer)}:${o.quantity}`

  function sendNow<T extends Sent | { held: HeldAnswer }>(
    from: 'order' | 'card',
    key: string,
    send: () => Promise<T>,
  ): Promise<T> {
    options.onSend?.({ from, at: 'sending' })
    const sent = send().finally(() => sending.delete(key))
    sending.set(key, sent)
    return sent
  }

  /** The order already open for the offer and quantity, or null when there's none. */
  async function openOrder(mine: SandboxServices, o: Units): Promise<Sent | null> {
    const left = await unfinishedFor(mine, o.offer, o.quantity)
    return left && { orderId: left.orderId, carried: true, builtAt: left.builtAt }
  }

  /**
   * Sends an order whose terms were built at a moment of their own, as a card's and a want's are,
   * one send per offer version and quantity at a time, so two asks at once never both find nothing
   * open and both send. It waits for a send on its way, since that order isn't this one, then
   * carries on an order already open and sends only when there's none.
   */
  async function sendOnce(
    mine: SandboxServices,
    o: Units & { builtAt: bigint; chosen?: string; claim?: OrderClaim },
  ): Promise<Sent> {
    const key = sendKey(o)
    for (let busy = sending.get(key); busy; busy = sending.get(key)) {
      options.onSend?.({ from: 'card', at: 'waiting' })
      await busy.catch(() => null)
    }
    return sendNow('card', key, async () => {
      const open = await openOrder(mine, o)
      if (open) return open
      const { orderId } = await mine.order(o)
      return { orderId, carried: false, builtAt: o.builtAt }
    })
  }

  /**
   * Sends a plain ask for units of an offer in the same way, but joins a send on its way. One a
   * person decides is put to them first while the seller holds its price, unless it's an order sent
   * again, and then no order goes out yet.
   */
  async function sendPlain(
    mine: SandboxServices,
    o: Units & { againFor?: string },
  ): Promise<(Sent & { joined: boolean }) | { held: HeldAnswer }> {
    const key = sendKey(o)
    const busy = sending.get(key)
    if (busy) {
      options.onSend?.({ from: 'order', at: 'joined' })
      return { ...(await busy), joined: true }
    }
    const sent = await sendNow('order', key, async () => {
      const open = await openOrder(mine, o)
      if (open) return open
      const held = o.againFor === undefined ? await heldTools.order(mine, o) : null
      if (held) return { held }
      const { orderId } = await mine.order(o)
      return { orderId, carried: false, builtAt: null }
    })
    return { ...sent, joined: false }
  }

  /**
   * An answer about a purchase with its id beside the rest, by the order or the commitment the
   * answer names, so the agent can carry it on or buy another. One this folder didn't make gets none.
   */
  async function namingPurchase(name: string, answer: ToolAnswer): Promise<ToolAnswer> {
    if (!BUYING_TOOLS.has(name)) return answer
    const {
      order: sent,
      reference,
      approval,
      id,
      alreadyBought,
    } = answer.structured as {
      alreadyBought?: { purchase?: unknown }
      order?: unknown
      reference?: { commitmentId?: unknown }
      approval?: { request?: unknown }
      id?: unknown
    }
    const made = [sent, reference?.commitmentId].find((id) => typeof id === 'string')
    // One bought before names its purchase beside the rest of what it was.
    const before = alreadyBought?.purchase
    if (typeof before === 'string') {
      return { ...answer, structured: { ...answer.structured, purchase: before } }
    }
    const request = approval?.request ?? (name === 'request_status' ? id : undefined)
    const asked = typeof request === 'string' ? request : null
    if (made === undefined && asked === null) return answer
    const mine = await services()
    const purchase = await (made !== undefined
      ? mine.purchaseId(made)
      : mine.heldPriceBooking(asked ?? '').then((b) => b?.purchaseId ?? null)
    ).catch(() => null)
    return purchase === null
      ? answer
      : { ...answer, structured: { ...answer.structured, purchase } }
  }

  /**
   * The orders this server funded and hasn't seen end, as they stood once the lock took the reserve.
   * Avow can hear of a reserve late or refuse the report of it, and the money is held all the same.
   */
  const landed = new Map<string, ServiceOrder>()

  /** Where an order stands, by Avow's copy unless that one doesn't show a reserve the lock took. */
  async function standing(mine: SandboxServices, orderId: string): Promise<ServiceOrder> {
    const read = await mine.read(orderId).catch((error: unknown) => {
      if (!landed.has(orderId)) throw error
      return null
    })
    const shows = read?.status === 'reserved' || read?.status === 'accepted'
    const own = shows ? undefined : landed.get(orderId)
    if (own) return own
    if (!read) throw new Error(`Order ${orderId} couldn't be read. Call order with it again.`)
    return read
  }

  function seeThrough(mine: SandboxServices, orderId: string) {
    const stop = new AbortController()
    const run: BuyRun = {
      ended: null,
      failed: null,
      asked: null,
      stop,
      done: Promise.resolve(),
    }
    const onStep = (step: ServiceBuyStep) => {
      run.asked = step.step === 'asked' ? step.asked : null
      if (step.step === 'reserved') landed.set(orderId, step.order)
    }
    buying.set(orderId, run)
    const every = options.pollEvery ? { pollEvery: options.pollEvery } : {}
    const signal = AbortSignal.any([stopping.signal, stop.signal])
    run.done = mine.buy({ resume: orderId, ...every, onStep, signal }).then(
      (outcome) => {
        run.ended = outcome
      },
      (error: unknown) => {
        run.failed = { error }
      },
    )
    keepSeeing(run.done)
    return run
  }

  function keepSeeing(seen: Promise<void>) {
    seeing.add(seen)
    void seen.then(() => seeing.delete(seen))
  }

  const heldTools = heldBookings({
    services,
    buying,
    seeing: (run) => keepSeeing(run(stopping.signal)),
    landed: (order) => void landed.set(order.orderId, order),
    askLead,
    telling,
    ...(options.pollEvery ? { pollEvery: options.pollEvery } : {}),
    wait: orderWait,
    sellerWait: connected ? CONNECTED_STEP_MS : SELLER_ANSWERS_MS,
  })

  /** The bookings kept at a held price that their person hasn't dropped. */
  async function stillWanted() {
    const kept = await heldRequests(store)
    const gone = await Promise.all(kept.map((b) => dropped.has(b.commitmentId)))
    return kept.filter((_, n) => !gone[n])
  }

  /** The console this server's links open, and for a connected app the code its pages show. */
  async function consoleLinks(): Promise<ConsoleLinks> {
    if (!connected) return { consoleUrl, code: null }
    // A store that hangs costs an answer its code, and never the answer.
    const agent = await Promise.race([
      loadAgentItem(store).catch(() => null),
      noneAfter(LATE_READ_MS),
    ])
    const key = agent && 'mandate' in agent ? agent.mandate.message.agentKey : null
    return { consoleUrl, code: key && pairingCode(key) }
  }

  /**
   * What a connected app hears when a call takes longer than it may. Links already waiting on the
   * person come first, since they have only minutes to approve.
   */
  async function stillUnderWay(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
    // What the store keeps says this at once, whatever is slow to answer.
    const kept = BUYING_TOOLS.has(name)
      ? await Promise.race([stillWanted().catch(() => []), noneAfter(LATE_READ_MS)])
      : []
    const waiting = kept.filter(
      (b) =>
        !b.ended &&
        b.lapsesAt > clock() &&
        (args.id === undefined ? name !== 'request_status' : b.requestId === args.id),
    )
    const orders = has('withdraw_order')
      ? await Promise.race([
          Promise.all(waiting.map((b) => openOrderFor(store, b.commitmentId))).catch(() => []),
          noneAfter(LATE_READ_MS),
        ])
      : []
    const steps = await Promise.all(orders.map((id) => (id === null ? '' : withdrawStep(id))))
    const links = waiting.map(
      (b, n) =>
        `Send your person this link, unless they decided already: ${approvalRequestLink(b.requestId)}. They approve one booking there with their passkey, ${b.quantity} × ${quotedText(b.offer.item.name)}. Then call confirm_booking with request ${b.requestId} to hear where it got to.${steps[n] ? ` ${steps[n]}` : ''}`,
    )
    return {
      text: [
        ...links,
        "This call is still under way, and this answer doesn't say how it ended. Make the same call again to hear where it got to, which never buys the same thing twice.",
      ].join('\n\n'),
      structured: {
        status: 'still_under_way',
        waiting: waiting.map((b) => b.requestId),
        orders: waiting.flatMap((b, n) =>
          orders[n] ? [{ request: b.requestId, order: orders[n] }] : [],
        ),
      },
      isError: false,
    }
  }

  /** Where the booking a request asked about at a held price stands, or null when it's no such one. */
  async function carryHeld(requestId: string, wait?: number): Promise<ToolAnswer | null> {
    const until = Date.now() + (wait ?? 0)
    const at = await heldTools.carryOn(requestId, wait === undefined ? {} : { wait })
    if (!at || 'answer' in at) return at && at.answer
    const left = wait === undefined ? undefined : Math.max(0, until - Date.now())
    return order({ order: at.orderId }, undefined, left)
  }

  const orderFacts = (order: ServiceOrder) => {
    const quote = serviceOfferQuote(order.offer, order.quantity)
    const dollars = (micros: bigint) => Number(micros) / 1_000_000
    return {
      order: order.orderId,
      status: order.status,
      supplier: order.offer.supplier,
      buyer: order.buyer.businessId,
      item: order.offer.item.name,
      quantity: order.quantity,
      price: dollars(quote.total),
      reserve: dollars(quote.reserve),
      offer: offerVersionId(order.offer),
      commitmentId: order.commitmentId,
      expiry: Number(order.expiry),
    }
  }

  /** Answers the `order` tool. `onRead` hears the order the answer was written from. */
  async function order(
    args: Record<string, unknown>,
    onRead?: (order: ServiceOrder) => void,
    /** How long it may wait on an order it carries on, in milliseconds. */
    most = orderWait,
  ): Promise<ToolAnswer> {
    if (args.order === undefined && orderNamesConstraints(args)) {
      // A card is confirmed with confirm_booking, so without it a limit here could hold nothing.
      if (has('confirm_booking')) return tools.quoteOrder(args)
      throw new RangeError(
        'order takes no price or delivery limit here. Call want with what your person said, which holds the booking to it.',
      )
    }
    const mine = await services()
    let orderId = typeof args.order === 'string' ? args.order.trim() : ''
    // A bargain is an order too, so its id carries it on here.
    if (orderId !== '' && (await mine.threads()).some((r) => r.orderId === orderId)) {
      return threadTools.negotiate({ order: orderId }, most)
    }
    const said: string[] = []
    if (orderId === '') {
      const offer = readSharedOffer(args.offer)
      if (!offer) {
        throw new RangeError(
          "Give the offer_id search_offers gave you, the offer, whole, as the supplier's agent gave it, or the id of an order you sent.",
        )
      }
      const quantity = args.quantity === undefined ? 1 : args.quantity
      if (typeof quantity !== 'number') throw new RangeError('The quantity is a number of units')
      said.push(bookingSentence(offer, quantity))
      const againFor = args.again_for
      if (againFor !== undefined && (typeof againFor !== 'string' || !isOrderId(againFor))) {
        throw new RangeError('again_for is the purchase an earlier answer named, 32 hex characters')
      }
      // An order for the same offer and quantity that's still open is carried on, so asking twice
      // while it's open sends one order. Once it has ended, asking again is a new order, of the
      // same purchase while its hour lasts.
      const intent = readIntentArgs(args)
      const got = await sendPlain(mine, {
        offer,
        quantity,
        ...intent,
        ...(againFor === undefined ? {} : { againFor }),
      })
      if ('held' in got) {
        const { held } = got
        return 'orderId' in held
          ? order({ order: held.orderId })
          : { ...held.answer, text: [held.answer.text, ...said].join('\n\n') }
      }
      orderId = got.orderId
      if (got.carried || got.joined) {
        said.push('You had sent this order already, so it carries on from where it stood.')
      }
    }
    // Funding what a person approved takes their approval, which only the kept want leads to.
    if ((await loadPendingWant(store))?.order?.id === orderId) {
      return {
        text: `Order ${orderId} is the booking your person approved with the setup, so want carries it on with their approval. Call want with no arguments.`,
        structured: { order: orderId, status: 'approved_booking' },
        isError: false,
      }
    }
    const known = (await mine.unfinished()).find((r) => r.orderId === orderId)
    // Read while the order is waited on, so naming the seller adds nothing to the wait.
    const naming = known && telling().then((told) => registeredName(known.offer.supplier, told))
    naming?.catch(() => {})
    const run = buying.get(orderId) ?? (known ? seeThrough(mine, orderId) : null)
    if (run) {
      const started = Date.now()
      const wait = most
      // The person has to hear of a new ask at once, and a later call waits on their answer.
      const told = run.asked?.request.id
      const news = () => run.asked !== null && run.asked.request.id !== told
      while (!run.ended && !run.failed && !news() && Date.now() - started < wait) {
        await new Promise((done) => setTimeout(done, Math.min(500, wait)).unref())
      }
    }
    const failed = run?.failed ?? null
    if (failed) {
      // An order the folder still keeps is picked up by the next call.
      buying.delete(orderId)
      if (!landed.has(orderId)) throw failed.error
    }
    const outcome = run?.ended ?? null
    if (outcome) {
      buying.delete(orderId)
      landed.delete(orderId)
    }
    // An order this folder no longer keeps was seen through earlier, and the mailbox still has it.
    const now = outcome ? outcome.order : await standing(mine, orderId)
    onRead?.(now)
    const link = orderLink(now)
    const open = now.status !== 'accepted' && now.status !== 'expired'
    const asked = outcome ? null : (run?.asked ?? null)
    const led = asked && (await askLead(asked))
    const again = outcome && canOrderAgain(outcome) ? outcome : null
    // A lapsed order from a card isn't sent again, since its deadlines are the person's.
    const fromCard =
      outcome && !again && now.status === 'expired' && (await mine.purchaseOf(orderId))?.fixed
    const told = await telling()
    const unapproved = outcome && !outcome.ok && 'asked' in outcome && outcome.asked
    const seesOn = !open
      ? ''
      : failed
        ? unheardWords('order', orderId, failed.error)
        : run
          ? `This server keeps seeing it through while it runs. Call order again with order ${orderId} to read where it got to.`
          : "This agent isn't seeing that order through, so this is only where it stands."
    const checkAt = link ? `Anyone can check the commitment at ${link}` : ''
    const terms = wantReceipt(now)
    const receipt = orderReceipt(now)
    const agent = await loadAgentItem(store)
    // The report is the buyer's, from the agent that sent the order. A seller reads its sale here
    // too, and so does another agent of the business, whose own key the stop link would name.
    const sentHere = run !== null || (await mine.purchaseOf(orderId)) !== null
    const bought = sentHere && now.buyer.businessId === mine.businessId
    // Once the reserve is on the lock the person reads the report every booking gives.
    if (terms && receipt && agent && bought) {
      const { supplier } = now.offer
      const registered = await (naming ?? registeredName(supplier, told))
      const { text, facts } = orderChat({
        order: now,
        terms,
        receipt,
        supplier,
        registered,
        agentKey: agent.mandate.message.agentKey,
        listed: serviceOfferQuote(now.offer, now.quantity).total,
        told,
        rest: [
          ...said,
          outcome ? (outcome.ok ? '' : outcomeSentence(outcome, told)) : seesOn,
          checkAt,
        ].filter(Boolean),
      })
      const funded: ToolAnswer = {
        text,
        structured: {
          ...orderFacts(now),
          ...facts,
          ended: outcome ? (outcome.ok ? 'accepted' : outcome.reason) : null,
          againFor: null,
          orderAgainBefore: null,
          seeingThrough: run !== null && outcome === null && !failed,
          link,
        },
        isError: false,
      }
      return outcome ? refusedAnswer(funded, outcomeRefusal(outcome)) : funded
    }
    const answer: ToolAnswer = {
      text: [
        ...(led ? [`${led.lead}\n\n`] : []),
        ...said,
        ...(asked ? [awaitingPersonSentence(asked, told)] : []),
        // What was turned down is named in the outcome, with no order to act on. While the person
        // decides, the sentence above says where it stands, in words that carry no order id.
        ...(unapproved || asked ? [] : [orderSentence(now)]),
        again
          ? `${endedWords("The supplier hasn't answered yet", again.money)} To send the same order again, call order with the same offer and quantity and again_for ${again.againFor} before ${nearWords(again.orderAgainBefore, told)}.`
          : outcome
            ? `${run?.held && soldOut(outcome) ? soldOutWhileDeciding(outcome.money) : outcomeSentence(outcome, told)}${fromCard ? ' It came from a card your person confirmed, so it is never sent again. Make a new card to order again.' : ''}`
            : seesOn,
        checkAt,
        // A name another business wrote stands in what was turned down.
        ...(unapproved ? told.words() : []),
      ]
        .filter(Boolean)
        .join(' '),
      structured: {
        ...orderFacts(now),
        ended: outcome ? (outcome.ok ? 'accepted' : outcome.reason) : null,
        againFor: again ? again.againFor : null,
        orderAgainBefore: again ? Number(again.orderAgainBefore) : null,
        seeingThrough: run !== null && outcome === null,
        ...(asked ? { approval: { ...personFacts(asked), opened: led?.opened ?? false } } : {}),
        link,
      },
      isError: false,
    }
    return outcome ? refusedAnswer(answer, outcomeRefusal(outcome)) : answer
  }

  async function orders(): Promise<ToolAnswer> {
    const mine = await services()
    // An agent connected only to buy has no inbox. One connected to sell hears why a read failed.
    const selling = mine.sells ? await mine.inbox() : null
    // A service order is quoted only from a service this business published.
    const offered = selling
      ? (await mine.published()).filter((v): v is ServiceOfferVersion => !isJobOfferVersion(v))
      : []
    // One order that can't be read doesn't hide the rest.
    const kept = await mine.unfinished()
    const read = await Promise.allSettled(kept.map((r) => mine.read(r.orderId)))
    const sent = read.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    const unread = kept.filter((_, i) => read[i]?.status === 'rejected').map((r) => r.orderId)
    // The thread orders this agent opened and hasn't seen end, which negotiate carries on.
    const threads = (await mine.threads()).map((r) => r.orderId)
    // The thread orders waiting on this business as seller, which sell answers.
    const toSell = await sellerThreadLines(mine)
    const next = (o: ServiceOrder) =>
      o.status === 'requested'
        ? publishedOffer(o, offered)
          ? 'Call sell to quote it.'
          : "It names an offer you haven't published, so sell won't quote it."
        : o.status === 'reserved'
          ? 'Call sell to accept it.'
          : ''
    const lines = [
      ...(selling ?? []).map((o) => `To your business. ${orderSentence(o)} ${next(o)}`.trim()),
      ...toSell.lines,
      ...sent.map((o) =>
        buying.has(o.orderId)
          ? `From you. ${orderSentence(o)}`
          : `From you. ${orderSentence(o)} Call order with order ${o.orderId} to carry it on.`,
      ),
      ...unread.map(
        (id) => `From you. Order ${id} couldn't be read. Call order with order ${id} to hear why.`,
      ),
      ...threads.map(
        (id) => `From you. Thread order ${id}. Call negotiate with order ${id} to carry it on.`,
      ),
    ]
    return {
      text:
        lines.length === 0
          ? selling === null
            ? "You've sent no orders that are still open. This agent wasn't connected to sell, so it has no inbox."
            : 'No orders are waiting on your business, and you have none of your own still open.'
          : lines.join('\n'),
      structured: {
        selling: selling === null ? null : selling.map(orderFacts),
        buying: sent.map(orderFacts),
        threads,
        sellingThreads: toSell.ids,
        unread,
      },
      isError: false,
    }
  }

  async function sell(args: Record<string, unknown>): Promise<ToolAnswer> {
    const orderId = typeof args.order === 'string' ? args.order.trim() : ''
    if (orderId === '') throw new RangeError('Give the id of the order, from orders')
    const mine = await services()
    const waiting = (await mine.inbox()).find((o) => o.orderId === orderId)
    if (!waiting) {
      // An id no service order holds may be a thread order waiting on the business.
      const thread = await sellThreadTool(mine, orderId)
      if (thread) return thread
      return {
        text: `No order ${orderId} is waiting on your business. It may have lapsed, or its next step is the buyer's.`,
        structured: { order: orderId, step: null },
        isError: true,
      }
    }
    if (waiting.status !== 'requested' && waiting.status !== 'reserved') {
      // Nothing was done, so nothing is said to have been.
      return {
        text: `${orderSentence(waiting)} There's no step for your business to take on it now.`,
        structured: { ...orderFacts(waiting), step: null, acceptedIn: null },
        isError: false,
      }
    }
    let acceptedIn: string | null = null
    let notice = ''
    let declined: OrderDeclineRequest | null = null
    // The seller's own reason for a decline, which its buyer never hears.
    let ownRefusal: string | null = null
    // The request a person decides the sale on, when the mandate hands it to one.
    let awaiting: { asked: AskedChange | null; link: string | null } | null = null
    // The step is taken once more when the mandate was signed while the first try ran.
    for (let again = false; ; again = true) {
      try {
        await mine.sell(waiting, (step) => {
          notice = step.standing?.notice ?? ''
          if (step.step === 'accepted') acceptedIn = step.acceptedIn
          if (step.step === 'declined') {
            declined = step.decline
            ownRefusal = step.refusal
          }
          if (step.step === 'awaiting_approval') awaiting = { asked: step.asked, link: step.link }
        })
        break
      } catch (error) {
        if (!(error instanceof SellerMandateRefusal)) throw error
        // A new order that meets no mandate leads into guided setup, and waits for the signature.
        if (error.of === 'missing' && waiting.status === 'requested') {
          // The step read the standing before this reads the kept ask. A signature between the
          // two leaves the standing as missing and the request as signed. Avow records the
          // mandate and marks the request active in one step, so the standing read after the
          // request says whether the order can be quoted now, and then it is.
          const kept = await mine.keptSellAsk()
          const signed =
            kept?.asked &&
            isUsable(kept.asked.request) &&
            (await mine.sellerStanding()).state === 'in_force'
          if (signed && !again) continue
          return sellWithoutMandate(orderId, orderFacts(waiting), kept)
        }
        return refusedAnswer(
          {
            text:
              waiting.status === 'requested'
                ? `${error.message} No quote was sent, so the order is left to lapse.`
                : `${error.message} The order isn't accepted, so the buyer's reserve goes back once the acceptance deadline passes.`,
            structured: {
              ...orderFacts(waiting),
              step: null,
              acceptedIn: null,
              refused: error.reason,
            },
            isError: true,
          },
          error.reason,
        )
      }
    }
    if (awaiting) {
      const { asked, link } = awaiting as { asked: AskedChange | null; link: string | null }
      const elsewhere = link
        ? `${SALE_ASK_ELSEWHERE} Send your person this link to decide it with their passkey: ${link}`
        : SALE_ASK_ELSEWHERE
      return {
        text: `${saleWaitSentence(orderId, asked)} ${asked ? requestSentence(asked) : elsewhere}`,
        structured: {
          ...orderFacts(waiting),
          step: 'awaiting_approval',
          acceptedIn: null,
          ...(asked ? { request: requestFacts(asked) } : { request: null }),
          link,
        },
        isError: false,
      }
    }
    if (declined) {
      const sent: OrderDeclineRequest = declined
      return {
        text: `Declined order ${orderId}, so the buyer's agent hears why. ${declineSentence(sent)}${ownRefusal ? ` Your seller's mandate refused it as ${ownRefusal}.` : ''} ${notice}`.trim(),
        structured: { ...orderFacts(waiting), step: 'declined', reason: sent.reason },
        isError: false,
      }
    }
    const quoted = waiting.status === 'requested'
    return {
      text: `${
        quoted
          ? `Quoted, which signed your business's agreement to these terms. ${bookingSentence(waiting.offer, waiting.quantity)} The buyer's agent funds it next. Call orders to see once it has, then sell again to accept.`
          : `Accepted order ${orderId} on the buyer's lock, so the commitment stands. Deliver by the terms' deadline.`
      } ${notice}`.trim(),
      structured: { ...orderFacts(waiting), step: quoted ? 'quoted' : 'accepted', acceptedIn },
      isError: false,
    }
  }

  async function declineTool(args: Record<string, unknown>): Promise<ToolAnswer> {
    const orderId = typeof args.order === 'string' ? args.order.trim() : ''
    if (orderId === '') throw new RangeError('Give the id of the order, from orders')
    const reason = args.reason
    if (
      typeof reason !== 'string' ||
      !(SELLER_DECLINE_REASONS as readonly string[]).includes(reason)
    ) {
      throw new RangeError(`Give one of these reasons: ${SELLER_DECLINE_REASONS.join(', ')}`)
    }
    const whole = (v: unknown, most: number) =>
      v === undefined
        ? null
        : Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= most
          ? (v as number)
          : NaN
    // A week at most, and `declineWaiting` holds it to a week from when Avow took the order.
    const minutes = whole(args.retry_minutes, Number(DECLINE_RETRY_MAX / 60n))
    const available = whole(args.available, SERVICE_QUANTITY_MAX)
    if (Number.isNaN(minutes))
      throw new RangeError('retry_minutes is a whole number of minutes, at most a week')
    if (Number.isNaN(available)) throw new RangeError('available is a whole number of units')
    const declined = await declineWaiting(await services(), {
      order: orderId,
      reason: reason as DeclineReason,
      retryMinutes: minutes,
      available,
    })
    if (!declined.ok) {
      return { text: declined.why, structured: { order: orderId, step: null }, isError: true }
    }
    return {
      text: `Declined order ${orderId}, so the buyer's agent hears why. ${declineSentence(declined.sent)}`,
      structured: { ...orderFacts(declined.order), step: 'declined', reason },
      isError: false,
    }
  }

  async function withdrawTool(args: Record<string, unknown>): Promise<ToolAnswer> {
    const orderId = typeof args.order === 'string' ? args.order.trim() : ''
    if (orderId === '') throw new RangeError('Give the id of an order your business sent')
    const mine = await services()
    // This server stops seeing the thread through first, so it never funds what it withdraws,
    // whether it was seeing it through as a thread or as the order under an award.
    const watched = threadTools.seeing(orderId)
    await threadTools.stop(orderId)
    await auctions.stop(orderId)
    // This agent funds nothing new for it by now, whatever Avow answered.
    const unconfirmed = async (error: unknown): Promise<ToolAnswer> => {
      if (!(error instanceof WithdrawalUnconfirmed)) throw error
      const at = withdrawableAt(error)
      const answer = {
        text: `${unconfirmedSentence(error, await telling())}${connected ? ' If your person was sent a link to approve it, tell them to leave it.' : ''}`,
        structured: {
          order: orderId,
          status: at === null ? 'not_confirmed' : 'still_landing',
          held: error.money.at,
          retryAt: at === null ? null : Number(at),
        },
        isError: true,
      }
      return at === null ? refusedAnswer(answer, error.reason) : answer
    }
    const thread = await mine.withdrawThread(orderId).catch(async (error: unknown) => {
      // Kept only where a reserve may be held, so its end is still seen through.
      if (watched && (await mine.threads()).some((r) => r.orderId === orderId)) {
        await threadTools.keepSeeing(orderId)
      }
      return unconfirmed(error)
    })
    if (thread && 'text' in thread) return thread
    if (thread) {
      return {
        text: `Withdrew thread order ${orderId}, so the seller can no longer agree to it. ${heldSentence(thread.money)}`,
        structured: { order: orderId, status: thread.status, step: 'withdrawn' },
        isError: false,
      }
    }
    const run = buying.get(orderId)
    run?.stop.abort(new Error('Stopped seeing the order through'))
    await run?.done
    buying.delete(orderId)
    const withdrawn = await mine.withdrawOrder(orderId).catch(async (error: unknown) => {
      // Kept only where a reserve may be held, so its end is still seen through.
      if (run && (await mine.unfinished()).some((r) => r.orderId === orderId)) {
        seeThrough(mine, orderId)
      }
      return unconfirmed(error)
    })
    if ('text' in withdrawn) return withdrawn
    return {
      text: `Withdrew order ${orderId}. ${heldSentence(withdrawn.money)}${isOver(withdrawn.money) ? " Any link your person was sent to approve it is over, so don't send it again." : ` The order is kept, and order with order ${orderId} says where it got to.`}`,
      structured: orderFacts(withdrawn),
      isError: false,
    }
  }

  const threadTools = threadMoveTools(services, {
    stopping: stopping.signal,
    readOffer: readSharedOffer,
    askLead,
    telling,
    bookedChat: async (order, rest) => {
      const told = await telling()
      const terms = bargainReceipt(order, told.now)
      const receipt = threadReceipt(order)
      const agent = await loadAgentItem(store)
      if (!terms || !receipt || !agent) return null
      const { base } = order.thread
      const { supplier } = base
      const { agentKey } = agent.mandate.message
      const listed = serviceOfferQuote(base, terms.quantity).total
      const registered = await registeredName(supplier, told)
      const said = { order, terms, receipt, supplier, registered, agentKey, listed, told, rest }
      return orderChat(said).text
    },
    wait: orderWait,
    ...(options.pollEvery ? { pollEvery: options.pollEvery } : {}),
  })

  async function threadTool(args: Record<string, unknown>): Promise<ToolAnswer> {
    const orderId = typeof args.order === 'string' ? args.order.trim() : ''
    if (orderId === '') throw new RangeError('Give the id of the thread order')
    const mine = await services()
    const { order, problem } = await mine.readThread(orderId)
    const moves = order.thread.moves.map((m) =>
      m.move.kind === 'decline'
        ? `${m.move.side} declined with ${m.move.reason}`
        : `${m.move.side} ${m.move.kind === 'propose' ? 'proposed' : `${m.move.kind}ed`} ${m.move.quantity} at ${formatUsd(m.move.unitPrice)} a unit`,
    )
    if (problem) {
      return {
        text: `Thread ${orderId} doesn't replay (${problem}), so don't act on it. Its moves: ${moves.join('; ')}.`,
        structured: { order: orderId, status: order.status, problem },
        isError: true,
      }
    }
    const state =
      order.status === 'reserved' || order.status === 'accepted'
        ? order.status
        : threadStanding(order)
    return {
      text: `Thread ${orderId} on ${quotedText(order.thread.base.item.name)} from ${order.thread.base.supplier} stands ${threadStanding(order)}. Its moves: ${moves.join('; ')}. An agreed thread is no commitment until the supplier's acceptance is on the lock.`,
      structured: {
        order: orderId,
        status: state,
        moves: order.thread.moves.length,
        problem: null,
        thread: threadFacts(order, mine.businessId),
        history: threadMoves(order),
      },
      isError: false,
    }
  }

  /**
   * The answer to a status call that waited, once it says the agent is connected, with what it can
   * commit now added, so the model carries on with its task without another call. It reads the
   * mandate the person signed and changes nothing. When the read fails, the answer stands as it
   * was, and it still names authority.
   */
  async function withAuthority(told: ToolAnswer): Promise<ToolAnswer> {
    if (told.isError || told.structured.at !== 'connected') return told
    // The answer already says an agent that only sells can't buy, and it has no limits to add.
    if (told.structured.onlySells === true) return told
    try {
      const now = await authorityAnswer(await open(null))
      return {
        text: `${told.text} ${now.text}`,
        structured: { ...told.structured, authority: now.structured },
        isError: false,
      }
    } catch {
      return told
    }
  }

  /**
   * A connected answer with what to do about a want the folder kept from before its setup, which
   * books only when want is called, never from a status read.
   */
  async function withPendingWant(told: ToolAnswer): Promise<ToolAnswer> {
    if (told.isError || told.structured.at !== 'connected') return told
    const next = await wantSetup.nextWords()
    if (next === null) return told
    return {
      ...told,
      text: `${told.text} ${next}`,
      structured: { ...told.structured, pendingWant: true },
    }
  }

  const isEventTool = (name: string): name is EventTool =>
    (EVENT_TOOLS as readonly string[]).includes(name)
  const isFundsTool = (name: string): name is FundsTool =>
    (FUNDS_TOOLS as readonly string[]).includes(name)
  const isRequestTool = (name: string): name is RequestTool =>
    (REQUEST_TOOLS as readonly string[]).includes(name)
  const isServiceTool = (name: string): name is ServiceTool =>
    (SERVICE_TOOLS as readonly string[]).includes(name)
  const isAuctionTool = (name: string): name is AuctionTool =>
    (AUCTION_TOOLS as readonly string[]).includes(name)
  const auctions = auctionTools({
    auctions: () => sandboxAuctions({ store, ...(options.fetch ? { fetch: options.fetch } : {}) }),
    testBusinesses: () => sandboxTestBusinesses(options.fetch ? { fetch: options.fetch } : {}),
    now: clock,
    askLead,
    telling,
  })
  // A want's tender orders under its award through `order_award`, so one run sees each order through.
  const wantTender = wantTenderTool({
    store,
    clock,
    ...(options.zone ? { zone: options.zone } : {}),
    services,
    outcome: async (notice) =>
      (
        await sandboxAuctions({ store, ...(options.fetch ? { fetch: options.fetch } : {}) })
      ).outcome(notice),
    orderAward: (notice) => auctions.call('order_award', { notice }),
    pendingSetup: () => wantSetup.booksNext(),
    book: bookWant,
    testBusinesses: () => sandboxTestBusinesses(options.fetch ? { fetch: options.fetch } : {}),
  })

  return {
    /**
     * Serves the agent's signer to the workers already in its folder, once it's connected, so
     * their bookings go on while the server runs. Nothing starts for an agent with no workers.
     */
    async startWorkers(): Promise<void> {
      if (workers && (await connection.state()).at === 'connected') await workers.start()
    },
    /**
     * Lets the server go: each buy it sees through stops at its next wait, and the workers' signer
     * answers what it's signing and closes. What `.avow` keeps, the next server picks up.
     */
    async stop(): Promise<void> {
      stopping.abort()
      await Promise.allSettled([...seeing, ...threadTools.runs()])
      await workers?.stop()
    },
    /**
     * Sees through everything the store keeps unfinished: orders, bargains and bookings a person
     * decides while a seller holds the price. Work this server already follows is left to its run,
     * and a run that stopped on an error is started again, so a caller can ask as often as it likes.
     * Nothing new is bought, and a bargain's own next move is never made here.
     */
    async carryOn(): Promise<void> {
      const { orders, threads, asks } = await openWork(store)
      if (orders.length + threads.length + asks.length === 0) return
      const mine = await services()
      for (const id of orders) {
        const run = buying.get(id)
        if (!run || run.failed) seeThrough(mine, id)
      }
      for (const id of asks) await heldTools.follow(id)
      for (const id of threads) await threadTools.keepSeeing(id)
    },
    /**
     * How many orders, bargains and asks are unfinished: the ones the store keeps, and the bookings a
     * call left under way that it holds nothing of yet. Those are read first, so one written meanwhile
     * may count twice for a moment and never drops out between the two.
     */
    async open(): Promise<number> {
      const unkept = heldTools.unkept()
      const { orders, threads, asks } = await openWork(store)
      return unkept + orders.length + threads.length + asks.length
    },
    /**
     * The tool sets listed now: `buying`, the ones the server started with, the ones the folder
     * keeps turned on and the ones its records show it already uses.
     */
    toolSets: agentSets,
    /**
     * The tools the server lists now, from the sets that are on. Every tool answers a call whether
     * it's listed or not, so this decides what a client shows and nothing an agent may do.
     */
    async listed() {
      // Listed in the order the sets give, so want leads what a new folder shows.
      const byName = new Map<string, (typeof MCP_TOOLS)[number]>(
        MCP_TOOLS.filter((t) => has(t.name)).map((t) => [
          t.name,
          t.name === 'test_sellers' ? testSellersTool(has) : t,
        ]),
      )
      // A server that names its tools lists every one of them, whichever set each is in.
      return toolsIn(options.tools ? TOOL_SETS : await agentSets())
        .flatMap((name) => {
          const t = byName.get(name)
          return t ? [t] : []
        })
        .map((t) => words.tool(listedTool(isConnectedApp(has) ? connectedTool(t) : t)))
    },
    /** The cards the tools this server has are shown on, and no others. */
    cards: (): readonly ServedCard[] =>
      CARDS.filter(({ card }) =>
        MCP_TOOLS.some((t) => has(t.name) && '_meta' in t && t._meta.ui.resourceUri === card.uri),
      ),
    /**
     * Answers one tool call, with every command line in the answer starting in the agent's folder,
     * since the client may run the model's shell anywhere. Every answer the server sends comes from
     * here, so none leaves with facts JSON can't carry.
     */
    async call(
      name: string,
      args: Record<string, unknown>,
      /** Given a promise that ends when the call's own work does, answered or not, and never fails. */
      working?: (ended: Promise<void>) => void,
    ): Promise<ToolAnswer> {
      const whole = this.wholeAnswer(name, args)
      working?.(
        whole.then(
          () => {},
          () => {},
        ),
      )
      if (!connected) return whole
      // The work goes on past the limit, and the same call made again finds it.
      whole.catch(() => {})
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<ToolAnswer>((answer) => {
        timer = setTimeout(
          () =>
            // Both are read from the store at once, so a slow one costs the answer half a second in all.
            void Promise.all([stillUnderWay(name, args), consoleLinks()]).then(([said, links]) =>
              answer(sendable(name, withConsole(inHostCalls(said, has), links))),
            ),
          options.callLimit ?? CONNECTED_LIMIT_MS,
        )
      })
      return Promise.race([whole, late]).finally(() => clearTimeout(timer))
    },
    /** One tool call's whole answer, however long it takes. */
    async wholeAnswer(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
      const said = await namingPurchase(name, await this.answerHere(name, args))
        .then(withoutDropped)
        .then(withWithdrawal)
        .catch((error: unknown) => {
          // With a record it can't read, no link goes out that may be for a dropped booking.
          if (!(error instanceof DroppedUnread)) throw error
          return { text: error.message, structured: {}, isError: true }
        })
      const worded = connected ? connectedAnswer(said) : said
      const answer = withConsole(inHostCalls(worded, has), await consoleLinks())
      const next = answer.structured.nextStep
      return sendable(name, {
        ...answer,
        text: words.answer(answer.text),
        structured:
          next === undefined
            ? answer.structured
            : { ...answer.structured, nextStep: words.strings(next) },
      })
    },
    /** Answers one tool call, with command lines as the tools word them. */
    async answerHere(name: string, args: Record<string, unknown>): Promise<ToolAnswer> {
      try {
        if (!has(name)) return unknownTool(name)
        if (BUYING_ONLY.has(name)) {
          const item = await loadAgentItem(store)
          if (item && onlySells(item)) throw new AgentOnlySells()
        }
        if (name === 'connect') return await connect(args)
        if (name === ('enable_tools' satisfies ToolSetTool)) return await enableTools(args)
        if (isSetupTool(name)) {
          const c = await connection.state()
          if (name === 'set_up_avow' && (c.at === 'waiting' || c.at === 'enrolling')) {
            throw new Error(
              `This agent is connecting to a business already. Call status, and set up from another agent, ${words.anotherAgent}.`,
            )
          }
          noteStanding(c.at)
          const told = await setup.call(name, args)
          if (name !== 'setup_status') return told
          return await announced(
            await withPendingWant(readWait(args) > 0 ? await withAuthority(told) : told),
          )
        }
        if (name === 'status') {
          const wait = readWait(args)
          const before = (await connection.state()).at
          noteStanding(before)
          // An agent with no business that started a setup for a want hears where that stands.
          if (before === 'none') {
            const forWant = await wantSetup.status(wait)
            if (forWant) return await announced(forWant)
          }
          const now = await connection.status(wait)
          const told = connectionAnswer(
            words,
            now,
            undefined,
            false,
            await folderNamesDemoGpu(store),
          )
          const answered = wait > 0 ? await withAuthority(told) : told
          return await announced(await withPendingWant(answered))
        }
        // An agent with no business proposes a setup from its want, and once the setup is active
        // the want books through the same path as any other.
        // An agent that is still connecting hears where that stands, and books nothing.
        if (name === 'want') {
          // A folder whose key was revoked hears so before the want reads any seller.
          const c = await connection.checked()
          noteStanding(c.at)
          if (c.at === 'revoked') return connectionAnswer(words, c)
          if (c.at !== 'none' && c.at !== 'connected') {
            const waiting = await unready()
            if (waiting) return waiting
          }
          const tendered = await wantTender.call(args, c.at === 'connected')
          if (tendered && !('deferred' in tendered)) {
            return await announced(withTenderPick(tendered, args))
          }
          const told = await wantSetup.call(args)
          return await announced(tendered ? withTenderDeferred(told) : told)
        }
        if (name === 'verify') return await verify(args)
        if (name === 'test_sellers') return await testSellers()
        if (
          !SANDBOX_TOOLS.includes(name as SandboxTool) &&
          name !== ('confirm_booking' satisfies ConfirmTool) &&
          !isServiceTool(name) &&
          !isFundsTool(name) &&
          !isRequestTool(name) &&
          !isEventTool(name) &&
          !isSliceTool(name) &&
          !isAuctionTool(name)
        ) {
          return unknownTool(name)
        }
        if (name === 'commitments') return await commitments(args)
        const waiting = await unready()
        if (waiting) return waiting
        if (isSliceTool(name)) return workers ? await workers.call(name, args) : unknownTool(name)
        if (isAuctionTool(name)) return await auctions.call(name, args)
        if (name === 'top_up') return await topUp()
        if (name === 'commitment_events') return await commitmentEvents(args)
        if (name === 'request_change') return await requestChange(args)
        if (name === 'request_seller_mandate') return await requestSellerMandate(args)
        if (name === 'request_sale_approval') return await requestSaleApproval(args)
        if (name === 'request_status') return await requestStatus(args)
        if (name === 'publish_offer') return await publishOffer(args)
        if (name === 'offers') return await offers()
        if (name === 'list_offer') return await listOffer(args)
        if (name === 'withdraw_listing') return await withdrawListing(args)
        if (name === 'search_offers') return await searchOffers(args)
        if (name === 'order') return await order(await offered(args))
        if (name === 'orders') return await orders()
        if (name === 'sell') return await sell(args)
        if (name === 'decline') return await declineTool(args)
        if (name === 'withdraw_order') return await withdrawTool(args)
        if (name === 'thread') return await threadTool(args)
        if (name === 'negotiate') return await threadTools.negotiate(await offered(args))
        if (name === 'counter_offer') return await threadTools.counter(args)
        if (name === 'accept_proposal') return await threadTools.accept(args)
        if (name === 'authority') return await authority()
        if (name === 'check') return await check(await offered(args))
        if (name === 'book') return await book(args)
        if (name === 'confirm_booking') return await tools.confirm(args)
        return unknownTool(name)
      } catch (error) {
        if (error instanceof AlreadyBought) {
          const { name } = await namerFrom(() =>
            sandboxTestBusinesses(options.fetch ? { fetch: options.fetch } : {}),
          )
          const refusedToo = await turnedDownBefore(error.earlier.ask)
          return await alreadyBoughtAnswer(error, clock(), name, refusedToo, async (at) => {
            if (at.kind === 'thread') return threadTools.negotiate({ order: at.orderId })
            if (at.kind === 'service') return order({ order: at.orderId })
            const held = await carryHeld(at.orderId)
            if (!held) throw new Error('This booking ended just now. Make the same call again.')
            return held
          })
        }
        // A refusal thrown with its reason code ends with what to do next about that code.
        return refusedAnswer(
          {
            text: error instanceof Error ? error.message : String(error),
            structured: {},
            isError: true,
          },
          refusalCodeOf(error),
        )
      }
    },
  }
}

/** How long a late answer waits on the store for the links it opens with, in milliseconds. */
const LATE_READ_MS = 500

const noneAfter = (ms: number) =>
  new Promise<never[]>((done) => void setTimeout(done, ms, []).unref())

/** The tools whose answer can name a purchase. */
const BUYING_TOOLS: ReadonlySet<string> = new Set([
  'want',
  'order',
  'negotiate',
  'book',
  'confirm_booking',
  'order_award',
  'request_status',
])

const unknownTool = (name: string): ToolAnswer => ({
  text: `There's no tool named ${name}.`,
  structured: {},
  isError: true,
})
