import { readAskToChangeArgs } from '../../node/ask-to-change.js'
import { readAuctionArgs, readBidArgs, readTenderArgs } from '../../node/auction-commands.js'
import { readConnectArgs } from '../../node/connect.js'
import { readGuidedArgs } from '../../node/guided-setup.js'
import { HELP_ALL } from '../../node/help.js'
import { readJobFlags } from '../../node/job.js'
import { ANSWER_FIRM_QUOTES_FLAG } from '../../node/listen.js'
import { readLoopArgs } from '../../node/loop.js'
import { readOrderArgs } from '../../node/mailbox.js'
import { MCP_CLIENTS } from '../../node/mcp-clients.js'
import { readSince } from '../../node/sales.js'
import { readSellLoopArgs } from '../../node/sell-loop.js'
import { readKeepRunningArgs, readSellSetupArgs } from '../../node/sell-setup.js'
import {
  ordersService,
  readAskToSellArgs,
  readDeclineArgs,
  readOfferArgs,
  readServiceOrderArgs,
} from '../../node/services.js'
import { readSetUpArgs } from '../../node/set-up.js'
import { readThen } from '../../node/then.js'
import { readCounterFlags, readNegotiateFlags } from '../../node/thread-commands.js'
import { readToolSets } from '../../node/tool-sets.js'
import { readTryArgs } from '../../node/try.js'
import { readWantArgs } from '../../node/want.js'
import { type Block, type DocPage, isHypothetical } from './pages.js'

/**
 * The `avow-sandbox` command lines a page shows, and whether the command line would read each.
 *
 * A line is read by the reader its own command runs first, so a flag the command doesn't take, a
 * value of the wrong shape or a word it doesn't know fails here as it would in a terminal. Nothing
 * is sent and no folder is read. A placeholder such as `<digest>` is filled with a value of the
 * shape its words name, and a time a line gives is read as a time still ahead, since whether it
 * has passed is the live tier's to say.
 */

/** One command line a page shows, from the command on, with where it is. */
export interface DocCommand {
  page: string
  line: number
  /** The words after `avow-sandbox`, with quotes read as a shell reads them. */
  words: string[]
  /**
   * Where the line is: a shell block, which a reader copies whole, a code span, which may only
   * name a command, or other text, such as a prompt to paste, where the words run on past it.
   */
  from: 'block' | 'span' | 'text'
  block: Block
}

/**
 * A command line split into words as a shell does: quotes group, a backslash keeps the next
 * character, and a placeholder in angle brackets is one word however many words it holds. It stops
 * at the first pipe, redirect, `&&`, `;` or comment.
 */
export function shellWords(text: string): string[] {
  const words: string[] = []
  let word: string | null = null
  let quote: string | null = null
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string
    if (quote) {
      if (c === quote) quote = null
      else word = (word ?? '') + c
      continue
    }
    if (c === '"' || c === "'") {
      quote = c
      word ??= ''
    } else if (c === '\\' && i + 1 < text.length) {
      word = (word ?? '') + (text[++i] as string)
    } else if (c === '<' && /^<[^<>\n]*>/.test(text.slice(i))) {
      const end = text.indexOf('>', i)
      word = (word ?? '') + text.slice(i, end + 1)
      i = end
    } else if (/\s/.test(c)) {
      if (word !== null) words.push(word)
      word = null
    } else if (word === null && (c === '|' || c === ';' || c === '#' || c === '>' || c === '&')) {
      break
    } else {
      word = (word ?? '') + c
    }
  }
  if (word !== null) words.push(word)
  return words
}

