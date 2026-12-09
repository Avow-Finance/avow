import type { MCP_TOOLS } from './mcp.js'

/**
 * Where each MCP tool and each `avow-sandbox` command runs, in one place. `testnet` runs today on
 * Tempo's Moderato testnet with the package as it's published on npm. `next-release` has merged
 * and reaches developers with the next npm release. `coming` isn't usable on testnet yet, and says
 * why. A tool or command that runs today but gained something since the published release names
 * that part, so nothing merged reads as if a developer can already reach it.
 *
 * `availability.test.ts` holds this to every tool the server lists and every command the full help
 * describes, and holds the tools reference's Available column to it.
 */
export type Availability =
  | { readonly status: 'testnet'; readonly nextRelease?: string }
  | { readonly status: 'next-release' }
  | { readonly status: 'coming'; readonly why: string }

export type McpToolName = (typeof MCP_TOOLS)[number]['name']

const TESTNET = { status: 'testnet' } as const

/**
 * Merged and waiting for the next npm release. A buyer's agent opening a thread order and either
 * side's moves in one arrive together, since a move needs a thread an SDK buyer opened, and Avow's
 * mailbox on testnet already carries thread orders and their moves.
 */
const NEXT_RELEASE = { status: 'next-release' } as const

const WITHDRAW_THREAD = 'withdrawing a thread order the business opened'
const SELL_THREAD =
  "answering a thread order by the bargaining rule and accepting a funded one on the buyer's lock"
const LISTEN_THREAD =
  "the thread inbox, answered by the bargaining rule, and funded threads accepted on the buyer's lock"
const ORDERS_THREAD = 'the thread orders waiting on the seller'

const MOVED =
  'carrying on as `connect` does when the person signs in to a business they already have from the setup page'

const TRIAL_TOOL = "`try`, which carries Avow's trial proposal on the request"
const TRIAL_COMMAND = "`--try`, which carries Avow's trial proposal on the request"
const CATEGORIES = "categories in the buyer's mandate a setup proposes"

/**
 * The auction tools and commands post, bid and read an outcome. Avow's testnet makes and serves no award
 * yet, so an outcome after the close reads as unserved until it does.
 */
const AUCTIONS = {
  status: 'coming',
  why: "Avow's testnet doesn't make or serve an auction's award yet.",
} as const

/** Every tool the MCP server lists. A tool missing here is a compile error. */
export const TOOL_AVAILABILITY = {
  connect: { status: 'testnet', nextRelease: TRIAL_TOOL },
  status: TESTNET,
  set_up_avow: {
    status: 'testnet',
    nextRelease: `${MOVED}, ${CATEGORIES}, and \`try\` for Avow's trial proposal`,
  },
  setup_status: { status: 'testnet', nextRelease: MOVED },
  cancel_setup: TESTNET,
  authority: TESTNET,
  check: TESTNET,
  book: TESTNET,
  confirm_booking: TESTNET,
  verify: TESTNET,
  commitments: TESTNET,
  commitment_events: TESTNET,
  top_up: TESTNET,
  delegate: TESTNET,
  slices: TESTNET,
  end_slice: TESTNET,
  request_change: {
    status: 'testnet',
    nextRelease: 'kind `change`, which asks for several changes to the mandate at once',
  },
  request_seller_mandate: TESTNET,
  request_sale_approval: TESTNET,
  request_status: TESTNET,
  publish_offer: TESTNET,
  offers: TESTNET,
  list_offer: TESTNET,
  withdraw_listing: TESTNET,
  search_offers: TESTNET,
  want: NEXT_RELEASE,
  test_sellers: TESTNET,
  order: TESTNET,
  orders: { status: 'testnet', nextRelease: ORDERS_THREAD },
  sell: { status: 'testnet', nextRelease: SELL_THREAD },
  decline: TESTNET,
  withdraw_order: { status: 'testnet', nextRelease: WITHDRAW_THREAD },
  thread: TESTNET,
  negotiate: NEXT_RELEASE,
  counter_offer: NEXT_RELEASE,
  accept_proposal: NEXT_RELEASE,
  post_tender: AUCTIONS,
  post_auction: AUCTIONS,
  bid: AUCTIONS,
  auctions: AUCTIONS,
  auction_outcome: AUCTIONS,
} as const satisfies Record<McpToolName, Availability>

/** Every command `avow-sandbox help --all` describes, by its first word. */
export const COMMAND_AVAILABILITY = {
  start: TESTNET,
  job: TESTNET,
  connect: { status: 'testnet', nextRelease: TRIAL_COMMAND },
  'set-up': { status: 'testnet', nextRelease: `${MOVED}, and ${CATEGORIES}` },
  offer: TESTNET,
  want: NEXT_RELEASE,
  order: TESTNET,
  listen: { status: 'testnet', nextRelease: LISTEN_THREAD },
  sell: TESTNET,
  decline: TESTNET,
  withdraw: { status: 'testnet', nextRelease: WITHDRAW_THREAD },
  thread: TESTNET,
  negotiate: NEXT_RELEASE,
  counter: NEXT_RELEASE,
  accept: NEXT_RELEASE,
  tender: AUCTIONS,
  auction: AUCTIONS,
  bid: AUCTIONS,
  'ask-to-sell': TESTNET,
  'ask-to-approve-sale': TESTNET,
  'ask-to-change': NEXT_RELEASE,
  verify: TESTNET,
  loop: TESTNET,
  try: TESTNET,
  'test-sellers': NEXT_RELEASE,
  'top-up': TESTNET,
  mcp: TESTNET,
  fresh: TESTNET,
} as const satisfies Record<string, Availability>

/** What the tools reference's Available column says for one tool or command. */
export function availabilityCell(availability: Availability): string {
  switch (availability.status) {
    case 'testnet':
      return availability.nextRelease === undefined
        ? 'Testnet'
        : `Testnet. The next release adds ${availability.nextRelease}`
    case 'next-release':
      return 'Next release'
    case 'coming':
      return `Not live on testnet yet. ${availability.why}`
  }
}
