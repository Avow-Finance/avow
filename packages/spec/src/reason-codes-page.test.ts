import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { REASON_CODES } from './reasons.js'

/**
 * Holds the docs' refusal code reference to `REASON_CODES`, so the page lists every code with the
 * sentence for a person exactly as the code gives it, and lists no code the code lacks.
 */

const FILE = join(import.meta.dirname, '../../../fern/docs/pages/refusal-codes.mdx')

/** A reason's sentence as one table cell of MDX, with what MDX or a table would read escaped. */
const cell = (text: string) =>
  text
    .replaceAll('|', '\\|')
    .replaceAll('$', '\\$')
    .replaceAll('{', '\\{')
    .replaceAll('}', '\\}')
    .replaceAll('<', '&lt;')

/** The page, written from `REASON_CODES` in its own order, one table for each code's prefix. */
function page(): string {
  const groups = new Map<string, [string, string][]>()
  for (const [code, sentence] of Object.entries(REASON_CODES)) {
    const prefix = code.split('.')[0] as string
    groups.set(prefix, [...(groups.get(prefix) ?? []), [code, sentence]])
  }
  const lines = [
    '---',
    'title: Refusal codes',
    'slug: docs/reference/refusal-codes',
    "subtitle: Every code in REASON_CODES, the list Avow's decisions and the verifier's refusals answer from, each with its sentence for a person, grouped by what it refers to.",
    '---',
    '',
    "Every decision Avow makes and every refusal a verifier returns carries one of these codes. A code is a stable string a machine acts on, and the sentence beside it is the one a person reads. Some commands and the selling agent's listener report codes of their own, such as `listen.*` and `delivery.*`, which this page doesn't list.",
    '',
    "This page is written from `REASON_CODES` in `@avow-finance/spec`, and a test fails when the two differ. A relay's refusals to pay an agent's network fee have a page of their own, [Relay refusals](/docs/reference/relay-refusals).",
  ]
  for (const [prefix, codes] of groups) {
    lines.push('', `## ${prefix}`, '', '| Code | What it means |', '| --- | --- |')
    for (const [code, sentence] of codes) lines.push(`| \`${code}\` | ${cell(sentence)} |`)
  }
  return `${lines.join('\n')}\n`
}

describe('the refusal code reference', () => {
  it('lists every reason code with its sentence, as REASON_CODES gives them', () => {
    // AVOW_WRITE_REASON_CODES=1 rewrites the page after a change to a reason code.
    if (process.env.AVOW_WRITE_REASON_CODES === '1') writeFileSync(FILE, page())
    expect(readFileSync(FILE, 'utf8')).toBe(page())
  })

  it('is listed on the docs site', () => {
    const docs = readFileSync(join(import.meta.dirname, '../../../fern/docs.yml'), 'utf8')
    expect(docs).toContain('path: ./docs/pages/refusal-codes.mdx')
  })
})
