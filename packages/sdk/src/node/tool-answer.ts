import { formatUsd } from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'

/** What one of the MCP server's tools answers with: text a model reads and the same facts as JSON. */
export interface ToolAnswer {
  text: string
  structured: JsonFacts
  isError: boolean
}

/**
 * Whether a tool's own words say to call it again, such as "Call want again now". What stands in
 * double quotes is another party's words, so it's passed over.
 */
function saysCallAgain(tool: string, text: string): boolean {
  const own = text.replace(/"[^"]*"/g, '')
  return new RegExp(
    `(?<!\\b(?:don't|never|not) )\\bcall (?:again\\b|(?:it|${tool})\\b(?:[^.]|\\.(?=\\S))*?\\bagain\\b)`,
    'i',
  ).test(own)
}

/**
 * The answer a call sends, checked to be one JSON can carry. The types refuse a fact that isn't,
 * and a cast can still let one past them. Then the facts are dropped and a notice stands in for
 * them. The tool's words and whether it failed stay as they were, since a model told that a booking
 * it made failed would make it again. The notice never says not to call a tool whose words say to.
 */
export function sendable(tool: string, answer: ToolAnswer): ToolAnswer {
  try {
    JSON.stringify(answer.structured)
    return answer
  } catch {
    const notice = answer.isError
      ? `${tool} failed for the reason its text gives. This server also couldn't write the structured part of the answer, which is a separate fault in the server.`
      : `The ${tool} call went through, and what its text says stands${saysCallAgain(tool, answer.text) ? '' : ", so don't call it again to repeat it"}. Only the structured part of the answer is missing, since this server couldn't write it.`
    return { ...answer, text: `${answer.text}\n\n${notice}`, structured: { notice } }
  }
}

/** Dollars as a tool's text says them, or "no limit" for none. */
export const usd = (dollars: number | null) =>
  dollars === null ? 'no limit' : formatUsd(BigInt(Math.round(dollars * 1_000_000)))

/**
 * An amount as a person reads it, with no part of a cent, such as `$79.49` or `$384`. A part of a cent
 * rounds up, so it never shows less held or due than there is.
 */
export const usdCents = (micros: bigint): string =>
  formatUsd(((micros + 9_999n) / 10_000n) * 10_000n)
