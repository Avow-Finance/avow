import { isJobOfferVersion, type OfferVersion } from '@avow-finance/spec'
import { publishedOffers } from '../sandbox/published-offers.js'
import {
  loadAgentItem,
  reachesGpuAdapter,
  type SandboxStore,
  whileSending,
} from '../sandbox/store.js'
import type { McpToolName } from './availability.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * The MCP server lists its tools in sets, so a first-time agent sees what a first buy needs and
 * nothing more. `buying` is always listed. The others are listed once the agent turns them on with
 * `enable_tools`, the developer names them with `--tools` or `AVOW_MCP_TOOLS`, or the folder
 * already holds what they work on. A set only decides what the server lists. Every tool answers a
 * call whether it's listed or not, and checks exactly what it checked before, so turning a set on
 * grants nothing.
 */
export const TOOL_SETS = [
  'buying',
  'selling',
  'negotiation',
  'workers',
  'auctions',
  'gpu_demo',
  'advanced',
] as const
export type ToolSet = (typeof TOOL_SETS)[number]

/** The word for every set at once, on the command line, in the variable and in `enable_tools`. */
export const ALL_TOOL_SETS = 'all'

export const isToolSet = (word: string): word is ToolSet =>
  (TOOL_SETS as readonly string[]).includes(word)

/**
 * Words a model reaches for in place of a set's name, each read as the set it plainly means.
 * Turning a set on grants nothing, so reading a near word as its set can't widen what an agent may
 * do, and it saves a model a refusal and a second call.
 */
const SET_WORDS: Readonly<Record<string, ToolSet>> = {
  buy: 'buying',
  sell: 'selling',
  seller: 'selling',
  bargain: 'negotiation',
  bargaining: 'negotiation',
  negotiate: 'negotiation',
  worker: 'workers',
  auction: 'auctions',
  tender: 'auctions',
  tenders: 'auctions',
  bids: 'auctions',
  gpu: 'gpu_demo',
  demo: 'gpu_demo',
}

/**
 * The set each tool belongs to, exactly one each. A tool missing here is a compile error, so a new
 * tool can't reach the server without someone choosing where it's listed. The server lists tools
 * in this order, so `want` leads the list a new folder shows.
 *
 * `buying` holds the smallest set that takes a first buy from no authority to a checked
 * commitment: `want` first, which carries a person's stated need from no business to a booking,
 * then reading where the agent stands, connecting or setting a business up with no particular
 * purchase, reading the authority, the test sellers, `check` and `order` with the card
 * `confirm_booking` books, `request_change` and `request_status` for the change or the one booking
 * a refusal sends the agent to its person for, `commitments` and `verify` to see and check what it
 * made, `top_up` for test dollars, and `enable_tools` to reach the rest. `book` sits apart in
 * `gpu_demo`, since it books only a supplier that runs Avow's GPU adapter, which on testnet is
 * Avow's demo GPU supplier, and a model reading tool names took it for the general way to buy.
 * It's listed after the buying tools until the agent connects, and from then on only where
 * its mandate names that supplier.
 */
export const TOOL_SET_OF = {
  want: 'buying',
  status: 'buying',
  connect: 'buying',
  set_up_avow: 'buying',
  setup_status: 'buying',
  cancel_setup: 'buying',
  authority: 'buying',
  test_sellers: 'buying',
  check: 'buying',
  order: 'buying',
  confirm_booking: 'buying',
  request_change: 'buying',
  request_status: 'buying',
  commitments: 'buying',
  verify: 'buying',
  top_up: 'buying',
  enable_tools: 'buying',
  book: 'gpu_demo',
  publish_offer: 'selling',
  offers: 'selling',
  list_offer: 'selling',
  withdraw_listing: 'selling',
  orders: 'selling',
  sell: 'selling',
  decline: 'selling',
  request_seller_mandate: 'selling',
  request_sale_approval: 'selling',
  negotiate: 'negotiation',
  counter_offer: 'negotiation',
  accept_proposal: 'negotiation',
  thread: 'negotiation',
  delegate: 'workers',
  slices: 'workers',
  end_slice: 'workers',
  post_tender: 'auctions',
  post_auction: 'auctions',
  bid: 'auctions',
  auctions: 'auctions',
  auction_outcome: 'auctions',
  tender_invites: 'auctions',
  order_award: 'auctions',
  decline_award: 'auctions',
  search_offers: 'advanced',
  withdraw_order: 'advanced',
  commitment_events: 'advanced',
} as const satisfies Record<McpToolName, ToolSet>

