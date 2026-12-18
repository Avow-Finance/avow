import { NO_SETUP_CEILINGS, parseTestSellers, THREAD_SECONDS } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { WANT_CHECKS_MAX } from '../../sandbox/want.js'
import {
  argumentsProblem,
  commandProblem,
  fillPlaceholders,
  pageCommands,
  pastTimes,
  placeholdersIn,
  shellWords,
} from './commands.js'
import { fillTemplate, readTemplate } from './facts.js'
import { liveResolve, offlineResolve, type Published } from './live-facts.js'
import { outputProblems, readMarks, unmarkedGuides } from './marks.js'
import { parsePage, problemLine } from './pages.js'
import { checkSnippets } from './snippets.js'
import { namedArguments, toolCallProblem, toolProblems } from './tools.js'

/**
 * The docs check itself, on pages written here, so each way a page can drift is shown to fail
 * with the page and the line, and a page that says what the product does is shown to pass.
 */

const page = (text: string, path = 'guide.mdx') => parsePage(path, text)
const said = (problems: { page: string; line: number; problem: string }[]) =>
  problems.map(problemLine)

/** One test seller as a sandbox publishes it, with the H100 hour the guides buy. */
const published: Published = (() => {
  const sellers = parseTestSellers([
    {
      businessId: `sandbox-${'c0'.repeat(20)}`,
      name: 'Tinderbrook Compute (test business)',
      offers: [
        {
          item: {
            name: 'Test H100 hour',
            summary: 'A test hour of one H100. Nothing is delivered.',
          },
          currency: 'USD',
          unitPrice: '2200000',
          rules: {
            evidence: 'None. This is a test item and nothing is delivered.',
            leadTime: '3600',
            maxPerBooking: 192,
            dailyCapacity: 10,
            freeCancelWindow: '900',
            lateCancellationBps: 2000,
            noShowBps: 5000,
            payment: { route: 'invoice', dueAfterDelivery: '604800' },
          },
          negotiation: { open: ['unitPrice'], leadTime: null },
          supplier: `sandbox-${'c0'.repeat(20)}`,
        },
      ],
    },
  ])
  if (!sellers.ok) throw new Error(`The test seller here doesn't read: ${sellers.reason}`)
  return {
    sellers: sellers.value,
    ceilings: { ...NO_SETUP_CEILINGS, capPerCommitment: 3_000_000_000n },
  }
})()

describe('reading a page', () => {
  it('puts each mark on the block after it, across a blank line, with its line', () => {
    const read = page(
      [
        'A paragraph.',
        '',
        '{/* docs-check: says "one" */}',
        '{/* docs-check: run buy.want */}',
        '',
        'The marked paragraph',
        'on two lines.',
        '',
        '  {/* docs-check: tool want */}',
        '  ```json',
        '  { "what": "x" }',
        '  ```',
      ].join('\n'),
    )
    expect(read.problems).toEqual([])
    expect(read.blocks.map((b) => [b.kind, b.line, b.lines, b.marks.map((m) => m.kind)])).toEqual([
      ['prose', 1, ['A paragraph.'], []],
      ['prose', 6, ['The marked paragraph', 'on two lines.'], ['says', 'run']],
      // A block inside a tab is read without the tab's indent.
      ['code', 11, ['{ "what": "x" }'], ['tool']],
    ])
    expect(read.blocks[2]?.lang).toBe('json')
  })

  it('says so when a comment that starts docs-check reads as no mark, or marks nothing', () => {
    const read = page(
      ['{/* docs-check: runs buy.want */}', 'Text.', '', '{/* docs-check: hypothetical */}'].join(
        '\n',
      ),
    )
    expect(said(read.problems)).toEqual([
      expect.stringMatching(
        /^fern\/docs\/pages\/guide\.mdx:1 "docs-check: runs buy\.want" is no mark/,
      ),
      'fern/docs/pages/guide.mdx:4 This mark has no block after it.',
    ])
  })
})

