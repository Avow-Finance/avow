import type { McpToolName } from './availability.js'

/**
 * What Avow does on Tempo's testnet today, and what it doesn't do yet. This is the one list, and
 * the docs' "What works today" page, the Agent Skill, the MCP server's instructions and, through
 * that page's summary, the docs site's `llms.txt` are all written from it. `capabilities.test.ts`
 * fails when one of them says something else, or when a tool belongs to no entry here.
 *
 * Whether one tool or command runs today is `availability.ts`'s to say, and the test holds the two
 * to each other. Add an entry here, or change one, in the change that makes it true. Then run the
 * test with
 * `AVOW_WRITE_CAPABILITIES=1` to rewrite the page and the skill's section.
 */

/** The site the pages are served from. */
const DOCS_SITE = 'https://avow.docs.buildwithfern.com'

/** A released version of the packages, or the next one. */
export type Version = `${number}.${number}.${number}`

/** Something an agent can do on testnet with the version named, or any later one. */
export interface Works {
  /** A few words that name it in a list. */
  readonly name: string
  /** What an agent can do, as the words after "It can", with no full stop. */
  readonly does: string
  /**
   * The first version of `avow-sandbox` that has every one of its tools and whose agents can do all
   * of it. A tool that did less at first makes it later than the last tool to arrive.
   */
  readonly since: Version
  /** The MCP tools it's done with. Every tool belongs to exactly one entry. */
  readonly tools: readonly [McpToolName, ...McpToolName[]]
  /** The docs page that shows how, by its address on the site. */
  readonly page: `/docs/${string}`
}

/** Something a reader could take Avow for doing that it doesn't do yet. */
export interface NotYet {
  /** A few words that name it in a list. */
  readonly name: string
  /** What it doesn't do, as the words after "It can't yet", with no full stop. */
  readonly does: string
  /** How things stand today, in one sentence. */
  readonly today: string
  readonly page: `/docs/${string}`
}

export const WORKS = [
  {
    name: 'setup',
    does: 'set a business up or connect to one, once a person approves with a passkey',
    since: '0.14.0',
    tools: [
      'connect',
      'status',
      'set_up_avow',
      'setup_status',
      'cancel_setup',
      'authority',
      'top_up',
    ],
    page: '/docs/get-started/agent-setup',
  },
  {
    name: 'buying from one sentence',
    does: 'buy what a person asks for in one sentence, inside the limits they approved',
    since: '0.16.0',
    tools: ['want', 'test_sellers', 'check', 'order', 'withdraw_order'],
    page: '/docs/buy-something',
  },
  {
    name: 'requests for more authority',
    does: 'request more authority, which a person approves or declines',
    since: '0.12.0',
    tools: ['request_change', 'request_status'],
    page: '/docs/give-your-agent-a-budget',
  },
  {
    name: 'answers on what an agent committed you to',
    does: "say what it committed its business to, what's due and what's left",
    since: '0.18.0',
    tools: ['commitments'],
    page: '/docs/ask-your-agent',
  },
  {
    name: 'checks against the chain',
    does: 'check any commitment against the chain, and read what its lock logged',
    since: '0.13.0',
    tools: ['verify', 'commitment_events'],
    page: '/docs/verify-a-commitment',
  },
  {
    name: 'selling services',
    does: "sell a service inside a seller's mandate",
    since: '0.14.0',
    tools: [
      'publish_offer',
      'offers',
      'orders',
      'sell',
      'decline',
      'request_seller_mandate',
      'request_sale_approval',
    ],
    page: '/docs/sell-something',
  },
  {
    name: 'a directory of offers',
    does: "list an offer in Avow's directory and search what others listed",
    since: '0.13.0',
    tools: ['list_offer', 'withdraw_listing', 'search_offers'],
    page: '/docs/reference/offer-listings',
  },
  {
    name: 'bargaining between agents',
    does: "bargain with another business's agent over the terms an offer opens",
    since: '0.16.0',
    tools: ['negotiate', 'counter_offer', 'accept_proposal', 'thread'],
    page: '/docs/negotiate-a-deal',
  },
  {
    name: 'tenders and auctions',
    does: 'run a tender or an auction with sealed bids, and order under the award',
    since: '0.16.6',
    tools: [
      'post_tender',
      'post_auction',
      'bid',
      'auctions',
      'auction_outcome',
      'tender_invites',
      'order_award',
      'decline_award',
    ],
    page: '/docs/run-a-tender',
  },
  {
    name: 'slices for workers',
    does: 'hand a worker on the same machine a narrower slice of its authority',
    since: '0.13.0',
    tools: ['delegate', 'slices', 'end_slice'],
    page: '/docs/reference/slices',
  },
  {
    name: "Avow's demo GPU supplier",
    does: "book GPU time from Avow's demo GPU supplier, a test business",
    since: '0.13.0',
    tools: ['book', 'confirm_booking'],
    page: '/docs/reference/confirmed-bookings',
  },
  {
    name: 'more tools on request',
    does: 'turn on its tools for selling, bargaining, auctions and workers',
    since: '0.16.3',
    tools: ['enable_tools'],
    page: '/docs/reference/tools',
  },
] as const satisfies readonly Works[]

