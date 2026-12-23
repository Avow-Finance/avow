import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMANDS } from './commands.js'
import { GUIDED_SETUP, OFFER_FILE } from './offer.js'

/**
 * Holds the walkthrough to the app, so every step it shows runs against a command this example
 * takes, and to the rules on what it may claim.
 */

const ROOT = join(import.meta.dirname, '../../..')
const PAGE_PATH = 'fern/docs/pages/autonomous-business.mdx'
const page = readFileSync(join(ROOT, PAGE_PATH), 'utf8')
const docs = readFileSync(join(ROOT, 'fern/docs.yml'), 'utf8')

/** The page with each trailing backslash carried on, so a command reads as one line. */
const joined = page.replace(/\\\n\s*/g, ' ')

/** Every `node $APP ...` line on the page. */
const steps = [...joined.matchAll(/node \$APP ([^\n`]*)/g)].map((m) =>
  (m[1] as string).trim().split(/\s+/),
)

/** Every line that runs guided setup. */
const guided = [...joined.matchAll(new RegExp(`${GUIDED_SETUP} ([^\n\`]*)`, 'g'))].map((m) =>
  (m[1] as string).trim().split(/\s+/),
)

/**
 * The questions guided setup asks for a folder that publishes one job offer, by flag: the units,
 * the most for one order and the charge floors come from the offer, and a job opens nothing to
 * bargain over, so these seven are every answer and a missing one stops it.
 */
const GUIDED_JOB_FLAGS = [
  '--sells',
  '--lowest-price',
  '--most-outstanding',
  '--horizon-hours',
  '--ends',
  '--buyers',
  '--decides',
]

describe('the walkthrough', () => {
  it('is the page the docs list for building an autonomous business', () => {
    expect(docs).toMatch(
      /- (?:section|page): Build an autonomous business\n\s+path: \.\/docs\/pages\/autonomous-business\.mdx/,
    )
  })

  it('runs every command the app takes, and only those, with flags it reads', () => {
    expect(steps.map((s) => s[0]).sort()).toEqual([...COMMANDS].sort())
    for (const [command, ...rest] of steps) {
      expect(COMMANDS).toContain(command)
      if (command === 'order') expect(rest).toEqual([`../seller/${OFFER_FILE}`])
    }
  })

  it("sets the seller's mandate with the SDK's guided setup, answering every question", () => {
    const answered = guided.filter((words) => words[0]?.startsWith('--'))
    expect(answered).toHaveLength(1)
    const [words] = answered as [string[]]
    expect(words.filter((w) => w.startsWith('--')).sort()).toEqual([...GUIDED_JOB_FLAGS].sort())
    expect(words[words.indexOf('--decides') + 1]).toBe('agent')
    expect(joined.indexOf(`node $APP publish`)).toBeLessThan(joined.indexOf(GUIDED_SETUP))
    expect(joined.indexOf(GUIDED_SETUP)).toBeLessThan(joined.indexOf('node $APP serve'))
  })

  it('names the offer file publish writes', () => {
    expect(page).toContain(OFFER_FILE)
  })

  it('says a job books at its listed terms and claims only what the dependency check proves', () => {
    expect(page).toMatch(/A job offer opens no term to bargaining/)
    expect(page).not.toMatch(/negotiation is coming|opens a thread order yet/i)
    expect(page).toMatch(
      /a booking matching the job was accepted in the seller's lock when it was checked, and nothing after that/,
    )
    expect(page).toMatch(
      /The seller's promise to deliver the job rests on its word alone, and no reserve backs it/,
    )
    expect(page).not.toMatch(/\b(bond|coverage|premium|claim|guarantee)s?\b/i)
    expect(page).not.toContain('—')
  })
})
