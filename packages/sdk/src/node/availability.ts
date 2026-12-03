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
const NEXT_RELEASE = { status: 'next-release' } as const

/** Why an agent's own moves in a thread order aren't live, said once for the tools and commands. */
const NO_THREAD_ORDER = {
  status: 'coming',
  why: 'No SDK call opens a thread order yet, so an agent has no thread to move in',
} as const

const PLAIN_LIMITS = 'plain words for a refusal over a sandbox limit, with when the limit frees up'
const SALE_ASK = "asking the administrator about a sale the seller's mandate hands to a person"

/** Every tool the MCP server lists. A tool missing here is a compile error. */
export const TOOL_AVAILABILITY = {
  connect: TESTNET,
  status: TESTNET,
  set_up_avow: NEXT_RELEASE,
  setup_status: NEXT_RELEASE,
  cancel_setup: NEXT_RELEASE,
  authority: TESTNET,
  check: TESTNET,
  book: TESTNET,
  confirm_booking: TESTNET,
  verify: TESTNET,
  commitments: TESTNET,
  commitment_events: TESTNET,
  top_up: { status: 'testnet', nextRelease: PLAIN_LIMITS },
  delegate: TESTNET,
  slices: TESTNET,
  end_slice: TESTNET,
  request_change: TESTNET,
  request_seller_mandate: {
    status: 'testnet',
    nextRelease:
      '`may_bargain` alone under a mandate in force, which asks for one that replaces it',
  },
  request_sale_approval: NEXT_RELEASE,
  request_status: TESTNET,
  publish_offer: {
    status: 'testnet',
    nextRelease: '`bargain`, `lead_hours_min` and `lead_hours_max`',
  },
  offers: TESTNET,
  list_offer: TESTNET,
  withdraw_listing: TESTNET,
  search_offers: TESTNET,
  test_sellers: TESTNET,
  order: {
    status: 'testnet',
    nextRelease: "`again_for`, which sends an order the supplier didn't answer again",
  },
  orders: TESTNET,
  sell: { status: 'testnet', nextRelease: SALE_ASK },
  decline: TESTNET,
  withdraw_order: TESTNET,
  thread: TESTNET,
  counter_offer: NO_THREAD_ORDER,
  accept_proposal: NO_THREAD_ORDER,
} as const satisfies Record<McpToolName, Availability>

/** Every command `avow-sandbox help --all` describes, by its first word. */
export const COMMAND_AVAILABILITY = {
  start: { status: 'testnet', nextRelease: PLAIN_LIMITS },
  job: { status: 'testnet', nextRelease: PLAIN_LIMITS },
  connect: TESTNET,
  'set-up': NEXT_RELEASE,
  offer: {
    status: 'testnet',
    nextRelease: '`--bargain`, `--lead-hours-min` and `--lead-hours-max` on `offer publish`',
  },
  order: {
    status: 'testnet',
    nextRelease: "sending an order the supplier didn't answer again, for up to an hour",
  },
  listen: { status: 'testnet', nextRelease: SALE_ASK },
  sell: {
    status: 'testnet',
    nextRelease: '`--bargain`, `--lead-hours-min` and `--lead-hours-max` on `sell setup`',
  },
  decline: TESTNET,
  withdraw: TESTNET,
  thread: TESTNET,
  counter: NO_THREAD_ORDER,
  accept: NO_THREAD_ORDER,
  'ask-to-sell': {
    status: 'testnet',
    nextRelease:
      '`--may-bargain` alone under a mandate in force, which asks for one that replaces it',
  },
  'ask-to-approve-sale': NEXT_RELEASE,
  verify: TESTNET,
  loop: {
    status: 'testnet',
    nextRelease: 'stopping before a booking the mandate hands to a person',
  },
  try: NEXT_RELEASE,
  'top-up': { status: 'testnet', nextRelease: PLAIN_LIMITS },
  mcp: TESTNET,
  fresh: { status: 'testnet', nextRelease: PLAIN_LIMITS },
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