describe('a figure a page states', () => {
  it('is written from the constant, in the way the mark names', () => {
    const fill = (template: string) => {
      const filled = fillTemplate(template, offlineResolve)
      return 'error' in filled ? filled.error : filled.said
    }
    expect(fill('lasts <<spec.THREAD_SECONDS as minutes>> minutes')).toBe(
      `lasts ${THREAD_SECONDS / 60n} minutes`,
    )
    expect(fill('up to <<sdk.WANT_CHECKS_MAX as word>>')).toBe('up to ten')
    expect(WANT_CHECKS_MAX).toBe(10)
    expect(fill('at <<sdk.WANT_OPENING_BPS as percent>>')).toBe('at 80%')
    expect(fill('<<spec.CONTEST_TEXT_MAX_BYTES>> bytes')).toBe('4,000 bytes')
    expect(fill('<<sdk.LOOP_RESERVE as dollars>>')).toBe('$10')
    expect(fill('<<spec.NO_SUCH_CONSTANT>>')).toBe('Nothing is named spec.NO_SUCH_CONSTANT')
    expect(fill('<<spec.THREAD_SECONDS as fortnights>>')).toMatch(/is written as fortnights/)
    // Seconds that aren't whole minutes can't be said in minutes.
    expect(fill('<<spec.DEFAULT_CLOCK_MARGIN as minutes>>')).toMatch(
      /isn't a whole number of minutes/,
    )
  })

  it('holds a figure only testnet knows to its shape in ordinary CI, and to its value live', () => {
    const template =
      'listed at <<live.price(Tinderbrook Compute; Test H100 hour) as usd>> a unit, <<live.total(Tinderbrook Compute; Test H100 hour; 24) as usd>> for 24'
    const offline = fillTemplate(template, offlineResolve)
    if ('error' in offline) throw new Error(offline.error)
    expect(offline.exact).toBe(false)
    expect(offline.pattern.test('It is listed at $9.99 a unit, $1,000 for 24.')).toBe(true)
    expect(offline.pattern.test('It is listed at a price a unit, $1,000 for 24.')).toBe(false)

    const live = fillTemplate(template, liveResolve(published))
    if ('error' in live) throw new Error(live.error)
    expect(live.said).toBe('listed at $2.20 a unit, $52.80 for 24')
    expect(live.pattern.test('It is listed at $2.20 a unit, $52.80 for 24.')).toBe(true)
    // Another figure that only starts or ends the same never passes for it.
    expect(live.pattern.test('It is listed at $2.20 a unit, $52.80 for 240.')).toBe(false)
    expect(live.pattern.test('It is listed at $2.25 a unit, $52.80 for 24.')).toBe(false)
  })

  it('reads charges, reserves, the opening and a ceiling from what testnet publishes', () => {
    const fill = (hole: string) => {
      const filled = fillTemplate(`<<${hole}>>`, liveResolve(published))
      return 'error' in filled ? filled.error : filled.said
    }
    const offer = 'Tinderbrook Compute; Test H100 hour'
    expect(fill(`live.reserve(${offer}; 24) as usd`)).toBe('$26.40')
    expect(fill(`live.late(${offer}; 24) as usd`)).toBe('$10.56')
    expect(fill(`live.noShowBps(${offer}) as percent`)).toBe('50%')
    expect(fill(`live.freeCancel(${offer}) as minutes`)).toBe('15')
    expect(fill(`live.openingUnit(${offer}) as usd`)).toBe('$1.76')
    expect(fill(`live.openingTotal(${offer}; 192) as usd`)).toBe('$337.92')
    expect(fill(`live.price(${offer}) as cents`)).toBe('$2.20')
    expect(fill('live.ceiling(capPerCommitment) as usd')).toBe('$3,000')
    expect(fill('live.ceiling(capOpenReserves) as usd')).toBe(
      'Testnet sets no ceiling on capOpenReserves',
    )
    expect(fill('live.price(Nobody; Test H100 hour) as usd')).toMatch(/lists 0 test sellers/)
    expect(fill('live.price(Tinderbrook Compute; Test ping) as usd')).toMatch(
      /lists no service named/,
    )
  })

  it('refuses a live figure nothing reads, or with the wrong arguments, before any run', () => {
    const wrong = (template: string) => {
      const filled = fillTemplate(template, offlineResolve)
      return 'error' in filled ? filled.error : null
    }
    expect(wrong('<<live.weather(Tokyo) as usd>>')).toBe('Nothing is named live.weather')
    expect(wrong('<<live.price(Tinderbrook Compute) as usd>>')).toMatch(
      /takes 2 arguments, and 1 are given/,
    )
    expect(readTemplate('a << b')).toEqual({ error: 'A hole opens with << and closes with >>' })
  })
})

