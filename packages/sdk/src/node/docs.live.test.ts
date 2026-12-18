import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dollars, type TestSeller } from '@avow-finance/spec'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  BUYER_BUSINESS,
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../../scripts/live/shared-business.mjs'
import { loadSandboxDeployment } from '../sandbox/deployment.js'
import { prepareSandboxBusiness } from '../sandbox/setup.js'
import { readSetupCeilings } from '../sandbox/setup-request.js'
import { sandboxTestSellers } from '../sandbox/test-sellers.js'
import {
  fillPlaceholders,
  pageCommands,
  pastTimes,
  placeholdersIn,
  withoutTimes,
} from '../test/docs-check/commands.js'
import {
  LIVE_STEPS,
  type LiveStep,
  liveResolve,
  type Published,
} from '../test/docs-check/live-facts.js'
import {
  type MarkedRun,
  outputProblems,
  readMarks,
  unmarkedGuides,
} from '../test/docs-check/marks.js'
import { GUIDES, type Problem, problemLine, readPages, report } from '../test/docs-check/pages.js'
import { letBuyFrom } from '../test/live-buyer.js'
import { fileStore, SANDBOX_DIR } from './platform.js'

/**
 * The developer pages against Moderato and Avow's testnet API. `docs-examples.test.ts` holds every
 * page to the built packages, and this holds them to what testnet does.
 *
 * It reads the figures testnet publishes, the test sellers' offers and the setup ceilings, and
 * holds every `says` and `prints` mark to them. Then it runs each command a page marks with
 * `run <step>`, as the built command line, in a folder whose agent a sandbox business approved,
 * and holds each `prints` mark for that step to what the command printed. A command that exits
 * with an error, a time in a command that has passed, a placeholder nothing fills and words the
 * output doesn't carry each fail the run with the page and the line.
 *
 * The buyer is the run's second sandbox business when the nightly runner made one, and a business
 * of its own otherwise. Its root key, opened with the run's passphrase, stands in for the
 * administrator once, to name the two test sellers the guides buy from. After that every command
 * runs with the agent's key alone, as a reader's does, and spends the business's test dollars.
 * A page that needs a passkey is run up to the command that asks for one, and no further.
 *
 * The two wants each take one of the places a day a test seller's offer has, ten for
 * Tinderbrook's H100 hour, so on a day when runs and readers have taken them all the seller
 * declines with `capacity.exhausted` and the step fails saying so, as it would for a reader.
 *
 * It runs when AVOW_LIVE_TEMPO=1. A step no page marks is reported and skipped, and with no step
 * marked that needs an agent, no business is set up at all.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'

const CLI = join(import.meta.dirname, '../../dist/node/cli.js')

/** The test sellers the guides buy from, by the start of their names. */
const BUYS_FROM = ['Tinderbrook Compute', 'Test Seller One']

/**
 * The buyer's limits: $200 for one commitment, which is what the guides tell a reader to have,
 * and enough at once for every booking the steps make in one run.
 */
const LIMITS = { cap: dollars(200), atOnce: dollars(600), dailyLimit: dollars(1000) }

/** The steps that act with an agent's key, so they need the buyer's folder. */
const NEEDS_AGENT: readonly LiveStep[] = [
  'top-up',
  'buy.want',
  'negotiate.want',
  'tender.post',
  'tender.read',
  'tender.order',
]

/** The steps that reserve, each once a run whatever number of pages show its command. */
const RESERVES: readonly LiveStep[] = ['buy.want', 'negotiate.want', 'tender.post', 'tender.order']

/** The longest a tender this check posts may take bids, which is the shortest Avow allows. */
const TENDER_OPEN_MINUTES = 5

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const lines = (problems: readonly Problem[]) => problems.map(problemLine)

/** What a command printed and how it ended. */
interface Ran {
  code: number | null
  out: string
  err: string
}

/** Runs the built command line with these words, in a folder, as a reader's shell does. */
const run = (words: readonly string[], cwd: string): Promise<Ran> =>
  new Promise((done) => {
    execFile(
      process.execPath,
      [CLI, ...words],
      {
        cwd,
        encoding: 'utf8',
        timeout: 12 * 60_000,
        // Nobody is at this terminal, so no command opens a browser.
        env: { ...process.env, CI: '1', AVOW_NO_BROWSER: '1', AVOW_SANDBOX_NO_OPEN: '1' },
      },
      (error, out, err) => {
        const code = (error as { code?: unknown } | null)?.code
        done({ code: error ? (typeof code === 'number' ? code : null) : 0, out, err })
      },
    )
  })

