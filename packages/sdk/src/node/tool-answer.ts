import { formatUsd } from '@avow-finance/spec'

/** What one of the MCP server's tools answers with: text a model reads and the same facts as JSON. */
export interface ToolAnswer {
  text: string
  structured: Record<string, unknown>
  isError: boolean
}

/** Dollars as a tool's text says them, or "no limit" for none. */
export const usd = (dollars: number | null) =>
  dollars === null ? 'no limit' : formatUsd(BigInt(Math.round(dollars * 1_000_000)))
