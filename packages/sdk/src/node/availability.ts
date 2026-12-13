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
 * The auction tools and commands post, bid and read an outcome. Avow's testnet has auctions switched off, so
 * there every one of them answers that the deployment carries no auctions.
 *
 * go-live: once testnet carries auctions, give every entry below that names `AUCTIONS` the value
 * `TESTNET` and delete this constant. `availability.test.ts` then holds the auction rows in the
 * tools reference to "Testnet", so those rows flip in the same change.
 */
const AUCTIONS = {
  status: 'coming',
  why: "Avow's testnet doesn't carry auctions yet.",
} as const

/** Every tool the MCP server lists. A tool missing here is a compile error. */
export const TOOL_AVAILABILITY = {
  connect: TESTNET,
  status: TESTNET,
  set_up_avow: TESTNET,
  setup_status: TESTNET,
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
  request_change: TESTNET,
  request_seller_mandate: TESTNET,
  request_sale_approval: TESTNET,
  request_status: TESTNET,
  publish_offer: TESTNET,
  offers: TESTNET,
  list_offer: TESTNET,
  withdraw_listing: TESTNET,
  search_offers: TESTNET,
  want: TESTNET,
  test_sellers: TESTNET,
  order: TESTNET,
  orders: TESTNET,
  sell: TESTNET,
  decline: TESTNET,
  withdraw_order: TESTNET,
  thread: TESTNET,
  negotiate: TESTNET,
  counter_offer: TESTNET,
  accept_proposal: TESTNET,
  post_tender: AUCTIONS,
  post_auction: AUCTIONS,
  bid: AUCTIONS,
  auctions: AUCTIONS,
  auction_outcome: AUCTIONS,
  tender_invites: AUCTIONS,
  order_award: AUCTIONS,
  decline_award: AUCTIONS,
  enable_tools: TESTNET,
} as const satisfies Record<McpToolName, Availability>

/** Every command `avow-sandbox help --all` describes, by its first word. */
export const COMMAND_AVAILABILITY = {
  start: TESTNET,
  job: TESTNET,
  connect: TESTNET,
  'set-up': TESTNET,
  offer: TESTNET,
  want: TESTNET,
  order: TESTNET,
  listen: TESTNET,
  sell: TESTNET,
  decline: TESTNET,
  withdraw: TESTNET,
  thread: TESTNET,
  negotiate: TESTNET,
  counter: TESTNET,
  accept: TESTNET,
  tender: AUCTIONS,
  auction: AUCTIONS,
  bid: AUCTIONS,
  'ask-to-sell': TESTNET,
  'ask-to-approve-sale': TESTNET,
  'ask-to-change': TESTNET,
  verify: TESTNET,
  loop: TESTNET,
  'sell-loop': { status: 'next-release' },
  try: TESTNET,
  'test-sellers': TESTNET,
  'top-up': TESTNET,
  sales: TESTNET,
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
