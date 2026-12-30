import type { SandboxStore } from '../sandbox/store.js'
import type { ApprovalOpener } from './open-approval.js'
import type { SliceTool } from './slice-tool-defs.js'
import type { ToolAnswer } from './tool-answer.js'
import type { ToolSet } from './tool-sets.js'

/**
 * What an MCP agent needs from where it runs. A server on the person's computer keeps the agent in
 * a folder and says so. One that serves many people over HTTP keeps each agent's records its own way,
 * and gives each agent a host of its own.
 */

/** What an answer says of the agent's key, which a host that keeps it elsewhere says its own way. */
export const KEY_STAYS =
  'Your key stays in .avow on this machine. Never print it or send it to anyone, your person included.'

/** How a person gets another agent beside one kept in a folder, as `McpWords.anotherAgent` says it. */
export const ANOTHER_FOLDER_AGENT =
  'one made with npx avow-sandbox init --name <another name> or one in a fresh folder'

/** How answers and tools speak of the place the agent is kept. */
export interface McpWords {
  /** What the server tells a client about the agent and its tools, before anything is called. */
  readonly instructions: string
  /** Where the agent's records are, as an answer names it, such as its folder's path. */
  readonly keptIn: string
  /** How a person gets another agent, after "another agent, ". */
  readonly anotherAgent: string
  /** A tool as the client lists it. */
  tool<T>(tool: T): T
  /** An answer's text, which can hold words another business wrote, always in double quotes. */
  answer(text: string): string
  /** Every string of the SDK's own in a structured value, such as the next step after a refusal. */
  strings<T>(value: T): T
}

/** The workers an agent hands slices to, where it runs beside them. */
export interface McpWorkers {
  /** The workers the agent has made. */
  ids(): Promise<readonly string[]>
  /** Serves the agent's signer to the workers it has, if it has any. */
  start(): Promise<void>
  stop(): Promise<void>
  call(name: SliceTool, args: Record<string, unknown>): Promise<ToolAnswer>
}

export interface McpHost extends McpAgentOptions {
  /**
   * The records of this one agent. Its `place`, when it has one, has to name this agent's records
   * and no other's, since changes over one place take turns.
   */
  store: SandboxStore
  words: McpWords
  /**
   * The only tools this server has, by name. A tool left out is never listed and answers as one that
   * doesn't exist. Left out, the server has them all.
   */
  tools?: readonly string[]
  /** Left out, the server has none of the tools for workers. */
  workers?: McpWorkers
  /** Takes the next run in the session a screen shows, or null when none is open. */
  run?: () => { id: string; run: number } | null
  /** The address of the screen that shows this agent's runs, or null while none does. */
  screen?: () => string | null
  /** Takes a line for whoever runs the server. Standard error by default. */
  log?: (line: string) => void
}

/** What may be set for an MCP agent wherever it runs. */
export interface McpAgentOptions {
  fetch?: typeof fetch
  pollEvery?: number
  orderWait?: number
  /** How long `want` waits on a bargain before it answers, in milliseconds. */
  wantBargainWait?: number
  /**
   * The console every link in an answer opens, where the server's isn't the testnet's own, such as a
   * local one. Only its origin is used.
   */
  consoleUrl?: string
  /** The longest any call takes on a server for a connected app, in milliseconds. */
  callLimit?: number
  /** How long `want` waits for the seller's acceptance once a bargain is funded, in milliseconds. */
  wantAcceptanceWait?: number
  /** Unix seconds, for the pending bookings' clock. */
  now?: () => bigint
  /**
   * Told each time an order's send joins one on its way, waits for one, or goes out, from a plain
   * `order` or a card's Confirm. It changes nothing, and lets a test act at that moment.
   */
  onSend?: (e: { from: 'order' | 'card'; at: 'joined' | 'waiting' | 'sending' }) => void
  /**
   * The tool sets the developer named when the server started, with `--tools` or
   * `AVOW_MCP_TOOLS`, listed beside `buying` whatever the folder keeps.
   */
  toolSets?: readonly ToolSet[]
  /** Opens the approval page for a request this agent just made, where that's allowed. */
  opener?: ApprovalOpener
  /** The MCP client's name from its `initialize`, or null before it said one. */
  client?: () => string | null
  /** The time zone of the person's computer, or null, as when left out, where it may not be theirs. */
  zone?: () => string | null
}