describe("a page's marks", () => {
  const guide = (paragraph: string) =>
    page(
      [
        '{/* docs-check: says "A thread lasts <<spec.THREAD_SECONDS as minutes>> minutes" */}',
        '',
        paragraph,
        '',
        '{/* docs-check: run buy.want */}',
        '```bash',
        'npx avow-sandbox want --what "H100 hour" --quantity 24 --by <time with its offset> --max-total 60',
        '```',
        '',
        '{/* docs-check: prints buy.want "<<live.reserve(Tinderbrook Compute; Test H100 hour; 24) as usd>> reserved" */}',
        '',
        'It ends with "\\$26.40 reserved".',
      ].join('\n'),
      'buy-something.mdx',
    )

  it('pass when the page says what the constants and testnet say', () => {
    const read = readMarks(
      [guide('A thread lasts 30 minutes and holds six proposals.')],
      liveResolve(published),
    )
    expect(said(read.problems)).toEqual([])
    expect(read.runs.map((r) => [r.step, r.command.line, r.command.words[0]])).toEqual([
      ['buy.want', 7, 'want'],
    ])
    expect(read.outputs.map((o) => [o.step, o.line])).toEqual([['buy.want', 10]])
  })

  it('fail with the page and line when the page states another figure than the constant', () => {
    const read = readMarks(
      [guide('A thread lasts 45 minutes and holds six proposals.')],
      offlineResolve,
    )
    expect(said(read.problems)).toEqual([
      'fern/docs/pages/buy-something.mdx:1 The page has to say "A thread lasts 30 minutes" here, and doesn\'t',
    ])
  })

  it('fail when the constant moves and the page stays', () => {
    const moved = readMarks([guide('A thread lasts 30 minutes.')], (hole) =>
      hole.name === 'spec.THREAD_SECONDS' ? 45n * 60n : offlineResolve(hole),
    )
    expect(said(moved.problems)).toEqual([
      'fern/docs/pages/buy-something.mdx:1 The page has to say "A thread lasts 45 minutes" here, and doesn\'t',
    ])
  })

  it('fail when testnet publishes another price than the page states', () => {
    const [seller] = published.sellers
    const [offer] = seller?.offers ?? []
    if (!seller || !offer) throw new Error('The test seller here has no offer')
    const dearer: Published = {
      ...published,
      sellers: [{ ...seller, offers: [{ ...offer, unitPrice: 2_500_000n }] }],
    }
    const read = readMarks([guide('A thread lasts 30 minutes.')], liveResolve(dearer))
    expect(said(read.problems)).toEqual([
      'fern/docs/pages/buy-something.mdx:10 The page has to say "$30 reserved" here, and doesn\'t',
    ])
  })

  it('fail for a step nothing runs, a run mark on no one command and output of a step no page runs', () => {
    const read = readMarks(
      [
        page(
          [
            '{/* docs-check: run buy.wants */}',
            '```bash',
            'npx avow-sandbox top-up',
            '```',
            '',
            '{/* docs-check: run top-up */}',
            '```bash',
            'npx avow-sandbox top-up',
            'npx avow-sandbox test-sellers',
            '```',
            '',
            '{/* docs-check: prints verify "holds" */}',
            '',
            'The lock holds the reserve.',
          ].join('\n'),
        ),
      ],
      offlineResolve,
    )
    expect(said(read.problems)).toEqual([
      'fern/docs/pages/guide.mdx:1 The live tier runs no step named buy.wants',
      'fern/docs/pages/guide.mdx:6 A run mark describes one command line, and its block has 2',
      'fern/docs/pages/guide.mdx:12 This says what verify prints, and no page marks a command to run as verify',
    ])
  })

  it("hold what a page says a step prints to the step's output, with the page and line", () => {
    const resolve = liveResolve(published)
    const { outputs } = readMarks([guide('A thread lasts 30 minutes.')], resolve)
    const printed = (text: string) => new Map([['buy.want' as const, [text]]])
    expect(
      outputProblems(
        outputs,
        printed('Booked with Tinderbrook Compute.\n$26.40   reserved.'),
        resolve,
      ),
    ).toEqual([])
    expect(said(outputProblems(outputs, printed('Booked. $126.40 reserved.'), resolve))).toEqual([
      'fern/docs/pages/buy-something.mdx:10 The page says buy.want prints "$26.40 reserved", and on testnet it didn\'t',
    ])
    // A step that didn't run is said on its command's line, and not again here.
    expect(outputProblems(outputs, new Map(), resolve)).toEqual([])
  })

  it('lists the guides that mark nothing, and never fails for them', () => {
    const unmarked = unmarkedGuides([
      guide('A thread lasts 30 minutes.'),
      page('No marks.', 'cli.mdx'),
    ])
    expect(unmarked).toContain('cli.mdx')
    expect(unmarked).not.toContain('buy-something.mdx')
  })
})

