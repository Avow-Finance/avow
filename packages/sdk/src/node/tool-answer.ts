import { formatUsd } from '@avow-finance/spec'
import type { JsonFacts } from '../json-facts.js'

/** What one of the MCP server's tools answers with: text a model reads and the same facts as JSON. */
export interface ToolAnswer {
  text: string
  structured: JsonFacts
  isError: boolean
}

/**
 * The answer a call sends, checked to be one JSON can carry. The types refuse a fact that isn't,
 * and a cast can still let one past them. Then this is an error answer that keeps the tool's words,
 * since the call already ran and its text can hold the only link the person gets.
 */
export function sendable(tool: string, answer: ToolAnswer): ToolAnswer {
  try {
    JSON.stringify(answer.structured)
    return answer
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error)
    return {
      text: `${tool} ran, and this server couldn't write its structured answer (${why}), which is a fault in the server. Whatever ${tool} did stands, so read where things stand before you call it again. Its answer in words was this.\n\n${answer.text}`,
      structured: {},
      isError: true,
    }
  }
}

/** Dollars as a tool's text says them, or "no limit" for none. */
export const usd = (dollars: number | null) =>
  dollars === null ? 'no limit' : formatUsd(BigInt(Math.round(dollars * 1_000_000)))
