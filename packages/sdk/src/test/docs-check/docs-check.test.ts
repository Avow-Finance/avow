import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { THREAD_SECONDS } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { WANT_CHECKS_MAX } from '../../sandbox/want.js'
import {
  argumentsProblem,
  commandCoverage,
  commandProblem,
  fillPlaceholders,
  namedFlagProblem,
  namedFlags,
  pageCommands,
  READS_NOTHING,
  READS_ONE_ORDER,
  shellWords,
} from './commands.js'
import { constantNamed, fillTemplate, readTemplate } from './facts.js'
import { markProblems, unmarkedGuides } from './marks.js'
import {
  fernLeaves,
  fernStrip,
  guidesIn,
  leakedMarks,
  parsePage,
  problemLines as said,
} from './pages.js'
import { checkSnippets } from './snippets.js'
import { namedArguments, toolCallProblem, toolProblems, unreadNames } from './tools.js'

/**
 * The docs check itself, on pages written here, so each way a page can drift is shown to fail
 * with the page and the line, and a page that says what the product does is shown to pass.
 */

const page = (text: string, path = 'guide.mdx') => parsePage(path, text)

describe('reading a page', () => {
  it('puts each mark on the block after it, across a blank line, with its line', () => {
    const read = page(
      [
        'A paragraph.',
        '',
        '{/* docs-check: says "one" */}',
        '{/* docs-check: says "two" */}',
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
      ['prose', 6, ['The marked paragraph', 'on two lines.'], ['says', 'says']],
      // A block inside a tab is read without the tab's indent.
      ['code', 11, ['{ "what": "x" }'], ['tool']],
    ])
    expect(read.blocks[2]?.lang).toBe('json')
  })

  it('says so when a comment that starts docs-check reads as no mark, or marks nothing', () => {
    const read = page(
      ['{/* docs-check: run buy.want */}', 'Text.', '', '{/* docs-check: hypothetical */}'].join(
        '\n',
      ),
    )
    expect(said(read.problems)).toEqual([
      expect.stringMatching(
        /^fern\/docs\/pages\/guide\.mdx:1 "docs-check: run buy\.want" is no mark/,
      ),
      'fern/docs/pages/guide.mdx:4 This mark has no block after it.',
    ])
  })
})

