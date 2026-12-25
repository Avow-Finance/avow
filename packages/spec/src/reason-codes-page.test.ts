import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  REASON_AREAS,
  REASON_GUIDE,
  REFUSAL_CODES_URL,
  type ReasonArea,
  reasonAnchor,
  reasonUrl,
  refusalNextStep,
} from './reason-guide.js'
import { REASON_CODES, type ReasonCode } from './reasons.js'

/**
 * Holds the docs' refusal code reference to `REASON_GUIDE`, so the page lists every code under its
 * area with what happened and what to do exactly as the guide gives them, and lists no code the
 * spec lacks. It also holds the guide itself to the rules its lines are written by.
 */

const FILE = join(import.meta.dirname, '../../../fern/docs/pages/refusal-codes.mdx')
const DOCS = join(import.meta.dirname, '../../../fern/docs.yml')

const codes = Object.keys(REASON_CODES) as ReasonCode[]

/** One row of the table a new developer reads first: what they see, what happened and what to do. */
type FirstMet = ReasonCode | { sees: string; happened: string; next: string }

/**
 * What a new developer meets first, in the order they tend to meet it. A code's row takes its two
 * lines from the guide, and the rows that aren't Avow's codes carry their own.
 */
const FIRST_MET: readonly FirstMet[] = [
  {
    sees: '`npm error code ETARGET` right after a release',
    happened:
      "This comes from npm and is no Avow code. A new version was published minutes ago, and npm isn't serving every package of it to you yet.",
    next: 'Wait a few minutes and run the same command again. Nothing was set up or changed.',
  },
  {
    sees: "Your agent's client fails with an expired login or a 401",
    happened:
      'The client itself, such as Claude Code or Codex, is signed out. It made no call to Avow.',
    next: 'Your person signs in to the client again and repeats the request in the same folder. A setup the agent started stays in `.avow` for 30 minutes, and the agent carries it on.',
  },
  {
    sees: "Avow's tools don't appear in the client",
    happened:
      "The client hasn't loaded the MCP server yet, or the tool is in a set the server doesn't list in this folder.",
    next: "Your person restarts the client. For a tool in another set, call `enable_tools` with the set's name. Until then, run the same step with `npx avow-sandbox` in the agent's folder.",
  },
  'sandbox.pool_empty',
  'sandbox.limit_reached',
  'sandbox.faucet_fees_low',
  {
    sees: 'Every tool that commits refuses',
    happened: 'Nobody has approved the agent yet, so it holds no authority.',
    next: 'Send your person the link and the pairing code, then call `setup_status` or `status` with `wait_seconds` and wait.',
  },
  {
    sees: 'The setup link lapsed',
    happened:
      'A setup link is good for 30 minutes, and nobody approved in that time. Nothing was set up.',
    next: 'Start the setup again and send your person the new link.',
  },
  'setup.over_ceiling',
  'setup.booking_lapsed',
  {
    sees: 'The business is out of test dollars',
    happened:
      "The business's account holds too few test dollars to fund a reserve. A top-up changes no mandate and no limit.",
    next: 'Call `top_up`, run `npx avow-sandbox top-up` or add test dollars in the console. A business gets one top-up a day, whichever way it asks.',
  },
  'request.signer_unknown',
  {
    sees: '`want` answers `needs_approval`',
    happened:
      'The mandate refuses the best fit, and the answer lists every change that would let it through. Nothing was booked and nothing was asked.',
    next: "Pass the arguments it gives to `request_change` and tell your person. The business's administrator approves with the passkey, and the agent books once `request_status` says the request is active. When it gives a page in the console instead, the administrator makes the changes there.",
  },
  {
    sees: '`want` answers `refused` with `oneBooking`',
    happened:
      "The person approved one booking, and this is another. The agent's key can hold money for that one only.",
    next: "Tell your person to connect a new agent to the business and approve it. Don't call `request_change`, since no change to this agent helps.",
  },
  'mandate.supplier_not_allowed',
  'mandate.over_commitment_cap',
  'mandate.over_open_reserves_cap',
  'mandate.over_price_limit',
  'approval.human_required',
  'keychain.over_daily_limit',
  'keychain.over_one_time_limit',
  'approval_request.already_waiting',
  'approval_request.expired',
  'supplier.not_authorized',
  'seller_mandate.missing',
  'capacity.exhausted',
]

