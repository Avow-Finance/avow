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
 * A buyer's agent opening a thread order, and either side's moves in one, which the next release
 * brings together, since a move needs a thread an SDK buyer opened. Avow's mailbox on testnet
 * already carries thread orders and their moves.
 */
const NEXT_RELEASE = { status: 'next-release' } as const

const WITHDRAW_THREAD = 'withdrawing a thread order the business opened'
const SELL_THREAD =
  "answering a thread order by the bargaining rule and accepting a funded one on the buyer's lock"
const LISTEN_THREAD =
  "the thread inbox, answered by the bargaining rule, and funded threads accepted on the buyer's lock"
const ORDERS_THREAD = 'the thread orders waiting on the seller'

const WAITING = '`wait_seconds`, which waits up to 50 seconds for the person to approve'
const CEILINGS =
  "a check of the deployment's ceilings on a setup, which refuses a proposal over them before it's sent"
const MOVED =
  'carrying on as `connect` does when the person signs in to a business they already have from the setup page'
const CHAINING = '`--then`, which carries on into `try`, `loop`, `order` or `listen` once approved'

/** Every tool the MCP server lists. A tool missing here is a compile error. */
export const TOOL_AVAILABILITY = {
  connect: TESTNET,
  status: { status: 'testnet', nextRelease: WAITING },
  set_up_avow: { status: 'testnet', nextRelease: `${CEILINGS}, and ${MOVED}` },
  setup_status: { status: 'testnet', nextRelease: `${WAITING}, and ${MOVED}` },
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
} as const satisfies Record<McpToolName, Availability>

/** Every command `avow-sandbox help --all` describes, by its first word. */
export const COMMAND_AVAILABILITY = {
  start: TESTNET,
  job: TESTNET,
  connect: { status: 'testnet', nextRelease: CHAINING },
  'set-up': { status: 'testnet', nextRelease: `${CHAINING}, ${CEILINGS}, and ${MOVED}` },
  offer: TESTNET,
  order: TESTNET,
  listen: { status: 'testnet', nextRelease: LISTEN_THREAD },
  sell: TESTNET,
  decline: TESTNET,
  withdraw: { status: 'testnet', nextRelease: WITHDRAW_THREAD },
  thread: TESTNET,
  negotiate: NEXT_RELEASE,
  counter: NEXT_RELEASE,
  accept: NEXT_RELEASE,
  'ask-to-sell': TESTNET,
  'ask-to-approve-sale': TESTNET,
  verify: TESTNET,
  loop: TESTNET,
  try: TESTNET,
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