describe('a figure a page states', () => {
  it('is written from the constant, in the way the mark names', () => {
    const fill = (template: string) => {
      const filled = fillTemplate(template, constantNamed)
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

  it('refuses a figure nothing here holds, and a hole that never closes', () => {
    const wrong = (template: string) => {
      const filled = fillTemplate(template, constantNamed)
      return 'error' in filled ? filled.error : null
    }
    expect(wrong('<<live.weather as usd>>')).toBe('Nothing is named live.weather')
    expect(wrong('<<live.price(Tinderbrook Compute) as usd>>')).toMatch(/isn't a fact's name/)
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
      ].join('\n'),
      'buy-something.mdx',
    )
  const problems = (paragraph: string, resolve = constantNamed) =>
    said(markProblems([guide(paragraph)], resolve))

  it('pass when the page says what the constant says', () => {
    expect(problems('A thread lasts 30 minutes and holds six proposals.')).toEqual([])
  })

  it('fail with the page and line when the page states another figure than the constant', () => {
    expect(problems('A thread lasts 45 minutes and holds six proposals.')).toEqual([
      'fern/docs/pages/buy-something.mdx:1 The page has to say "A thread lasts 30 minutes" here, and doesn\'t',
    ])
  })

  it('fail when the constant moves and the page stays', () => {
    const moved = (name: string) =>
      name === 'spec.THREAD_SECONDS' ? 45n * 60n : constantNamed(name)
    expect(problems('A thread lasts 30 minutes.', moved)).toEqual([
      'fern/docs/pages/buy-something.mdx:1 The page has to say "A thread lasts 45 minutes" here, and doesn\'t',
    ])
  })

  it('fail for a declaration put before anything but TypeScript', () => {
    const read = page('{/* docs-check: given "declare const a: string" */}\n\nA sentence.')
    expect(said(markProblems([read], constantNamed))).toEqual([
      'fern/docs/pages/guide.mdx:1 A given mark puts a declaration before a block of TypeScript',
    ])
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
    const want = [
      'want',
      '--what',
      'H100 hour',
      '--quantity',
      '192',
      '--by',
      '2026-01-01T00:00:00Z',
    ]
    expect(argumentsProblem([...want, '--max-total', '400', '--tender'])).toBeNull()
    expect(argumentsProblem([...want, '--max-total', '400', '--asked', '8 H100s'])).not.toBeNull()
    expect(argumentsProblem(['want', '--help'])).toBeNull()
    expect(argumentsProblem(['--version'])).toBeNull()
    expect(argumentsProblem(['wnat', '--help'])).toBe('avow-sandbox has no command wnat')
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
    expect(argumentsProblem(['mcp', 'add', 'emacs'])).toMatch(
      /^Use avow-sandbox mcp add with one of/,
    )
    expect(argumentsProblem(['mcp', 'add', 'cursor', '--tools', 'selling,flying'])).toMatch(
      /^There's no tool set named flying\./,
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
        'Run `npx avow-sandbox want --tender`, never `npx avow-sandbox want --tendre`.',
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
      ['span', 9, null],
      ['span', 9, "want doesn't take --tendre"],
      ['text', 12, null],
      ['text', 12, 'avow-sandbox has no command frobnicate'],
    ])
  })

  it('may name the agent it acts on first, and init and agent read what they take', () => {
    expect(argumentsProblem(['--agent', 'buyer', 'top-up'])).toBeNull()
    expect(argumentsProblem(['--dir', 'my-agent', 'loop'])).toBeNull()
    expect(argumentsProblem(['--agent', 'My Buyer', 'top-up'])).not.toBeNull()
    expect(argumentsProblem(['--agent', 'buyer', 'topup'])).toBe(
      'avow-sandbox has no command topup',
    )
    expect(argumentsProblem(['top-up', '--agent', 'buyer'])).toMatch(
      /^--agent goes before the command/,
    )
    expect(argumentsProblem(['--agent', 'buyer', 'init'])).toMatch(/^init takes the agent's name/)
    expect(argumentsProblem(['init', '--name', 'seller', 'claude-code'])).toBeNull()
    expect(argumentsProblem(['init', 'emacs'])).toMatch(/^There's no client named emacs/)
    expect(argumentsProblem(['init', '--nmae', 'seller'])).toBe("--nmae isn't an option here.")
    expect(argumentsProblem(['agent', 'use', 'buyer', 'claude-code'])).toBeNull()
    expect(argumentsProblem(['agent', 'switch', 'buyer'])).toMatch(/^agent takes list/)
    expect(argumentsProblem(['mcp', '--agent', 'buyer', '--dir', '.'])).toMatch(/not both\.$/)
    expect(argumentsProblem(['update', '--allow-older'])).toBeNull()
    expect(argumentsProblem(['update', '--allow-odler'])).toMatch(/^update takes nothing but/)
    expect(argumentsProblem(['remove'])).toBeNull()
    expect(argumentsProblem(['remove', 'claude-code'])).toBe('remove takes nothing after it.')
    const lines = pageCommands(
      page(
        [
          '```bash',
          'npx avow-sandbox --agent <name> <command>',
          'npx avow-sandbox --agent buyer verify <link> --paye <address>',
          '```',
        ].join('\n'),
      ),
    )
    expect(lines.map(commandProblem)).toEqual([
      null,
      'verify takes no --paye, and reads on past it',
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
    expect(
      namedArguments('`want` with `wait_seconds` answers `other_setup_open` for another setup.'),
    ).toEqual([{ tool: 'want', argument: 'wait_seconds' }])
    // Honest sentences whose names are answers and states, each listed where nothing reads it.
    for (const said of [
      '`want` with `wait_seconds` returns `needs_approval`.',
      'Call `want` with `wait_seconds` and it answers `needs_approval`.',
      '`want` with `what` and `max_total` can come back as `needs_approval`.',
      'The request sits in a state called `waiting_for_approval`.',
    ]) {
      expect(toolProblems(page(said)), said).toEqual([])
      expect(unreadNames(page(said)), said).toHaveLength(1)
    }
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
        '{ "what": "H100 hour", "quantity": 24, "deliver_by": "2026-12-21T17:00:00+09:00", "max_total": 60, "seller": "nobody named", "asked_in_words": "24 H100 hours" }',
      ),
    ).toBeNull()
    expect(toolCallProblem('want', '{ "what": "H100 hour", "amount": 24 }')).toBe(
      'The call.amount is no argument of the tool (want)',
    )
    // A date the reader fills in is read as a day still ahead, inside the time written round it.
    const by = (time: string) =>
      toolCallProblem(
        'want',
        `{ "what": "H100 hour", "quantity": 24, "deliver_by": "${time}", "max_total": 60, "seller": "nobody named", "asked_in_words": "24 H100 hours" }`,
      )
    expect(by("<Friday's date>T17:00:00+09:00")).toBeNull()
    expect(by("<Friday's date> at five")).toMatch(/^The want tool refuses the call/)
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

/**
 * What an independent review planted in the pages and saw pass. Each is named in its test, shown
 * to fail now, and where the check still can't tell, shown to be said in the run's output.
 */
describe('what a review planted and saw pass', () => {
  const CLI = join(import.meta.dirname, '../../../dist/node/cli.js')
  const problemsOf = (text: string) => pageCommands(page(text)).map(commandProblem)

  it('a mark spelt nearly right: doc-check, DOCS-CHECK, no colon, an HTML comment, words after it', () => {
    const read = page(
      [
        '{/* doc-check: run buy.want */}',
        '{/* DOCS-CHECK: run buy.want */}',
        '{/* docs-check run buy.want */}',
        '<!-- docs-check: run buy.want -->',
        '{/* docs-check: run buy.want */} and then some words',
        'A sentence about the docs-check marks.',
        '',
        '```bash',
        '# docs-check: a comment inside code is code',
        'npx avow-sandbox top-up',
        '```',
      ].join('\n'),
    )
    expect(read.problems.map((p) => p.line)).toEqual([1, 2, 3, 4, 5, 6])
    for (const problem of read.problems)
      expect(problem.problem).toMatch(/is no mark, so nothing reads it/)
    // None of them marked the block either.
    expect(read.blocks.flatMap((b) => b.marks)).toEqual([])
  })

  it('a flag mistyped in a prompt to paste or a block with no language: set-up --propsal <file>', () => {
    expect(
      problemsOf(
        [
          '```txt',
          'Set up with npx avow-sandbox set-up --propsal <file> in this folder, proposing a mandate.',
          'Or with npx avow-sandbox set-up --proposal <file> in this folder, which is right.',
          'Run npx avow-sandbox agent create <name> (or init --name <name>), then npx avow-sandbox --agent <name> loop.',
          '```',
          '',
          '```',
          'May I run npx avow-sandbox mcp add claude-code --tols all in /Users/you/my-agent?',
          '```',
        ].join('\n'),
      ),
    ).toEqual(['set-up takes no --propsal', null, null, null, 'mcp takes no --tols'])
  })

  it('a flag of another command in a table row: --budget in the want row, and --quantity in the order row beside --offer', () => {
    const read = page(
      [
        '| Command | What it does |',
        '| --- | --- |',
        '| `want` | Takes `--what <words>`, `--budget <dollars>` and `--max-total <dollars>` |',
        '| `order` | Takes `--offer <file>` and `--quantity`, or `--supplier <id>` |',
        '| `offer publish` | Takes `--name`, and `offer search --budget <dollars>` takes `--kind` |',
        '',
        'Run `npx avow-sandbox verify <link>` with `--payee <address>` or `--paye <address>`. Elsewhere `--scripted` stands alone.',
      ].join('\n'),
      'cli.mdx',
    )
    const named = namedFlags(read)
    expect(named.map((n) => [n.line, n.flag, n.commands, namedFlagProblem(n)])).toEqual([
      [3, '--what', ['want'], null],
      [3, '--budget', ['want'], 'want takes no --budget'],
      [3, '--max-total', ['want'], null],
      // Read beside the row's other flag, as the command reads it only with --offer.
      [4, '--offer', ['order'], null],
      [4, '--quantity', ['order'], null],
      [4, '--supplier', ['order'], null],
      [5, '--name', ['offer'], null],
      [5, '--kind', ['offer'], null],
      [7, '--payee', ['verify'], null],
      [7, '--paye', ['verify'], 'verify takes no --paye'],
      // A flag the line gives to no command is held to none, and the run lists it.
      [7, '--scripted', ['verify'], null],
    ])
    // A flag of another program, which the words before it name, is that program's.
    const node = namedFlags(
      page("Run `npx avow-sandbox loop`, or keep your own script going with Node's `--watch`."),
    )
    expect(node.map((n) => [n.flag, n.elsewhere, namedFlagProblem(n)])).toEqual([
      ['--watch', true, null],
    ])
    expect(
      namedFlags(page('The flag `--scripted` runs the same decisions every time.'))[0]?.commands,
    ).toEqual([])
  })

  it('tool want with quantity 0, deliver_by friday and max_total -5, each refused by the reader the server runs', () => {
    const call = (args: Record<string, unknown>) =>
      toolCallProblem(
        'want',
        JSON.stringify({
          what: 'H100 hour',
          quantity: 24,
          deliver_by: '2099-12-11T17:00:00+09:00',
          max_total: 60,
          seller: 'nobody named',
          asked_in_words: '24 H100 hours by Friday',
          ...args,
        }),
      )
    expect(call({})).toBeNull()
    expect(call({ quantity: 0 })).toMatch(/^The want tool refuses the call: /)
    expect(call({ deliver_by: 'friday' })).toMatch(/an exact time with its offset/)
    expect(call({ max_total: -5 })).toMatch(/^The want tool refuses the call: /)
    // The server needs the person's words, and holds the quantity to them.
    expect(call({ asked_in_words: undefined })).toMatch(/^The want tool refuses the call: /)
    expect(call({ asked_in_words: '8 H100s for 24 hours' })).toMatch(/^The want tool refuses/)
    expect(
      toolCallProblem('want', '{"quantity":0,"deliver_by":"friday","max_total":-5}'),
    ).not.toBeNull()
    // The setup's draft is read too, where the call gives a business.
    expect(call({ business_name: 'Zushi Labs', country: 'JP' })).toBeNull()
    expect(call({ business_name: 'Zushi Labs', country: 'Japan' })).toMatch(
      /^The want tool refuses/,
    )
  })

  it("a schema's own limits: a name over its maxLength and a number under its minimum", () => {
    expect(toolCallProblem('connect', JSON.stringify({ name: 'x'.repeat(61) }))).toMatch(
      /and the tool takes 60 characters at most \(connect\)$/,
    )
    expect(toolCallProblem('connect', JSON.stringify({ name: 'Research agent' }))).toBeNull()
    expect(toolCallProblem('status', JSON.stringify({ wait_seconds: -1 }))).toMatch(
      /and the tool takes 0 or more \(status\)$/,
    )
    // A placeholder for the reader's own words is held to no shape.
    expect(
      toolCallProblem('connect', JSON.stringify({ name: `<${'your name '.repeat(8)}>` })),
    ).toBeNull()
  })

  it('values the reader refuses: ask-to-sell --ends tomorrow --decides robot', () => {
    const asked = ['ask-to-sell', '--sells', 'item', '--lowest-price', '40', '--buyers', 'any']
    expect(argumentsProblem([...asked, '--ends', '2027-06-30', '--decides', 'agent'])).toBeNull()
    expect(argumentsProblem([...asked, '--ends', 'tomorrow', '--decides', 'agent'])).not.toBeNull()
    expect(
      argumentsProblem([...asked, '--ends', '2027-06-30', '--decides', 'robot']),
    ).not.toBeNull()
    expect(
      argumentsProblem(['ask-to-sell', '--ends', 'tomorrow', '--decides', 'robot']),
    ).not.toBeNull()
    // A term to bargain over is read where the offer opens it.
    expect(argumentsProblem(['ask-to-sell', '--may-bargain', 'price,lead-time'])).toBeNull()
    expect(argumentsProblem(['ask-to-sell', '--may-bargain', 'colour'])).not.toBeNull()
  })

  it('a figure that only starts the same: says and prints "$384" against $384.50, $1,384 and $3840', () => {
    const filled = fillTemplate('$384', constantNamed)
    if ('error' in filled) throw new Error(filled.error)
    for (const text of ['It came down to $384.', 'Agreed at $384, within budget', '($384)']) {
      expect(filled.pattern.test(text), text).toBe(true)
    }
    for (const text of [
      'It came to $384.50.',
      'It came to $1,384.',
      'It came to $3840.',
      '$384,000',
    ]) {
      expect(filled.pattern.test(text), text).toBe(false)
    }
  })

  it('top-up --now, which the command reads as nothing, as the two commands that read nothing do', () => {
    expect(argumentsProblem(['top-up', '--now'])).toBeNull()
    expect(argumentsProblem(['test-sellers', 'anything'])).toBeNull()
    // In a line a reader copies, a flag the command reads on past is still said.
    expect(problemsOf('```bash\nnpx avow-sandbox top-up --now\n```')).toEqual([
      'top-up takes no --now, and reads on past it',
    ])
    expect(problemsOf('```bash\nnpx avow-sandbox verify <link> --paye <address>\n```')).toEqual([
      'verify takes no --paye, and reads on past it',
    ])
    // The command line starts each with none of its arguments, which is what the list says.
    const cli = readFileSync(join(import.meta.dirname, '../../node/cli.ts'), 'utf8')
    expect([...READS_NOTHING]).toEqual(['top-up', 'test-sellers'])
    expect(cli).toContain("if (args[0] === 'top-up') return topUpCommand()")
    expect(cli).toContain("if (args[0] === 'test-sellers') return testSellersCommand()")
  })

  it('the four readers kept as copies say what the built commands say, and are held to their source', async () => {
    const source = (file: string) =>
      readFileSync(join(import.meta.dirname, '../../node', file), 'utf8')
    expect(source('thread-commands.ts')).toContain(
      "if (!order || rest.length > 0) throw new RangeError('accept takes <order>')",
    )
    expect(source('services.ts')).toContain(
      "if (!order || rest.length > 0) return fail('withdraw takes <order>')",
    )
    expect(source('services.ts')).toContain(
      "if (!order || rest.length > 0) return fail('thread takes <order>')",
    )
    expect(source('services.ts')).toMatch(
      /if \(!order \|\| order\.startsWith\('--'\) \|\| rest\.length > 0\) \{\s+return deps\.fail\('ask-to-approve-sale takes <order>'\)/,
    )
    // Each refusal here is one the built command gives before it reads a folder or sends anything.
    const folder = mkdtempSync(join(tmpdir(), 'avow-docs-check-'))
    const run = (args: string[]) =>
      new Promise<{ code: number | null; err: string }>((done) => {
        execFile(
          process.execPath,
          // The folder is named, so each command reads its arguments before it looks for an agent.
          [CLI, '--dir', folder, ...args],
          { cwd: folder, encoding: 'utf8' },
          (error, _out, err) =>
            done({ code: error ? ((error as { code?: number }).code ?? null) : 0, err }),
        )
      })
    try {
      for (const command of Object.keys(READS_ONE_ORDER)) {
        for (const args of [[], ['one', 'two']]) {
          const refused = argumentsProblem([command, ...args])
          expect(refused).toBe(`${command} takes <order>`)
          const built = await run([command, ...args])
          expect(built.code, command).toBe(1)
          expect(built.err, command).toContain(refused)
        }
        expect(argumentsProblem([command, 'an-order'])).toBeNull()
      }
      // Only this one refuses an id that opens with two dashes.
      expect(argumentsProblem(['ask-to-approve-sale', '--order'])).toBe(
        'ask-to-approve-sale takes <order>',
      )
      expect((await run(['ask-to-approve-sale', '--order'])).err).toContain(
        'ask-to-approve-sale takes <order>',
      )
      expect(argumentsProblem(['accept', '--order'])).toBeNull()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 60_000)

  it('an untyped object the code calls on: reported as unchecked, and checked once a given mark types it', () => {
    const untyped = page(
      ['```ts', 'const ordered = await auctions.orderAwrd(noticeHash)', '```'].join('\n'),
    )
    const first = checkSnippets([untyped])
    expect(said(first.problems)).toEqual([])
    expect(said(first.unchecked)).toEqual([
      'fern/docs/pages/guide.mdx:2 auctions is declared nowhere, so what the code calls on it went unchecked',
    ])
    expect(said(first.trusted)).toEqual([
      'fern/docs/pages/guide.mdx:2 noticeHash is declared nowhere on the page',
    ])
    const typed = page(
      [
        `{/* docs-check: given "import { sandboxAuctions as theAuctions } from '@avow-finance/sdk'" */}`,
        '{/* docs-check: given "declare const auctions: Awaited<ReturnType<typeof theAuctions>>" */}',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the mark holds TypeScript as a page writes it
        '{/* docs-check: given "declare const noticeHash: `0x${string}`" */}',
        '```ts',
        'const ordered = await auctions.orderAwrd(noticeHash)',
        '```',
      ].join('\n'),
    )
    const second = checkSnippets([typed])
    expect(said(second.problems)).toEqual([
      expect.stringMatching(
        /^fern\/docs\/pages\/guide\.mdx:5 The code doesn't type-check: Property 'orderAwrd' does not exist/,
      ),
    ])
    expect(second.unchecked).toEqual([])
    expect(second.trusted).toEqual([])
  }, 120_000)

  it('a guide the site lists and the list misses: cli-reference.mdx', () => {
    const yml = [
      'navigation:',
      '  - section: Start',
      '    contents:',
      '      - page: Start here',
      '        path: ./docs/pages/start-here.mdx',
      '  - section: What do you want to do?',
      '    contents:',
      '      - section: If you are buying',
      '        contents:',
      '          - page: Buy something',
      '            path: ./docs/pages/buy-something.mdx',
      '  - section: Concepts',
      '    path: ./docs/pages/concepts/overview.mdx',
      '    contents:',
      '      - page: Commitment',
      '        path: ./docs/pages/concepts/commitment.mdx',
      '  - section: Reference',
      '    contents:',
      '      - page: MCP tools',
      '        path: ./docs/pages/tools.mdx',
      '      - page: CLI',
      '        path: ./docs/pages/cli.mdx',
      '      - page: CLI in full',
      '        path: ./docs/pages/cli-reference.mdx',
      '  - section: Specifications',
      '    contents:',
      '      - section: Buying',
      '        contents:',
      '          - page: Wants',
      '            path: ./docs/pages/want.mdx',
    ].join('\n')
    expect(guidesIn(yml)).toEqual([
      'start-here.mdx',
      'buy-something.mdx',
      'cli.mdx',
      'cli-reference.mdx',
    ])
  })

  it('tools a sentence names another way: `order` takes `x`, and calls `wants_more`', () => {
    expect(namedArguments('`order` takes `again_for` and `quantty`, as the answer says.')).toEqual([
      { tool: 'order', argument: 'again_for' },
      { tool: 'order', argument: 'quantty' },
    ])
    const read = page(
      'Your agent calls `wants_more`, then calls `want`. `order` takes `quantty`. The SDK calls `report` and answers `needs_approval`.',
    )
    expect(said(toolProblems(read))).toEqual([
      'fern/docs/pages/guide.mdx:1 The server lists no tool wants_more',
      'fern/docs/pages/guide.mdx:1 The order tool takes no argument quantty',
    ])
    // What reads as neither a tool nor an argument is listed, and never failed.
    expect(unreadNames(read).map((u) => u.problem)).toEqual([
      'report',
      'wants_more',
      'needs_approval',
    ])
  })

  /** What the check says of a page, over its command lines, its flags and its tools. */
  const refused = (text: string) => [
    ...problemsOf(text).filter((problem) => problem !== null),
    ...namedFlags(page(text)).flatMap((named) => namedFlagProblem(named) ?? []),
    ...toolProblems(page(text)).map(({ problem }) => problem),
  ]
  const shell = (line: string) => `\`\`\`bash\n${line}\n\`\`\``

  it.each([
    '`check` takes an offer and a `quantity`, and names the `reason` when it refuses.',
    'Your code calls `my_handler` when an event lands.',
    'Run `npx avow-sandbox listen` and keep it up with systemd, whose `--user` flag needs no root.',
    "After `npx avow-sandbox loop`, `npm test -- --run` still passes, and `--run` is vitest's own.",
    'Start `npx avow-sandbox listen`, then your server with `--port 3000`.',
    'Before `npx avow-sandbox top-up`, no flag such as `--now` is needed.',
    'It never calls `transfer_funds`, since Avow has no such tool.',
    'Your agent calls `want` with `wait_seconds` and it returns `needs_approval` when your limits refuse it.',
    '`want` with `wait_seconds` returns `needs_approval`.',
    'The request sits in a state called `waiting_for_approval` until you decide.',
    'Call `status` with `wait_seconds` 50, and it answers `connected` once the approval lands.',
    '`commitments` takes `after` and `timeZone`, and its answer holds `dueTomorrow` and `cancelFree`.',
    'Your agent calls `order` with `quantity` and `deliverBy`, or `confirm_booking` for a card.',
    'The refusal is called `mandate.over_commitment_cap`, and the tool `want` says so.',
    'A function called `parse_offer` in your own code reads the file.',
    '`npx avow-sandbox agent list` shows your agents.',
    'Run `npx avow-sandbox update`, which takes `--allow-older`.',
    'Give the agent first, as in `npx avow-sandbox --agent seller listen`.',
    'Run `npx avow-sandbox init --name seller cursor`.',
    'The tool set `selling` is off, so your agent calls `enable_tools` with `sets`.',
    'The tools `want` and `check` read your mandate.',
    'Call `setup_status`, which reports `setup_id` and `state`.',
    'In your handler, call `save_order`.',
    "Your agent never calls `transfer_funds`, and your agent's server calls `my_handler`.",
  ])('an honest sentence it has nothing to refuse in: %s', (text) => {
    expect(refused(text)).toEqual([])
  })

  it.each([
    'Your agent calls `cancel_commitment` to cancel.',
    'Your agent reads the offer, then calls `cancel_commitment`.',
    'Call `cancel_commitment` to cancel.',
    'When your person agrees, call `cancel_commitment`.',
    'Call the `refund` tool.',
    '`want` with `budget_cap` books it.',
    '`want` takes `what`, `quantity` and `budget_cap`.',
    '`request_change` with kind `change` takes `suppliers_added`.',
    'Run `npx avow-sandbox slices` to list workers.',
    'Run `npx avow-sandbox want --budget 400`.',
    shell('npx avow-sandbox commitments'),
    shell('npx avow-sandbox update --name seller'),
    shell('npx avow-sandbox init --client cursor'),
    shell('npx avow-sandbox want --what x --quantity 0 --by Friday --max-total 400'),
    '| Tool | What |\n| --- | --- |\n| `refund_now` | Refunds |',
    'Run `npx avow-sandbox listen`, or its `--forever` flag.',
    '`avow-sandbox agent delete <name>` removes one.',
    shell('npx avow-sandbox remove --all'),
    'The `want` tool gives `needs_approval` with the change, and `request_change` takes `changes`.',
    '`sell` with `accept_at` or with none answers what waits.',
    'With `npx avow-sandbox want --what "H100 hour" --quantity 192 --by Friday --max-total 400`, it books.',
  ])('a false sentence it refuses: %s', (text) => {
    expect(refused(text)).not.toEqual([])
  })

  it.each([
    ['Your agent calls `refund` to get the money back.', 'refund'],
    ["The `want` tool's `budget_cap` argument sets the most.", 'budget_cap'],
    ['Pass `budget_cap` to `want`.', 'budget_cap'],
    ['Your code calls `my_handler` when an event lands.', 'my_handler'],
  ])('a name it lists and never fails: %s', (text, name) => {
    expect(refused(text)).toEqual([])
    expect(unreadNames(page(text)).map((u) => u.problem)).toContain(name)
  })

  it('a mark Fern would serve to an agent: one after a code block indented inside a tab', () => {
    const tabbed = [
      'Before any tab.',
      '',
      '{/* docs-check: says "Before any tab" */}',
      '',
      'Before any tab, marked.',
      '',
      '<Tabs>',
      '  <Tab title="Terminal">',
      '    ```bash',
      '    npx avow-sandbox top-up',
      '    ```',
      '  </Tab>',
      '</Tabs>',
      '',
      '{/* docs-check: says "After the tab" */}',
      '',
      'After the tab, with no backtick between.',
    ].join('\n')
    expect(fernLeaves(tabbed)).toEqual([15])
    expect(fernStrip(tabbed)).toContain('{/* docs-check: says "After the tab" */}')
    expect(fernStrip(tabbed)).not.toContain('says "Before any tab"')
    expect(said(leakedMarks('guide.mdx', tabbed))).toEqual([
      expect.stringMatching(
        /^fern\/docs\/pages\/guide\.mdx:15 Fern would leave this mark in the Markdown it serves to agents/,
      ),
    ])
    // Named by its block's words from above the first tab, the same mark is stripped and still read.
    const moved = tabbed
      .replace('\n{/* docs-check: says "After the tab" */}\n', '')
      .replace(
        'Before any tab.\n',
        'Before any tab.\n\n{/* docs-check: at "After the tab, with" says "After the tab" */}\n',
      )
    expect(fernLeaves(moved)).toEqual([])
    const read = page(moved)
    expect(read.problems).toEqual([])
    expect(read.blocks.find((b) => b.lines[0]?.startsWith('After the tab'))?.marks).toEqual([
      { kind: 'says', template: 'After the tab', line: 3 },
    ])
    // A mark that names no one block says so.
    expect(
      said(page('{/* docs-check: at "tab" says "tab" */}\n\nA tab.\n\nAnother tab.').problems),
    ).toEqual([
      'fern/docs/pages/guide.mdx:1 This mark names its block by "tab", and 2 blocks hold those words. It has to be exactly one.',
    ])
  })

  it('counts what it read, so a run says how much that is', () => {
    const read = page(
      [
        '```bash',
        'git clone https://github.com/Avow-Finance/avow.git && cd avow',
        'npx avow-sandbox offer publish --name "Transcript" \\',
        '  --price 50',
        'node $APP publish',
        '```',
        '',
        'Run `npx avow-sandbox offer search` or `npx avow-sandbox top-up`, then `npx avow-sandbox verify <link>`.',
      ].join('\n'),
    )
    expect(commandCoverage([read])).toEqual({
      shellLines: 3,
      shellLinesRead: 1,
      otherPrograms: { git: 1, node: 1 },
      spans: 3,
      spansRead: 1,
      inText: 0,
    })
  })
})
