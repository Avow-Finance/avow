import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ANSWER_FLAGS } from './answers.js'
import { COMMANDS } from './commands.js'
import { OFFER_FILE } from './offer.js'

/**
 * Holds the walkthrough to the app, so every step it shows runs against a command this example
 * takes, and to the rules on what it may claim.
 */

const ROOT = join(import.meta.dirname, '../../..')
const PAGE_PATH = 'fern/docs/pages/autonomous-business.mdx'
const page = readFileSync(join(ROOT, PAGE_PATH), 'utf8')
const docs = readFileSync(join(ROOT, 'fern/docs.yml'), 'utf8')

/** Every `node $APP ...` line on the page, a trailing backslash carried on. */
const steps = [...page.replace(/\\\n\s*/g, ' ').matchAll(/node \$APP ([^\n`]*)/g)].map((m) =>
  (m[1] as string).trim().split(/\s+/),
)

describe('the walkthrough', () => {
  it('is the page the docs list for building an autonomous business', () => {
    expect(docs).toMatch(
      /- section: Build an autonomous business\n\s+path: \.\/docs\/pages\/autonomous-business\.mdx/,
    )
  })

  it('runs every command the app takes, and only those, with flags it reads', () => {
    expect(steps.map((s) => s[0]).sort()).toEqual([...COMMANDS].sort())
    for (const [command, ...rest] of steps) {
      expect(COMMANDS).toContain(command)
      if (command === 'mandate') {
        const flags = rest.filter((w) => w.startsWith('--'))
        expect(flags.sort()).toEqual(Object.keys(ANSWER_FLAGS).sort())
      }
      if (command === 'order') expect(rest).toEqual([`../seller/${OFFER_FILE}`])
    }
  })

  it('names the offer file publish writes', () => {
    expect(page).toContain(OFFER_FILE)
  })

  it('marks negotiation as coming and claims only what the dependency check proves', () => {
    expect(page).toMatch(/## Negotiation is coming/)
    expect(page).toMatch(/No SDK call opens a thread order yet/)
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
