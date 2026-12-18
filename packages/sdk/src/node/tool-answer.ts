import { formatUsd } from '@avow-finance/spec'

/** What one of the MCP server's tools answers with: text a model reads and the same facts as JSON. */
export interface ToolAnswer {
  text: string
  structured: Record<string, unknown>
  isError: boolean
}

/**
 * How an answer's JSON writes an amount held in micros. A tool's structured answer writes a number
 * of dollars, and the command line's `--json` a decimal string, from the same facts.
 */
export type AmountWriter = (micros: bigint) => number | string

/** Dollars as a number, as every tool's structured answer writes an amount. */
export const dollarsNumber: AmountWriter = (micros) => Number(micros) / 1_000_000

/** Dollars as a tool's text says them, or "no limit" for none. */
export const usd = (dollars: number | null) =>
  dollars === null ? 'no limit' : formatUsd(BigInt(Math.round(dollars * 1_000_000)))