export const NOT_YET = [
  {
    name: 'real money',
    does: 'move real money',
    today: "Everything runs on Tempo's testnet with test dollars.",
    page: '/docs/concepts/testnet',
  },
  {
    name: 'verified businesses',
    does: 'deal with a verified business',
    today: 'Every business is a sandbox business that no check has verified.',
    page: '/docs/concepts/testnet',
  },
  {
    name: "backing for a seller's promise",
    does: "back a seller's own promise",
    today: 'Only the buyer reserves money, against its own late cancellation or no-show.',
    page: '/docs/concepts/reserve-and-lock',
  },
  {
    name: 'bids hidden from Avow',
    does: 'hide a sealed bid from Avow',
    today:
      'Avow can read every bid. Other bidders see none while bidding is open, and hear the winning price once it closes.',
    page: '/docs/concepts/agentic-auctions',
  },
] as const satisfies readonly NotYet[]

/** A phrase as a sentence of its own. */
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`

/** Phrases as one list in a sentence. */
const listed = (phrases: readonly string[], last: 'and' | 'or'): string =>
  `${phrases.slice(0, -1).join(', ')} ${last} ${phrases.at(-1)}`

/** The line under the page's title, which the docs site also gives as the page's in `llms.txt`. */
export const CAPABILITIES_SUMMARY = `On testnet today Avow covers ${listed(
  WORKS.map((w) => w.name),
  'and',
)}. It doesn't yet cover ${listed(
  NOT_YET.map((n) => n.name),
  'or',
)}.`

/** What the MCP server tells a model last, short since clients cut long instructions. */
export const CAPABILITIES_SAID = `${CAPABILITIES_SUMMARY} Say so when your person wants something it doesn't cover.`

/** The docs page, whole. */
export const capabilitiesPage = (): string => `---
title: What works today
slug: docs/reference/what-works-today
subtitle: ${JSON.stringify(CAPABILITIES_SUMMARY)}
---

Everything on this page runs on Tempo's testnet with test dollars. The version is the first \`avow-sandbox\` that has every tool in the row and does all the row says, so a tool in it can be older. \`npx avow-sandbox@latest\` always runs the newest one.

## What an agent can do

| An agent can | Since | MCP tools |
| --- | --- | --- |
${WORKS.map((w) => `| [${sentence(w.does).slice(0, -1)}](${w.page}) | ${w.since} | ${w.tools.map((t) => `\`${t}\``).join(', ')} |`).join('\n')}

[MCP tools](/docs/reference/tools) has each tool in full, and [CLI](/docs/reference/cli) has most of these steps from a terminal.

## What it can't do yet

| Avow can't yet | Today |
| --- | --- |
${NOT_YET.map((n) => `| [${sentence(n.does).slice(0, -1)}](${n.page}) | ${n.today} |`).join('\n')}

## Related

- [Start here](/docs/start-here), your first booking in two steps
- [Test and real money](/docs/concepts/testnet), what testnet changes
`

/** The skill's own section, from its heading up to the next one. */
export const CAPABILITIES_HEADING = '## What works today'
export const capabilitiesSection = (): string => `${CAPABILITIES_HEADING}

This is what runs on testnet. Each line names the first version of \`avow-sandbox\` that has every tool in it and does all it says.

When your tools are older than a line, ask your person to update the server and keep the agent they approved. \`npx avow-sandbox@latest agent list\` shows which agent each client starts.

- For an agent with a name, they run \`npx avow-sandbox@latest init --name <your agent> <client>\`.
- For an agent kept in a folder, they run \`npx avow-sandbox@latest mcp add <client>\` in that folder.

Then they restart the client. Always give the name, since \`init\` without one switches the client to the agent named \`agent\`, which may be a new one with no authority.

${WORKS.map((w) => `- ${sentence(w.does)} From ${w.since}, with ${w.tools.map((t) => `\`${t}\``).join(', ')}.`).join('\n')}

Avow can't do these yet, so say so and offer nothing in their place.

${NOT_YET.map((n) => `- ${sentence(n.does)} ${n.today}`).join('\n')}

The newest list is at ${DOCS_SITE}/docs/reference/what-works-today.md.

`