describe('a command line a page shows', () => {
  it('is split as a shell splits it, with a placeholder as one word', () => {
    expect(shellWords(' want --what "H100 hour" --by <time with its offset> | tee out')).toEqual([
      'want',
      '--what',
      'H100 hour',
      '--by',
      '<time with its offset>',
    ])
    expect(shellWords(" verify '<link>' --payee <your payout address> # check it")).toEqual([
      'verify',
      '<link>',
      '--payee',
      '<your payout address>',
    ])
    expect(placeholdersIn(['--invite', '<seller-one-id>,<tinderbrook-id>', '0x4b07...c1'])).toEqual(
      ['<seller-one-id>', '<tinderbrook-id>', '0x4b07...c1'],
    )
    expect(fillPlaceholders(['--invite', '<a>,<b>'], (p) => p.slice(1, -1).toUpperCase())).toEqual([
      '--invite',
      'A,B',
    ])
  })

  it("is read by its own command's reader", () => {
    expect(
      argumentsProblem([
        'want',
        '--what',
        'H100 hour',
        '--quantity',
        '24',
        '--by',
        '2026-01-01T00:00:00Z',
        '--max-total',
        '60',
      ]),
    ).toBeNull()
    expect(argumentsProblem(['want', '--what', 'H100 hour', '--amount', '24'])).toBe(
      "want doesn't take --amount",
    )
    expect(
      argumentsProblem([
        'tender',
        '--item',
        'x',
        '--quantity',
        '0',
        '--deliver-in-hours',
        '24',
        '--invite',
        'a',
      ]),
    ).toBe('--quantity takes a whole number')
    expect(argumentsProblem(['offer', 'serach', '--budget', '10'])).toMatch(/^offer takes publish/)
    expect(argumentsProblem(['connect', '--then', 'verify'])).toMatch(/carries on only into/)
    expect(
      argumentsProblem(['set-up', '--proposal', 'file.json', '--then', 'loop', '--reserve', 'x']),
    ).toMatch(/reserve/)
    expect(argumentsProblem(['mcp', 'add', 'emacs'])).toMatch(/^mcp add takes/)
    expect(argumentsProblem(['mcp', 'add', 'cursor', '--tools', 'selling,flying'])).toBe(
      "There's no tool set named flying",
    )
    expect(argumentsProblem(['bogus'])).toBe('avow-sandbox has no command bogus')
    expect(argumentsProblem(['--scripted'])).toBeNull()
  })

  it('is read whole in a shell block, may only name a command in a sentence, and is found among other text', () => {
    const read = page(
      [
        '```bash',
        'npx avow-sandbox@latest tender <digest> --order',
        'npx avow-sandbox bid 0x4b07...c1 --prize 35',
        'npx avow-sandbox offer publish --name "Transcript" \\',
        '  --price 50 --colour blue',
        '```',
        '',
        'Run `npx avow-sandbox offer search` with a budget, or `avow-sandbox offer search --budjet 5`, or `npx avow-sandbox <command>`.',
        '',
        '```txt',
        'Set up with npx avow-sandbox set-up --proposal <file> in this folder, or avow-sandbox frobnicate now.',
        '```',
      ].join('\n'),
    )
    const found = pageCommands(read).map((c) => [c.from, c.line, commandProblem(c)])
    expect(found).toEqual([
      ['block', 2, null],
      ['block', 3, "bid doesn't take --prize"],
      ['block', 4, "offer publish doesn't take --colour"],
      ['span', 8, null],
      ['span', 8, "offer search doesn't take --budjet"],
      ['span', 8, null],
      ['text', 11, null],
      ['text', 11, 'avow-sandbox has no command frobnicate'],
    ])
  })

  it('names the times it gives that have passed', () => {
    const words = ['want', '--by', '2026-12-11T17:00:00+09:00', '--max-total', '400']
    expect(pastTimes(words, BigInt(Date.parse('2026-12-11T07:59:59Z') / 1000))).toEqual([])
    expect(pastTimes(words, BigInt(Date.parse('2026-12-11T08:00:00Z') / 1000))).toEqual([
      '2026-12-11T17:00:00+09:00',
    ])
  })
})