const COMMAND = /(?:^|[\s(])(?:npx\s+)?avow-sandbox(?:@\S+)?(?=\s|$)/g

/** The words of each `avow-sandbox` line in a piece of text, from the command on. */
function linesIn(text: string): string[][] {
  const found = [...text.matchAll(COMMAND)]
  // Each runs to the next one on the line, so two in a sentence are two commands.
  return found.map((m, at) =>
    shellWords(text.slice(m.index + m[0].length, found[at + 1]?.index ?? text.length)),
  )
}

/** The languages of a code block a reader pastes into a shell line by line. */
const SHELLS = ['bash', 'sh', 'shell', 'zsh', 'console']

/** Every command line a page shows, from its code blocks and the code spans in its sentences. */
export function pageCommands(page: DocPage): DocCommand[] {
  const found: DocCommand[] = []
  for (const block of page.blocks) {
    if (isHypothetical(block)) continue
    if (block.kind === 'code' && SHELLS.includes(block.lang)) {
      // A shell line carries on past a trailing backslash, and is read from where it starts.
      let carried: { text: string; line: number } | null = null
      block.lines.forEach((content, at) => {
        const text: string = carried ? `${carried.text} ${content.trim()}` : content
        const line: number = carried ? carried.line : block.line + at
        if (/\\\s*$/.test(content)) {
          carried = { text: text.replace(/\\\s*$/, ''), line }
          return
        }
        carried = null
        for (const words of linesIn(text)) {
          found.push({ page: page.path, line, words, from: 'block', block })
        }
      })
      continue
    }
    // In a sentence a command is in a code span. In a block of any other kind, such as a prompt
    // to paste or a comment in code, it's in a span or among words that run on past it.
    block.lines.forEach((content, at) => {
      const line = block.line + at
      for (const span of content.matchAll(/`([^`]+)`/g)) {
        for (const words of linesIn(span[1] as string)) {
          found.push({ page: page.path, line, words, from: 'span', block })
        }
      }
      if (block.kind !== 'code') return
      for (const words of linesIn(content.replace(/`[^`]+`/g, ' '))) {
        found.push({ page: page.path, line, words, from: 'text', block })
      }
    })
  }
  return found
}

// Placeholders.

const HASH = `0x${'ab'.repeat(32)}`

/** A value of the shape a placeholder's words name, for reading a line nothing will run. */
function sampleFor(placeholder: string): string {
  if (!placeholder.startsWith('<')) return HASH
  const words = placeholder.slice(1, -1).toLowerCase()
  if (/digest|notice|offer id|^id$/.test(words)) return HASH
  if (/address|payee/.test(words)) return `0x${'12'.repeat(20)}`
  if (/link/.test(words)) return 'https://try.testnet.avow.finance/#verify=e30'
  if (/file/.test(words)) return 'file.json'
  if (/time|date/.test(words)) return '2099-01-01T00:00:00+00:00'
  if (/dollars|price/.test(words)) return '10'
  if (/^[nmh]$|number|units|quantity|minutes|hours/.test(words)) return '1'
  if (/client/.test(words)) return MCP_CLIENTS[0]
  if (/code/.test(words)) return 'capacity.exhausted'
  return 'sample'
}

/**
 * What stands for a value the reader brings: words in angle brackets, or a digest or an id cut
 * short with an ellipsis, such as `0x4b07...c1`.
 */
const PLACEHOLDER = /<[^<>]*>|0x[0-9a-fA-F]*(?:\.\.\.|…)[0-9a-fA-F]*/g

/** The placeholders a command line holds, as they're written. */
export const placeholdersIn = (words: readonly string[]): string[] =>
  words.flatMap((word) => word.match(PLACEHOLDER) ?? [])

/** A command line with each placeholder replaced by what `fill` gives for it. */
export const fillPlaceholders = (
  words: readonly string[],
  fill: (placeholder: string) => string,
): string[] => words.map((word) => word.replace(PLACEHOLDER, fill))

// Reading a line as its command does.

/** The command's own complaint about its arguments, or null when it reads them. */
type Reader = (args: string[]) => string | null

/** What a reader said, whether it answers with an error or throws one for its arguments. */
function complaint(read: () => unknown): string | null {
  try {
    const answer = read()
    return typeof answer === 'object' && answer !== null && 'error' in answer
      ? String(answer.error)
      : null
  } catch (error) {
    if (error instanceof RangeError) return error.message
    throw error
  }
}

/** Reads a command that takes a file, up to the file: reaching for it means the arguments read. */
function upToFile(read: (readFile: (path: string) => string) => unknown): string | null {
  let reached = false
  const said = complaint(() =>
    read(() => {
      reached = true
      throw new Error('No file is read here')
    }),
  )
  return reached ? null : said
}