/** A row of the first table, with a code linked to its own entry further down. */
function firstMetRow(row: FirstMet): string {
  if (typeof row !== 'string') return `| ${row.sees} | ${row.happened} | ${row.next} |`
  const { happened, next } = REASON_GUIDE[row]
  return `| [\`${row}\`](#${reasonAnchor(row)}) | ${happened} | ${next} |`
}

/** The page, written from `REASON_GUIDE`: the first table, then every code under its area. */
function page(): string {
  const lines = [
    '---',
    'title: Refusal codes',
    'slug: docs/reference/refusal-codes',
    'subtitle: Every reason code Avow and the verifier answer with, grouped by area, each with what happened and what to do next.',
    'max-toc-depth: 2',
    '---',
    '',
    "Every decision Avow makes and every refusal a verifier returns carries one of these codes. A code is a stable string a machine acts on. Each one below says what happened and what to do next, and names the person when the next step is theirs. No refusal is a reason to split a booking or to send the same thing again to get past a limit. Some commands and the selling agent's listener report codes of their own, such as `listen.*` and `delivery.*`, which this page doesn't list.",
    '',
    "The MCP server and `avow-sandbox` add the same next step to a refusal they report, with a link to the code's entry here. The entries are written from `REASON_GUIDE` in `@avow-finance/spec`, and a test fails when the two differ. A relay's refusals to pay an agent's network fee have a page of their own, [Relay refusals](/docs/reference/relay-refusals).",
    '',
    '## Start here',
    '',
    'These are the refusals and errors a new developer meets first.',
    '',
    '| You see | What happened | What to do |',
    '| --- | --- | --- |',
    ...FIRST_MET.map(firstMetRow),
  ]
  // Within an area the codes keep the guide's own order, which reads from the first one met on.
  const guided = Object.keys(REASON_GUIDE) as ReasonCode[]
  for (const [area, title] of Object.entries(REASON_AREAS)) {
    lines.push('', `## ${title}`)
    for (const code of guided) {
      const guide = REASON_GUIDE[code]
      if (guide.area !== area) continue
      lines.push(
        '',
        `### \`${code}\``,
        '',
        `**What happened.** ${guide.happened}`,
        '',
        `**What to do.** ${guide.next}`,
      )
    }
  }
  return `${lines.join('\n')}\n`
}

