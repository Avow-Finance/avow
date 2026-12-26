import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, mandateHash, SERVICE_CATEGORY, toWire } from '@avow-finance/spec'
import type { McpToolName } from '../node/availability.js'
import { fileStore, SANDBOX_DIR } from '../node/platform.js'
import { loadAgentItem } from '../sandbox/store.js'
import { folderWithAgent } from './agent-folder.js'
import { deployment, LOCK } from './sandbox-business.js'
import { avow, BUYER, h100, TINDERBROOK } from './want-setup-avow.js'

type Fake = ReturnType<typeof avow>
type McpAgentMaker = typeof import('../node/mcp.js').mcpAgent
/** What Avow serves beside the usual, such as another seller's words. */
type Serves = NonNullable<Parameters<typeof avow>[0]>

const ID = `0x${'ab'.repeat(32)}`
/** The order every call that names one names. */
export const ORDER = 'cd'.repeat(16)
const by = `${new Date(Date.now() + 48 * 3600_000).toISOString().slice(0, 19)}+00:00`
const wanted = {
  what: 'H100 hour',
  quantity: 192,
  deliver_by: by,
  max_total: 400,
  seller: 'nobody named',
  asked_in_words: '8 H100s for 24 hours, no more than $400',
  business_name: 'Zushi Labs',
  country: 'JP',
}
const published = {
  name: 'Transcript',
  summary: 'One hour of audio transcribed into English text',
  price: 50,
  evidence: 'The transcript is delivered to the buyer as a text file',
  late_cancellation_percent: 20,
  no_show_percent: 50,
  max_per_booking: 10,
}

/**
 * What each tool is called with in every state, each call in turn. A tool with no entry is a
 * compile error, so a new one is called here from the day it's listed.
 */
const callsWith = (offer: unknown): Record<McpToolName, readonly Record<string, unknown>[]> => ({
  connect: [{ business: ' ' }],
  status: [{}, { wait_seconds: 1 }],
  set_up_avow: [{}],
  setup_status: [{}, { wait_seconds: 1 }],
  enable_tools: [{}, { sets: ['selling'] }, { sets: ['shopping'] }],
  want: [
    {},
    wanted,
    { ...wanted, max_total: 1 },
    { ...wanted, seller: 'nobody named', asked_in_words: undefined },
  ],
  authority: [{}],
  check: [{ offer, quantity: 2 }, { offer, quantity: 200 }, { reserve: 5 }],
  book: [{}, { reserve: 5 }],
  confirm_booking: [{ pending: 'none' }, { request: ORDER }],
  commitments: [{}],
  verify: [{ link: 'https://try.testnet.avow.finance/#verify=nothing' }],
  commitment_events: [{ commitmentId: ID }],
  top_up: [{}],
  test_sellers: [{}],
  search_offers: [{ query: 'H100', budget: 400, quantity: 1, deliver_by: by }],
  order: [{ offer, quantity: 2 }, { order: ORDER }],
  orders: [{}],
  withdraw_order: [{ order: ORDER }],
  publish_offer: [published],
  offers: [{}],
  list_offer: [{ id: ID }],
  withdraw_listing: [{ id: ID }],
  sell: [{ order: ORDER }],
  decline: [{ order: ORDER, reason: 'supplier.capacity_unavailable' }],
  request_change: [{ kind: 'raise_limit', limit: 'per_commitment', to: 600 }],
  request_seller_mandate: [{}, { guided: { lowest_price: 40 } }],
  request_sale_approval: [{ order: ORDER }],
  request_status: [{}, { id: ORDER }],
  thread: [{ order: ORDER }],
  negotiate: [{ offer, quantity: 2, unit_price: 1.9 }],
  counter_offer: [{ order: ORDER, unit_price: 1.9 }],
  accept_proposal: [{ order: ORDER }],
  slices: [{}],
  delegate: [{ per_commitment: 10, at_once: 10, hours: 1 }],
  end_slice: [{ slice: ID }],
  post_tender: [{}],
  post_auction: [{}],
  bid: [{ notice: ID, unit_price: 2 }],
  auctions: [{}],
  auction_outcome: [{ notice: ID }],
  tender_invites: [{}],
  order_award: [{ notice: ID }],
  decline_award: [{ notice: ID }],
  // Last, since it ends the setup the others read.
  cancel_setup: [{}],
})

type State = () => Promise<{ agent: ReturnType<McpAgentMaker>; fake: Fake }>

/**
 * Every tool of the MCP server with what it's called with, and every state an agent is in when it's
 * asked. A test passes its own `mcpAgent`, imported once its mocks stand, and what Avow serves.
 */
export function everyTool(mcpAgent: McpAgentMaker, serves: Serves = {}) {
  /** A folder on disk, and the agent of a server in it that everything `fake` stands in for. */
  function agentIn(fake: Fake) {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-answers-'))
    return { dir, agent: mcpAgent(dir, { fetch: fake.fetch, pollEvery: 20, orderWait: 50 }) }
  }

  /** An agent whose want proposed a setup that waits, with or without a budget beside its booking. */
  async function waiting(budgets: boolean) {
    const fake = avow({ ...serves, budgets })
    const { agent } = agentIn(fake)
    const asked = await agent.call('want', wanted)
    if (asked.structured.status !== 'waiting_for_approval') throw new Error(asked.text)
    return { agent, fake }
  }

  /** An agent a business approved, with a limit on its price and over a period, and offers to sell. */
  async function connected() {
    const fake = avow(serves)
    const { agent, dir } = agentIn(fake)
    const made = await folderWithAgent(BUYER, {
      sells: true,
      suppliers: [TINDERBROOK, ...(serves.directory?.versions ?? []).map((v) => v.supplier)],
      categories: [SERVICE_CATEGORY],
      priceCap: dollars(400),
      period: { amount: dollars(1200), period: 604_800n },
    })
    const store = fileStore(join(dir, SANDBOX_DIR))
    for (const item of ['agent', 'supplier'] as const) {
      await store.write(item, (await made.store.read(item)) ?? '')
    }
    const item = await loadAgentItem(store)
    if (!item) throw new Error('the folder holds an agent')
    fake.useMandate(
      mandateHash(item.mandate.message, { chainId: deployment.chainId, verifyingContract: LOCK }),
    )
    return { agent, fake }
  }

  const after = (act: (fake: Fake) => void) => async () => {
    const at = await waiting(true)
    act(at.fake)
    return at
  }
  const states: Record<string, State> = {
    'with no business': async () => {
      const fake = avow(serves)
      return { ...agentIn(fake), fake }
    },
    'whose setup waits with a budget': () => waiting(true),
    'whose setup waits with none': () => waiting(false),
    'whose setup is being carried out': after((f) => f.execute()),
    'whose setup lapsed': after((f) => f.lapse()),
    'whose person moved the setup to a business they have': after((f) => f.move()),
    'connected to its business': connected,
  }

  return { calls: callsWith(toWire(serves.offer ?? h100)), states }
}