/** A command that takes one order's id and nothing more. */
const oneOrder =
  (command: string): Reader =>
  ([order, ...rest]) =>
    !order || order.startsWith('--') || rest.length > 0 ? `${command} takes <order>` : null

/** A command that takes nothing. */
const nothing =
  (command: string): Reader =>
  (args) =>
    args.length > 0 ? `${command} takes nothing, and not ${args[0]}` : null

/** The flags `want` drafts a setup from in a folder with no agent, each with a value. */
const WANT_SETUP_FLAGS = ['--business', '--country', '--name', '--asked']

/** A time before every time a page could give, so reading a line never depends on the day. */
const LONG_AGO = 0n

/** `connect` and `set-up` read their own arguments up to `--then`, which names what follows. */
const withThen =
  (command: 'connect' | 'set-up', own: Reader): Reader =>
  (args) => {
    const read = readThen(command, args)
    if ('error' in read) return read.error
    return own(read.own) ?? (read.next ? argumentsProblem(read.next) : null)
  }

/**
 * Each command with the reader it runs on its arguments before anything else. Where a command
 * reads them in its own body, as `verify` and `listen` do, the entry says the same in a line. A
 * test holds this list to every command the full help describes, so a new command needs one.
 */
export const READERS: Record<string, Reader> = {
  start: (args) => complaint(() => readJobFlags(args, {})),
  job: (args) => complaint(() => readJobFlags(args, {})),
  fresh: (args) => complaint(() => readJobFlags(args, {})),
  help: (args) => (args.every((a) => a === '--all') ? null : `help takes only --all`),
  connect: withThen('connect', (args) => complaint(() => readConnectArgs(args))),
  'set-up': withThen('set-up', (args) => upToFile((readFile) => readSetUpArgs(args, readFile))),
  offer: (args) => complaint(() => readOfferArgs(args)),
  want: (args) => {
    const own: string[] = []
    for (let i = 0; i < args.length; i += 2) {
      const [flag, value] = [args[i] as string, args[i + 1]]
      if (!WANT_SETUP_FLAGS.includes(flag)) own.push(flag, ...(value === undefined ? [] : [value]))
      else if (value === undefined || value.startsWith('--')) return `${flag} needs a value`
    }
    return complaint(() => readWantArgs(own, LONG_AGO))
  },
  order: (args) =>
    complaint(() => (ordersService(args) ? readServiceOrderArgs(args) : readOrderArgs(args))),
  negotiate: (args) => complaint(() => readNegotiateFlags(args)),
  counter: (args) => complaint(() => readCounterFlags(args)),
  accept: oneOrder('accept'),
  withdraw: oneOrder('withdraw'),
  thread: oneOrder('thread'),
  'ask-to-approve-sale': oneOrder('ask-to-approve-sale'),
  listen: (args) =>
    args.every((a) => a === ANSWER_FIRM_QUOTES_FLAG)
      ? null
      : `listen takes ${ANSWER_FIRM_QUOTES_FLAG} and nothing else`,
  sales: (args) => complaint(() => readSince(args)),
  decline: (args) => complaint(() => readDeclineArgs(args)),
  tender: (args) => complaint(() => readTenderArgs(args, LONG_AGO)),
  auction: (args) => complaint(() => readAuctionArgs(args)),
  bid: (args) => complaint(() => readBidArgs(args)),
  sell: ([verb, ...rest]) =>
    verb === 'keep-running'
      ? complaint(() => readKeepRunningArgs(rest))
      : verb === 'setup'
        ? complaint(() => readSellSetupArgs(rest))
        : 'sell takes setup or keep-running',
  'ask-to-sell': (args) =>
    complaint(() => (args.includes('--terms') ? readAskToSellArgs(args) : readGuidedArgs(args))),
  'ask-to-change': (args) => upToFile((readFile) => readAskToChangeArgs(args, readFile)),
  verify: (args) => {
    const rest = args.filter((a, i) => a !== '--payee' && args[i - 1] !== '--payee')
    const payee = args.includes('--payee') ? args[args.indexOf('--payee') + 1] : null
    if (rest.length !== 1) return 'verify takes one link, and --payee <address>'
    if (rest[0]?.startsWith('--')) return `verify doesn't take ${rest[0]}`
    return payee === undefined ? '--payee needs a value' : null
  },
  loop: (args) => complaint(() => readLoopArgs(args)),
  'sell-loop': (args) => complaint(() => readSellLoopArgs(args)),
  try: (args) => complaint(() => readTryArgs(args)),
  'top-up': nothing('top-up'),
  'test-sellers': nothing('test-sellers'),
  mcp: ([verb, client, ...rest]) => {
    if (verb !== 'add') return 'mcp takes add <client>'
    if (client !== 'config' && !(MCP_CLIENTS as readonly (string | undefined)[]).includes(client)) {
      return `mcp add takes ${MCP_CLIENTS.join(', ')} or config`
    }
    if (rest.length === 0) return null
    if (rest.length !== 2 || rest[0] !== '--tools') return `mcp add takes only --tools <sets>`
    const unknown = readToolSets(rest[1] as string).unknown
    return unknown.length > 0 ? `There's no tool set named ${unknown.join(', ')}` : null
  },
}