/**
 * What a failing command said, on one line: the end of its error output, where a refusal's reason
 * is, or of what it printed when it wrote no error.
 */
const excerpt = (ran: Ran) =>
  (ran.err.trim() === '' ? ran.out : ran.err)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-5)
    .join(' ')
    .slice(0, 900)

describe.skipIf(!live)('the developer pages against testnet', () => {
  const pages = readPages()
  const dir = live ? mkdtempSync(join(tmpdir(), 'avow-docs-live-')) : ''
  let published: Published

  beforeAll(async () => {
    const listed = await sandboxTestSellers()
    if (!listed.listed) throw new Error("Testnet's sandbox lists no test sellers")
    published = {
      sellers: listed.sellers,
      ceilings: await readSetupCeilings(await loadSandboxDeployment()),
    }
  })
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('state every figure they mark as testnet publishes it', () => {
    report('Guides that mark nothing yet, so nothing here checks them:', unmarkedGuides(pages))
    expect(lines(readMarks(pages, liveResolve(published)).problems)).toEqual([])
  })

  it(
    'show commands that run on testnet and print what the pages say',
    async () => {
      const resolve = liveResolve(published)
      const { runs, outputs } = readMarks(pages, resolve)
      const problems: Problem[] = []
      const printed = new Map<LiveStep, string[]>()
      const ran: { step: LiveStep; words: string[]; code: number | null }[] = []
      const marked = (step: LiveStep) => runs.filter((r) => r.step === step)

      // What nothing marks is said, so the run's log always shows what it didn't check.
      report(
        'Steps no page marks a command for, so none ran:',
        (Object.keys(LIVE_STEPS) as LiveStep[]).filter((s) => marked(s).length === 0),
      )
      const now = () => BigInt(Math.floor(Date.now() / 1000))
      report(
        'Commands in the guides that give a time that has passed, which nothing marks to run:',
        pages
          .filter((page) => (GUIDES as readonly string[]).includes(page.path))
          .flatMap(pageCommands)
          .filter((c) => pastTimes(c.words, now()).length > 0 && !runs.some((r) => r.command === c))
          .map(
            (c) => `fern/docs/pages/${c.page}:${c.line} ${pastTimes(c.words, now()).join(', ')}`,
          ),
      )

      const seller = (name: string): TestSeller => {
        const found = published.sellers.find((s) => s.name.startsWith(name))
        if (!found) throw new Error(`Testnet lists no test seller named ${name}`)
        return found
      }
      const tinderbrook = seller('Tinderbrook Compute')
      /** What the steps so far left for the ones after them. */
      const made: { digest?: string; link?: string } = {}
      /** What stands in for a placeholder, by what its words name, or null when nothing does. */
      const valueFor = (placeholder: string): string | null => {
        const words = placeholder.toLowerCase()
        if (!placeholder.startsWith('<') || /digest|notice/.test(words)) return made.digest ?? null
        if (/link/.test(words)) return made.link ?? null
        if (/seller[- ]one/.test(words)) return seller('Test Seller One').businessId
        if (/tinderbrook/.test(words)) return tinderbrook.businessId
        // The account the commitment buy.want makes pays, which a test seller's id carries.
        if (/payout|payee|address/.test(words)) return `0x${tinderbrook.businessId.slice(8)}`
        if (/time|date/.test(words)) {
          return `${new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 19)}+00:00`
        }
        return null
      }

      // The buyer's folder, set up only when a marked step acts with an agent's key.
      const folder = join(dir, 'buyer')
      const nowhere = join(dir, 'nowhere')
      mkdirSync(folder)
      mkdirSync(nowhere)
      if (NEEDS_AGENT.some((step) => marked(step).length > 0)) {
        const store = fileStore(join(folder, SANDBOX_DIR))
        await useSharedBusiness(store, process.env, BUYER_BUSINESS)
        await prepareSandboxBusiness({
          config: {
            name: 'Docs Live Checks',
            authority: 250,
            dailyLimit: 500,
            suppliers: [LIVE_SUPPLIER],
          },
          prompts: {
            newPassphrase: async () => LIVE_PASSPHRASE,
            passphrase: async () => LIVE_PASSPHRASE,
            confirm: async () => true,
          },
          store,
          session: null,
          log: () => {},
        })
        await letBuyFrom(
          store,
          BUYS_FROM.map((name) => seller(name).businessId),
          LIMITS,
        )
      }

      /**
       * Runs every command the pages mark for a step, each distinct line once, and keeps what it
       * printed. A line that can't run as written is a problem on every page that shows it.
       */
      const runStep = async (step: LiveStep, wrong?: (words: string[]) => string | null) => {
        const byLine = new Map<string, { words: string[]; shown: MarkedRun[] }>()
        for (const r of marked(step)) {
          const at = (problem: string) =>
            problems.push({ page: r.command.page, line: r.command.line, problem })
          const past = pastTimes(r.command.words, now())
          if (past.length > 0) {
            at(
              `The command gives a time that has passed, ${past.join(', ')}, so it fails as written`,
            )
            continue
          }
          const unfilled = placeholdersIn(r.command.words).filter((p) => valueFor(p) === null)
          if (unfilled.length > 0) {
            at(`Nothing this check has made fills ${unfilled.join(', ')}, so ${step} didn't run`)
            continue
          }
          const words = fillPlaceholders(r.command.words, (p) => valueFor(p) as string)
          const refused = wrong?.(words)
          if (refused) {
            at(refused)
            continue
          }
          // A time still ahead reads the same whichever it is, so it makes no second line.
          const key = JSON.stringify(withoutTimes(words))
          const same = byLine.get(key)
          if (same) same.shown.push(r)
          else if (byLine.size > 0 && RESERVES.includes(step)) {
            // Each of these steps reserves once a run, which is what the run's buyer has room for.
            at(
              `Another page shows a different command for ${step}, and this check runs one. Show the same line on both, or mark one`,
            )
          } else byLine.set(key, { words, shown: [r] })
        }
        for (const { words, shown } of byLine.values()) {
          const ended = await run(words, NEEDS_AGENT.includes(step) ? folder : nowhere)
          ran.push({ step, words, code: ended.code })
          if (ended.code !== 0) {
            for (const r of shown) {
              problems.push({
                page: r.command.page,
                line: r.command.line,
                problem: `avow-sandbox ${words.join(' ')} ended with ${ended.code ?? 'no exit code'}: ${excerpt(ended)}`,
              })
            }
            continue
          }
          printed.set(step, [...(printed.get(step) ?? []), ended.out])
        }
        return printed.get(step) ?? []
      }

      await runStep('test-sellers')
      await runStep('top-up')

      // The tender is posted first, so its bidding runs while the other steps do.
      const posted = await runStep('tender.post', (words) => {
        const open = words[words.indexOf('--open-minutes') + 1]
        return words.includes('--open-minutes') && Number(open) <= TENDER_OPEN_MINUTES
          ? null
          : `This check waits ${TENDER_OPEN_MINUTES} minutes for a tender's bids, so the command has to say --open-minutes ${TENDER_OPEN_MINUTES}`
      })
      const closes = Date.now() + TENDER_OPEN_MINUTES * 60_000
      const digest = /Posted tender (0x[0-9a-f]{64})/.exec(posted.at(-1) ?? '')?.[1]
      if (digest) made.digest = digest

      const bought = await runStep('buy.want')
      const link = /https:\/\/\S+#verify=[\w-]+/.exec(bought.at(-1) ?? '')?.[0]
      if (link) made.link = link
      await runStep('negotiate.want')
      await runStep('verify')

      if (made.digest && marked('tender.read').length + marked('tender.order').length > 0) {
        // The first read after the close makes the award, which can take a few reads to show.
        await pause(Math.max(0, closes + 15_000 - Date.now()))
        for (let tries = 0; tries < 12; tries++) {
          const seen = await run(['tender', made.digest], folder)
          if (seen.code !== 0 || /Avow awarded|No award was made/.test(seen.out)) break
          await pause(10_000)
        }
      }
      await runStep('tender.read')
      await runStep('tender.order')

      report(
        'Commands the pages mark, run on testnet:',
        ran.map((r) => `${r.step}: avow-sandbox ${r.words.join(' ')} (exit ${r.code})`),
      )
      // What the pages say each step prints, held to what it printed.
      problems.push(...outputProblems(outputs, printed, resolve))
      expect(lines(problems)).toEqual([])
    },
    18 * 60_000,
  )
})