describe('the guide to the reason codes', () => {
  it('holds what happened and what to do for every reason code, and for no other', () => {
    const missing = codes.filter((code) => !Object.hasOwn(REASON_GUIDE, code))
    const unknown = Object.keys(REASON_GUIDE).filter((code) => !Object.hasOwn(REASON_CODES, code))
    expect({ missing, unknown }).toEqual({ missing: [], unknown: [] })
    const blank = codes.filter((code) => {
      const { happened, next } = REASON_GUIDE[code]
      return happened.trim() === '' || next.trim() === ''
    })
    expect(blank).toEqual([])
  })

  it('puts every code in an area the page shows', () => {
    const areas = Object.keys(REASON_AREAS)
    expect(codes.filter((code) => !areas.includes(REASON_GUIDE[code].area))).toEqual([])
    const used = new Set<ReasonArea>(codes.map((code) => REASON_GUIDE[code].area))
    expect(areas.filter((area) => !used.has(area as ReasonArea))).toEqual([])
  })

  it('writes each line as one line of whole sentences that MDX reads as plain text', () => {
    const texts = [
      ...codes.flatMap((code) => [REASON_GUIDE[code].happened, REASON_GUIDE[code].next]),
      ...FIRST_MET.flatMap((row) =>
        typeof row === 'string' ? [] : [row.sees, row.happened, row.next],
      ),
    ]
    // A line break would split an entry, and these characters mean something to MDX or a table.
    expect(texts.filter((text) => /[\n|${}<>]/.test(text))).toEqual([])
    const lines = codes.flatMap((code) => [REASON_GUIDE[code].happened, REASON_GUIDE[code].next])
    expect(lines.filter((line) => !line.endsWith('.'))).toEqual([])
  })

  it('keeps to the words Avow uses, in the guide and in the rows that are no code', () => {
    const lines = [
      ...codes.flatMap((code) => [REASON_GUIDE[code].happened, REASON_GUIDE[code].next]),
      ...FIRST_MET.flatMap((row) =>
        typeof row === 'string' ? [] : [row.sees, row.happened, row.next],
      ),
    ]
    const banned = /\b(bond|coverage|premium|claim|guarantee)|\u2014|\bverified\b/i
    expect(lines.filter((line) => banned.test(line))).toEqual([])
    expect(FIRST_MET.filter((row) => typeof row !== 'string').length).toBeGreaterThanOrEqual(6)
  })

  it('never tells anyone to split a booking or to try again to get past a limit', () => {
    const steps = codes.map((code) => REASON_GUIDE[code].next)
    // The only mention of splitting is the one that rules it out.
    const splits = steps.filter((step) => /\bsplit/i.test(step))
    expect(
      splits.filter((step) => !/Never split a booking to fit under a limit\./.test(step)),
    ).toEqual([])
    expect(
      steps.filter((step) => /\b(retry|work around|get around|get past)\b/i.test(step)),
    ).toEqual([])
    const rows = FIRST_MET.flatMap((row) => (typeof row === 'string' ? [] : [row.next]))
    expect(
      rows.filter((step) => /\b(split|retry|work around|get around|get past)/i.test(step)),
    ).toEqual([])
  })

  it('says for every limit exactly how it lifts, and by whom', () => {
    // How each limit lets a booking through: by waiting, by a request the administrator approves,
    // or only by the administrator in the console. A new limit's code needs a line here.
    const LIFTS: Partial<Record<ReasonCode, RegExp>> = {
      'mandate.over_commitment_cap':
        /^Ask the business's administrator to raise that limit, with `request_change`/,
      'mandate.over_open_reserves_cap':
        /^Wait for held reserves to come back .* or ask the business's administrator to raise the limit with `request_change`\.$/,
      'mandate.over_price_period_limit':
        /^Wait until earlier commitments leave the period, .* or ask the business's administrator to raise the limit with `request_change`\.$/,
      // No request carries these, so only the administrator's own change in the console lifts them.
      'mandate.over_price_limit':
        /The business's administrator raises the price limit from the agent's page in the console, since `request_change` carries no field for it\./,
      'mandate.over_payment_limit':
        /The business's administrator changes the agent's limits from its page in the console, since no request lifts this one\./,
      // The keychain's limits sit on the chain, where no request and no approval from Avow reach.
      'keychain.over_daily_limit':
        /^Wait until the key's day starts again, .* The business's administrator sets a higher daily limit from the agent's page in the console, and no request lifts it\.$/,
      'keychain.over_one_time_limit':
        /^Waiting or sending it again changes nothing\. .* another booking takes new authority from the business's administrator\.$/,
    }
    const limits = codes.filter((code) => /^(mandate|keychain)\.over_/.test(code))
    expect(limits.sort()).toEqual(Object.keys(LIFTS).sort())
    expect(limits.filter((code) => !LIFTS[code]?.test(REASON_GUIDE[code].next))).toEqual([])
  })

  it('never promises a later end date for the same key', () => {
    // The keychain holds an agent's key to the end its first mandate set, so no mandate signed
    // later for that key ends later. Any line about a later end has to say it takes a new key.
    const later = /later end date|ends? later|lasts? (past|longer|until)|extend/i
    const steps = codes.map((code) => REASON_GUIDE[code].next)
    expect(steps.filter((step) => later.test(step) && !/new key/.test(step))).toEqual([])
    for (const code of ['mandate.expired', 'mandate.ends_before_window'] as const) {
      const { next } = REASON_GUIDE[code]
      expect(next).toMatch(/A mandate's end date never moves later for the same key/)
      expect(next).toMatch(/new key/)
      expect(next).toMatch(/business's administrator/)
      expect(next).not.toMatch(/in the console|`request_change`/)
    }
  })

  it('gives every code an anchor of its own, in the form the docs site gives a heading', () => {
    // The docs site drops what isn't a letter, a digit, a hyphen or an underscore from a heading.
    expect(codes.filter((code) => !/^[a-z0-9_]+(\.[a-z0-9_]+)?$/.test(code))).toEqual([])
    const anchors = codes.map(reasonAnchor)
    expect(new Set(anchors).size).toBe(codes.length)
    const headings = Object.values(REASON_AREAS).map((title) =>
      title
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, '')
        .replaceAll(' ', '-'),
    )
    expect(
      headings.filter((heading) => anchors.includes(heading) || heading === 'start-here'),
    ).toEqual([])
    expect(reasonUrl('mandate.over_price_limit')).toBe(
      `${REFUSAL_CODES_URL}#mandateover_price_limit`,
    )
  })

  it("adds the next step and the code's address to a refusal, and nothing to anything else", () => {
    expect(refusalNextStep('sandbox.faucet_fees_low')).toBe(
      `What to do next. Try again in a few minutes. The fees usually refill by themselves. More on sandbox.faucet_fees_low at ${REFUSAL_CODES_URL}#sandboxfaucet_fees_low`,
    )
    for (const code of codes) {
      if (code === 'approved') continue
      expect(refusalNextStep(code)).toContain(REASON_GUIDE[code].next)
      expect(refusalNextStep(code)).toContain(reasonUrl(code))
    }
    expect(refusalNextStep('approved')).toBeNull()
    expect(refusalNextStep('listen.not_seller')).toBeNull()
    expect(refusalNextStep('constructor')).toBeNull()
    expect(refusalNextStep(null)).toBeNull()
    expect(refusalNextStep(undefined)).toBeNull()
  })
})

describe('the refusal code reference', () => {
  it('lists every reason code under its area with its two lines, as REASON_GUIDE gives them', () => {
    // AVOW_WRITE_REASON_CODES=1 rewrites the page after a change to a reason code or its guide.
    if (process.env.AVOW_WRITE_REASON_CODES === '1') writeFileSync(FILE, page())
    expect(readFileSync(FILE, 'utf8')).toBe(page())
  })

  it('gives each code one heading, so each has one anchor', () => {
    const text = readFileSync(FILE, 'utf8')
    const headed = [...text.matchAll(/^### `([^`]+)`$/gm)].map((m) => m[1])
    expect([...headed].sort()).toEqual([...codes].sort())
  })

  it('links every code in the first table to an entry on the page', () => {
    const linked = FIRST_MET.filter((row): row is ReasonCode => typeof row === 'string')
    expect(linked.length).toBeGreaterThanOrEqual(15)
    expect(new Set(linked).size).toBe(linked.length)
    expect(linked.filter((code) => !Object.hasOwn(REASON_CODES, code))).toEqual([])
  })

  it('is listed on the docs site, at the address a refusal links to', () => {
    expect(readFileSync(DOCS, 'utf8')).toContain('path: ./docs/pages/refusal-codes.mdx')
    const [, host] = /- url: (\S+)/.exec(readFileSync(DOCS, 'utf8')) ?? []
    const [, slug] = /^slug: (\S+)$/m.exec(readFileSync(FILE, 'utf8')) ?? []
    expect(`https://${host}/${slug}`).toBe(REFUSAL_CODES_URL)
  })
})