/** Every command the full help describes, and `help`, which prints it. */
export const HELP_COMMANDS: ReadonlySet<string> = new Set([
  'help',
  ...[...HELP_ALL.matchAll(/^ {2}([a-z][a-z-]*)\s/gm)].map((m) => m[1] as string),
])

/**
 * Why the command line wouldn't read these words, or null when it would. The first word is the
 * command, and a line with none, or one that opens with a flag, starts the sample agent.
 */
export function argumentsProblem(words: readonly string[]): string | null {
  const [first, ...rest] = words
  const command = first === undefined || first.startsWith('--') ? 'start' : first
  const args = command === first ? rest : [...words]
  if (!Object.hasOwn(READERS, command)) return `avow-sandbox has no command ${command}`
  return (READERS[command] as Reader)(args)
}

/** The words the full help gives a command, which a sentence may name it by. */
function helpWords(command: string): ReadonlySet<string> {
  const start = HELP_ALL.search(new RegExp(`^ {2}${command}\\s`, 'm'))
  if (start === -1) return new Set()
  const rest = HELP_ALL.slice(start + command.length + 2)
  const end = rest.search(/^ {2}\S/m)
  return new Set((end === -1 ? rest : rest.slice(0, end)).match(/[a-z][a-z-]*/g))
}

/**
 * Whether a code span only names a command, as in "run `avow-sandbox offer search` with a
 * budget": bare words, each one the full help gives that command, and no flag or value.
 */
function namesCommand(words: readonly string[]): boolean {
  const [command, ...rest] = words
  if (command === undefined || !Object.hasOwn(READERS, command)) return false
  const known = helpWords(command)
  return rest.every((word) => /^[a-z][a-z-]*$/.test(word) && known.has(word))
}

/**
 * Why the command line wouldn't read a line a page shows, or null when it would. A line whose
 * command is itself a placeholder stands for any command, so nothing reads it. A line in a shell
 * block is read whole. A code span is too, unless it only names a command. Among other text,
 * where nothing says where the line ends, only the command is held to the ones there are.
 */
export function commandProblem(command: DocCommand): string | null {
  const [first] = command.words
  if (first?.startsWith('<')) return null
  if (command.from === 'text') {
    return first === undefined || first.startsWith('-') || Object.hasOwn(READERS, first)
      ? null
      : `avow-sandbox has no command ${first}`
  }
  const problem = argumentsProblem(fillPlaceholders(command.words, sampleFor))
  return problem !== null && command.from === 'span' && namesCommand(command.words) ? null : problem
}

/** A time with its offset, as `want` and `offer search` take one. */
const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})$/

/** The times a command line gives that have passed at `now`, in seconds, as they're written. */
export const pastTimes = (words: readonly string[], now: bigint): string[] =>
  words.filter((word) => EXACT_TIME.test(word) && BigInt(Date.parse(word)) / 1000n <= now)

/**
 * A command line with every time it gives read as the same word, so two pages that show one
 * command with two times still ahead show the same line.
 */
export const withoutTimes = (words: readonly string[]): string[] =>
  words.map((word) => (EXACT_TIME.test(word) ? '<time>' : word))