/** What each set is for, as `enable_tools` and the tools reference say it. */
export const TOOL_SET_PURPOSE = {
  buying:
    'connecting or setting up a business, buying within the mandate and checking a commitment',
  selling:
    "publishing and listing offers, answering orders, and asking for a seller's mandate or one sale's approval",
  negotiation: 'bargaining in a thread order, for a buyer or a seller',
  workers: "handing workers on this machine a slice of the agent's authority, and ending one",
  auctions: 'tenders, auctions and sealed bids',
  gpu_demo: "booking Avow's demo GPU supplier, a test business, with book, which Avow's trial uses",
  advanced:
    "searching Avow's directory of offers, withdrawing an order before it's funded, and reading a lock's events",
} as const satisfies Record<ToolSet, string>

/** The tools the sets list, always with `buying`, in the order `TOOL_SET_OF` gives them. */
export function toolsIn(sets: Iterable<ToolSet>): McpToolName[] {
  const on = new Set<ToolSet>(['buying', ...sets])
  return (Object.keys(TOOL_SET_OF) as McpToolName[]).filter((t) => on.has(TOOL_SET_OF[t]))
}

/**
 * The sets one list of words names, from `--tools`, `AVOW_MCP_TOOLS` or `enable_tools`, split on
 * commas and spaces. `all` names every set. Words that name no set come back apart, so the caller
 * says so where they came in.
 */
export function readToolSets(words: string | readonly string[]): {
  sets: ToolSet[]
  unknown: string[]
} {
  const list = (typeof words === 'string' ? [words] : words)
    .flatMap((w) => w.split(/[\s,]+/))
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w !== '')
  const sets = new Set<ToolSet>()
  const unknown: string[] = []
  for (const word of list) {
    if (word === ALL_TOOL_SETS) for (const s of TOOL_SETS) sets.add(s)
    else if (isToolSet(word)) sets.add(word)
    else if (SET_WORDS[word] !== undefined) sets.add(SET_WORDS[word])
    else unknown.push(word)
  }
  return { sets: TOOL_SETS.filter((s) => sets.has(s)), unknown }
}

/** The sentence that names the words a person or a model can use, for a refusal. */
export const TOOL_SETS_SENTENCE = `The sets are ${TOOL_SETS.join(', ')}, or ${ALL_TOOL_SETS} for every one.`

/** Where a model that reached for a set to buy something goes instead. */
export const WANT_NEEDS_NO_SET =
  'To buy what your person asked for, call want with their words. It is listed already, and it finds the seller, bargains within their budget and books, so it needs no set.'

/** The sets a kept file names. A file that doesn't read as one names none. */
function setsInFile(text: string | null): ToolSet[] {
  if (text === null) return []
  try {
    const json: unknown = JSON.parse(text)
    const sets =
      typeof json === 'object' && json !== null && Array.isArray((json as { sets?: unknown }).sets)
        ? ((json as { sets: unknown[] }).sets.filter((s) => typeof s === 'string') as string[])
        : []
    return readToolSets(sets).sets
  } catch {
    return []
  }
}

/**
 * The sets the folder keeps turned on, which `enable_tools` and `connect` with `sell` add to, so a
 * client that doesn't refresh its list mid-session lists them once it starts again. A file that
 * can't be read, or doesn't read as one, keeps none, so the server still lists the buying tools.
 */
export async function keptToolSets(store: SandboxStore): Promise<ToolSet[]> {
  try {
    return setsInFile(await store.read('tool-sets'))
  } catch {
    return []
  }
}

/**
 * Adds sets to what the folder keeps turned on, and answers with all it keeps. A file that can't
 * be read throws here, so a failed read never writes over the sets kept before it. Two calls at
 * once, from one server or two, take turns under the folder's lock, so each adds to what the other
 * kept.
 */
export const keepToolSets = (store: SandboxStore, sets: readonly ToolSet[]): Promise<ToolSet[]> =>
  whileSending(store, async () => {
    const kept = setsInFile(await store.read('tool-sets'))
    const next = TOOL_SETS.filter((s) => s !== 'buying' && (kept.includes(s) || sets.includes(s)))
    if (next.length !== kept.length)
      await store.write('tool-sets', `${JSON.stringify({ sets: next })}\n`)
    return next
  })

/**
 * The sets the folder's own records show it already uses, so a developer who sold, bargained,
 * started workers or posted an auction from this folder before tool sets existed keeps those
 * tools listed without asking. A record that can't be read counts as one there.
 */