describe('the MCP tools a page names', () => {
  it('are held to the tools the server lists and the arguments each takes', () => {
    expect(
      namedArguments(
        'It calls `want` with `wait_seconds`, then `verify` with the link and `payee`.',
      ),
    ).toEqual([
      { tool: 'want', argument: 'wait_seconds' },
      { tool: 'verify', argument: 'payee' },
    ])
    const read = page(
      [
        'Your agent calls `want` with `wait_seconds` and `max_totle`, or the `wants` tool.',
        '',
        '{/* docs-check: tool want */}',
        '```json',
        '{ "what": "H100 hour", "quantity": "24", "deliver_by": "2026-12-21T17:00:00+09:00", "max_total": 60 }',
        '```',
      ].join('\n'),
    )
    expect(said(toolProblems(read))).toEqual([
      'fern/docs/pages/guide.mdx:1 The server lists no tool wants',
      'fern/docs/pages/guide.mdx:1 The want tool takes no argument max_totle',
      'fern/docs/pages/guide.mdx:3 The call.quantity is a string, and the tool takes integer (want)',
    ])
  })

  it('read a marked block against the whole schema', () => {
    expect(
      toolCallProblem(
        'want',
        '{ "what": "H100 hour", "quantity": 24, "deliver_by": "2026-12-21T17:00:00+09:00", "max_total": 60 }',
      ),
    ).toBeNull()
    expect(toolCallProblem('want', '{ "what": "H100 hour", "amount": 24 }')).toBe(
      'The call.amount is no argument of the tool (want)',
    )
    expect(toolCallProblem('want', '{ what }')).toMatch(/isn't JSON/)
    expect(toolCallProblem('wants', '{}')).toBe('The server lists no tool wants')
  })
})

describe('the TypeScript a page shows', () => {
  it('type-checks against the built packages, block by block, as a reader follows the page', () => {
    const read = page(
      [
        '```ts',
        "import { dollars } from '@avow-finance/spec'",
        "import { sandboxServices } from '@avow-finance/sdk'",
        '',
        'const services = await sandboxServices()',
        "const outcome = await services.want({ what: 'H100 hour', quantity: 24, deliverBy: 1n, maxTotal: dollars(60) })",
        '```',
        '',
        'Later on the page.',
        '',
        '```ts',
        'console.log(outcome.kind, orderId)',
        "await services.wants({ what: 'x' })",
        'const again = await sandboxAuctions()',
        '```',
      ].join('\n'),
    )
    const checked = checkSnippets([read])
    expect(said(checked.problems)).toEqual([
      expect.stringMatching(
        /^fern\/docs\/pages\/guide\.mdx:13 The code doesn't type-check: Property 'wants' does not exist/,
      ),
      'fern/docs/pages/guide.mdx:14 The code uses sandboxAuctions without importing it from @avow-finance/sdk',
    ])
    // A name the reader brings is taken on trust and said, and one an earlier block declares isn't.
    expect(said(checked.trusted)).toEqual([
      'fern/docs/pages/guide.mdx:12 orderId is declared nowhere on the page',
    ])
  }, 120_000)
})