export async function toolSetsInUse(
  store: SandboxStore,
  workerIds: () => Promise<readonly string[]>,
): Promise<ToolSet[]> {
  const holds = async (read: () => Promise<boolean>) => {
    try {
      return await read()
    } catch {
      return true
    }
  }
  const has = (item: Parameters<SandboxStore['read']>[0]) => async () =>
    (await store.read(item)) !== null
  const anyOf =
    (...reads: (() => Promise<boolean>)[]) =>
    async () => {
      for (const read of reads) if (await holds(read)) return true
      return false
    }
  const found: Record<Exclude<ToolSet, 'buying' | 'advanced'>, () => Promise<boolean>> = {
    selling: anyOf(
      async () => (await publishedOffers(store)).length > 0,
      has('seller-ask'),
      has('sale-asks'),
      has('job-sales'),
      has('supplier'),
    ),
    // A buyer keeps its thread orders, and a seller that bargains publishes an offer opening terms.
    negotiation: anyOf(has('threads'), async () => (await publishedOffers(store)).some(opensTerms)),
    workers: async () => (await workerIds()).length > 0,
    auctions: has('auctions'),
    // book reaches only a supplier the agent holds an adapter for, which the folder keeps once its
    // mandate names Avow's demo GPU supplier, and a GPU booking waiting on a person is one only
    // book makes. Before the agent connects it's listed too, since Avow's quickstart prompt books
    // the demo supplier and some clients list only what the server showed when they started.
    gpu_demo: anyOf(async () => {
      const item = await loadAgentItem(store)
      return item === null || reachesGpuAdapter(item)
    }, has('bookings')),
  }
  const used: ToolSet[] = []
  for (const set of TOOL_SETS) {
    if (set === 'buying' || set === 'advanced') continue
    if (await holds(found[set])) used.push(set)
  }
  return used
}

/** Whether an offer opens any of its terms to bargaining, which only a service's can. */
export const opensTerms = (v: OfferVersion): boolean =>
  !isJobOfferVersion(v) && (v.negotiation?.open.length ?? 0) > 0

/**
 * What a buying tool adds where it shows an offer that opens terms while the negotiation set is
 * off, since the offer's own sentences name `negotiate`, which isn't listed yet.
 */
export const NEGOTIATE_NEEDS_SET =
  'negotiate is in the negotiation tool set, so call enable_tools with ["negotiation"] first, and only when your person asks you to bargain.'

/** One sentence per set, naming what it's for. */
export const TOOL_SET_SENTENCES = TOOL_SETS.filter((s) => s !== 'buying')
  .map((s) => `The ${s} set is for ${TOOL_SET_PURPOSE[s]}.`)
  .join(' ')

/** The tool that turns sets on, which needs no connection and grants nothing. */
export const TOOL_SET_TOOLS = ['enable_tools'] as const
export type ToolSetTool = (typeof TOOL_SET_TOOLS)[number]

export const TOOL_SET_TOOL_DEFS = [
  {
    name: 'enable_tools',
    title: "Turn on more of Avow's tools",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    description:
      "Lists more of Avow's tools here, such as selling or bargaining. It grants nothing, since every tool still checks this agent's limits.",
    guidance: `Lists more of Avow's tools in this server. The buying tools are always listed, want among them. When your person says what they want to buy, call want with their words, which finds the seller, bargains within their budget and books, so no set is needed for that. Turn on selling when your person asks you to sell a service or a job, negotiation when they ask you to bargain a thread order by hand, workers when you start agents to share your authority, auctions when they ask for a tender, an auction or a bid, gpu_demo to book Avow's demo GPU supplier with book, and advanced to search Avow's directory, withdraw an order or read a lock's events. ${TOOL_SET_SENTENCES} Call it with no sets to hear which are on. It grants nothing, since every tool checks your mandate as it always does, and it needs no connection. This folder keeps the choice, so a client that doesn't refresh its list now lists the tools once your person restarts it.`,
    inputSchema: {
      type: 'object',
      properties: {
        sets: {
          type: 'array',
          items: { type: 'string', enum: [...TOOL_SETS.filter((s) => s !== 'buying'), 'all'] },
          description: 'The sets to turn on, such as ["selling"]',
        },
      },
      additionalProperties: false,
    },
  },
] as const

/** What `enable_tools` answers, from the sets now listed and the ones the call turned on. */
export function toolSetsAnswer(on: readonly ToolSet[], added: readonly ToolSet[]): ToolAnswer {
  const listed = toolsIn(on)
  const off = TOOL_SETS.filter((s) => !on.includes(s) && s !== 'buying')
  const newly = added.length === 0 ? [] : toolsIn(added).filter((t) => TOOL_SET_OF[t] !== 'buying')
  const lines = [
    added.length === 0
      ? `The sets listed now are ${['buying', ...on.filter((s) => s !== 'buying')].join(', ')}.`
      : `Turned on ${added.join(', ')}, which lists ${newly.join(', ')}. Your client may list them now. When it doesn't, they appear once your person restarts it, since this folder keeps the choice.`,
    off.length === 0
      ? 'Every set is on.'
      : `Still off are ${off.map((s) => `${s}, for ${TOOL_SET_PURPOSE[s]}`).join('; ')}. enable_tools turns any of them on.`,
    'Turning a set on grants nothing. Every tool checks your mandate as it always does.',
  ]
  return {
    text: lines.join('\n'),
    structured: {
      sets: ['buying', ...on.filter((s) => s !== 'buying')],
      added,
      off,
      tools: listed,
    },
    isError: false,
  }
}
