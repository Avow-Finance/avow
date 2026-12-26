import { SERVICE_CATEGORY, type ServiceOfferVersion } from '@avow-finance/spec'
import { AGENT_FLAGS, readAgentChoice } from '../../node/agent-choice.js'
import { readAgentArgs, readInitArgs } from '../../node/agent-commands.js'
import { agentNameProblem } from '../../node/agent-home.js'
import { readAskToChangeArgs } from '../../node/ask-to-change.js'
import { readAuctionArgs, readBidArgs, readTenderArgs } from '../../node/auction-commands.js'
import { readConnectArgs } from '../../node/connect.js'
import { type GUIDED_FLAGS, readGuidedArgs, readGuidedInput } from '../../node/guided-setup.js'
import { HELP_ALL, printedOnly } from '../../node/help.js'
import { readJobFlags } from '../../node/job.js'
import { readListenArgs } from '../../node/listen.js'
import { readLoopArgs } from '../../node/loop.js'
import { readOrderArgs } from '../../node/mailbox.js'
import { readMcpAddArgs, readServerArgs } from '../../node/mcp.js'
import { MCP_CLIENTS } from '../../node/mcp-clients.js'
import { readRemoveArgs } from '../../node/remove.js'
import { readSince } from '../../node/sales.js'
import { readSellLoopArgs } from '../../node/sell-loop.js'
import { readSellArgs } from '../../node/sell-setup.js'
import {
  asksWithTerms,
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
import { readUpdateArgs } from '../../node/update.js'
import { readVerifyArgs } from '../../node/verify.js'
import { readWantCommand } from '../../node/want-command.js'
import { readWantWords } from '../../node/want-words.js'
import { type Selling, sellingOf } from '../../sandbox/seller-terms.js'
import { type Block, type DocPage, isHypothetical } from './pages.js'

/**
 * The `avow-sandbox` command lines a page shows, and whether the command line would read each.
 *
 * A line in a shell block, and a code span that gives arguments, is handed to the reader its own
 * command runs on its arguments, so a flag the command doesn't take, a value the reader refuses
 * or a word it doesn't know fails here as it would in a terminal. Nothing is sent and no folder is
 * read. A placeholder such as `<digest>` is filled with a value of the shape its words name, and
 * a time a line gives is read as a time still ahead, so no page fails because a day passed.
 *
 * That is as far as it goes. A reader checks what it checks before the command does anything, so
 * a value only Avow or the folder would refuse passes here. A code span that only names a command
 * is held to the command's name. A command among other words, as in a prompt to paste, is held to
 * its name and its flags. `commandCoverage` counts each kind, so a run says how much was read.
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
export const SHELLS = ['bash', 'sh', 'shell', 'zsh', 'console']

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
  if (/^name$/.test(words)) return 'buyer'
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

/** A command line with each placeholder replaced by what `fill` gives for it. */
export const fillPlaceholders = (
  words: readonly string[],
  fill: (placeholder: string) => string,
): string[] => words.map((word) => word.replace(PLACEHOLDER, fill))

// Reading a line as its command does.

/**
 * What a command's own reader makes of its arguments: its answer, an `error` or a `RangeError`
 * when it refuses them.
 */
type Reader = (args: string[]) => unknown

/** What a reader made of some arguments, as text two readings can be compared by. */
function reading(read: Reader, args: string[]): { refused: string | null; said: string } {
  try {
    const answer = read(args)
    const refused =
      typeof answer === 'object' && answer !== null && 'error' in answer
        ? String(answer.error)
        : null
    const said = JSON.stringify(answer, (_key, value: unknown) =>
      typeof value === 'bigint' ? `${value}n` : value,
    )
    return { refused, said: said ?? 'nothing' }
  } catch (error) {
    if (error instanceof RangeError) return { refused: error.message, said: error.message }
    throw error
  }
}

/** Reads a command that takes a file, up to the file: reaching for it means the arguments read. */
function upToFile(read: (readFile: (path: string) => string) => unknown): unknown {
  let reached: string | null = null
  const answer = read((path) => {
    reached = path
    throw new Error('No file is read here')
  })
  return reached === null ? answer : { file: reached }
}

/** A time before every time a page could give, so reading a line never depends on the day. */
const LONG_AGO = 0n

/** A time zone for a time a line gives with no offset, which the command reads in the person's own. */
export const A_ZONE = 'Asia/Tokyo'

/** `connect` and `set-up` read their own arguments up to `--then`, which names what follows. */
const withThen =
  (command: 'connect' | 'set-up', own: Reader): Reader =>
  (args) => {
    const read = readThen(command, args)
    if ('error' in read) return read
    const mine = reading(own, read.own)
    if (mine.refused !== null) return { error: mine.refused }
    const next = read.next ? argumentsProblem(read.next) : null
    return next === null ? { own: mine.said, carriesOnInto: read.next } : { error: next }
  }

/** An offer that opens every term, so guided setup asks every question it has for a service. */
const A_SERVICE: Selling = (() => {
  const offer: ServiceOfferVersion = {
    item: { name: 'Transcript', summary: 'One hour of audio transcribed.' },
    currency: 'USD',
    unitPrice: 50_000_000n,
    rules: {
      evidence: 'The transcript is delivered as a text file',
      leadTime: 24n * 3600n,
      maxPerBooking: 10,
      dailyCapacity: 10,
      freeCancelWindow: 3600n,
      lateCancellationBps: 2_000,
      noShowBps: 5_000,
      payment: { route: 'invoice', dueAfterDelivery: 7n * 86_400n },
    },
    negotiation: { open: ['unitPrice', 'leadTime'], leadTime: { min: 3600n, max: 48n * 3600n } },
    supplier: `sandbox-${'a1'.repeat(20)}`,
  }
  const selling = sellingOf([offer], SERVICE_CATEGORY)
  if ('ok' in selling) throw new Error("The sample offer isn't one guided setup sells")
  return selling
})()

/** An answer to each of guided setup's questions that its own reader takes. */
const GUIDED_ANSWERS: Record<(typeof GUIDED_FLAGS)[keyof typeof GUIDED_FLAGS], string> = {
  sells: 'item',
  lowest_price: '1',
  per_day: '1',
  most_per_order: '1',
  late_cancellation_percent: '20',
  no_show_percent: '50',
  most_outstanding: '100',
  horizon_hours: '24',
  ends: '2099-01-01',
  buyers: 'any',
  decides: 'agent',
  may_bargain: 'yes',
  accept_at: 'none',
}

/**
 * `ask-to-sell`'s guided flags read as the command reads them: first that each is a flag with a
 * value, then each value given, by guided setup's own reader of the answers. The answers a line
 * leaves out are filled with ones that reader takes, since it reads none until it has them all,
 * and a value is refused only when the reader refuses it for a service and for a job alike.
 */
function readGuided(args: string[]): unknown {
  const input = readGuidedArgs(args)
  if ('error' in input) return input
  const refusals = [A_SERVICE, { ...A_SERVICE, offer: null }].map((selling) => {
    const read = readGuidedInput({ ...GUIDED_ANSWERS, ...input }, selling, LONG_AGO)
    return 'error' in read ? read.error : null
  })
  const [first] = refusals
  return refusals.every((r) => r !== null) && first ? { error: first } : input
}

/**
 * The four commands that read one order's id in their own bodies, each as its body reads it.
 * `ask-to-approve-sale` alone refuses an id that opens with two dashes. A test holds each line
 * here to the command's own source and to what the built command says.
 */
export const READS_ONE_ORDER: Record<string, { dashes: boolean }> = {
  accept: { dashes: true },
  withdraw: { dashes: true },
  thread: { dashes: true },
  'ask-to-approve-sale': { dashes: false },
}

const oneOrder =
  (command: string): Reader =>
  ([order, ...rest]) =>
    !order || rest.length > 0 || (!READS_ONE_ORDER[command]?.dashes && order.startsWith('--'))
      ? { error: `${command} takes <order>` }
      : { order }

/**
 * The commands the command line starts with none of their arguments, so they read whatever is
 * given as nothing. A test holds this list to the command line's own source.
 */
export const READS_NOTHING = ['top-up', 'test-sellers'] as const

/**
 * Each command with the reader it runs on its arguments before anything else, imported from the
 * command's own module. Four commands read one order's id in their bodies, and two read nothing,
 * which `READS_ONE_ORDER` and `READS_NOTHING` say here in their place. A test holds this list to
 * every command the full help describes, so a new command needs one.
 */
export const READERS: Record<string, Reader> = {
  start: (args) => readJobFlags(args, {}),
  job: (args) => readJobFlags(args, {}),
  fresh: (args) => readJobFlags(args, {}),
  // Whichever help it prints, it prints one, so it refuses nothing.
  help: (args) => ({ all: args.includes('--all') }),
  init: (args) => readInitArgs(args),
  agent: (args) => readAgentArgs(args),
  update: (args) => readUpdateArgs(args),
  remove: (args) => readRemoveArgs(args),
  connect: withThen('connect', (args) => readConnectArgs(args)),
  'set-up': withThen('set-up', (args) => upToFile((readFile) => readSetUpArgs(args, readFile))),
  offer: (args) => readOfferArgs(args),
  want: (args) => {
    const read = readWantCommand(args, LONG_AGO, A_ZONE)
    if ('error' in read) return read
    const words = readWantWords(read.want, read.draft.asked_in_words, false)
    return words.ok ? read : { error: words.answer.text }
  },
  order: (args) => (ordersService(args) ? readServiceOrderArgs(args) : readOrderArgs(args)),
  negotiate: (args) => readNegotiateFlags(args),
  counter: (args) => readCounterFlags(args),
  accept: oneOrder('accept'),
  withdraw: oneOrder('withdraw'),
  thread: oneOrder('thread'),
  'ask-to-approve-sale': oneOrder('ask-to-approve-sale'),
  listen: (args) => readListenArgs(args),
  sales: (args) => readSince(args),
  decline: (args) => readDeclineArgs(args),
  tender: (args) => readTenderArgs(args, LONG_AGO),
  auction: (args) => readAuctionArgs(args),
  bid: (args) => readBidArgs(args),
  sell: (args) => readSellArgs(args),
  'ask-to-sell': (args) => (asksWithTerms(args) ? readAskToSellArgs(args) : readGuided(args)),
  'ask-to-change': (args) => upToFile((readFile) => readAskToChangeArgs(args, readFile)),
  verify: (args) => readVerifyArgs(args),
  loop: (args) => readLoopArgs(args),
  'sell-loop': (args) => readSellLoopArgs(args),
  try: (args) => readTryArgs(args),
  'top-up': () => null,
  'test-sellers': () => null,
  mcp: (args) => {
    if (args[0] === 'add') return readMcpAddArgs(args.slice(1))
    // Without `add` it serves an agent, and says a tool set it doesn't know without stopping.
    const tools = args.indexOf('--tools')
    const place = readServerArgs(args)
    return 'error' in place
      ? place
      : { place, tools: tools >= 0 ? readToolSets(args[tools + 1] ?? '') : null }
  },
}

/** Every command the full help describes, and `help`, which prints it. */
export const HELP_COMMANDS: ReadonlySet<string> = new Set([
  'help',
  ...[...HELP_ALL.matchAll(/^ {2}([a-z][a-z-]*)\s/gm)].map((m) => m[1] as string),
])

/** The command a line names and its own arguments, past the agent it's told to act on. */
function commandOf(given: readonly string[]): { command: string; args: string[] } {
  const choice = readAgentChoice(given)
  const line = 'error' in choice ? given : choice.args
  const [first, ...rest] = line
  // A line with no command, or one that opens with a flag, starts the sample agent.
  const command = first === undefined || first.startsWith('--') ? 'start' : first
  return { command, args: command === first ? rest : [...line] }
}

/** Why a line's leading `--agent` or `--dir` doesn't read, or null when it does or has none. */
function agentChoiceProblem(given: readonly string[]): string | null {
  const choice = readAgentChoice(fillPlaceholders(given, sampleFor))
  if ('error' in choice) return choice.error
  return choice.by === 'name' ? agentNameProblem(choice.name) : null
}

/** Why the command line wouldn't read these words, or null when it would. */
export function argumentsProblem(given: readonly string[]): string | null {
  const chosen = agentChoiceProblem(given)
  if (chosen !== null) return chosen
  // A line that asks for help or the version is answered before its command reads anything.
  if (printedOnly(given, '') !== null) return null
  const { command, args } = commandOf(given)
  if (!Object.hasOwn(READERS, command)) return `avow-sandbox has no command ${command}`
  return reading(READERS[command] as Reader, args).refused
}

/** The words the full help gives a command, which a sentence may name it by. */
function helpWords(command: string): ReadonlySet<string> {
  const start = HELP_ALL.search(new RegExp(`^ {2}${command}\\s`, 'm'))
  if (start === -1) return new Set()
  const rest = HELP_ALL.slice(start + command.length + 2)
  const end = rest.search(/^ {2}\S/m)
  return new Set((end === -1 ? rest : rest.slice(0, end)).match(/[a-z][a-z-]*/g))
}

/** A flag no command takes, which shows how a reader answers a flag it doesn't know. */
const NO_SUCH_FLAG = '--zz-no-such-flag'

/** What a reader made of some arguments, with one flag's own name taken out of it. */
const madeOf = (read: Reader, args: string[], flag: string): string =>
  reading(read, args).said.replaceAll(flag, '<flag>')

const taken = new Map<string, boolean>()

/**
 * Whether a command takes a flag, asked of the command's own reader. The reader is given the flag
 * and then a flag no command has, after each word the command could open with and beside each
 * flag in `alongside`, and the flag is one it takes when it makes something different of the two
 * anywhere. So nothing here lists a command's flags.
 */
export function commandTakesFlag(
  command: string,
  flag: string,
  alongside: readonly string[] = [],
): boolean {
  // Which agent a line acts on is named before any command.
  if (AGENT_FLAGS.includes(flag)) return true
  // Every command answers these with words and does nothing else.
  if (printedOnly([command, flag], '') !== null) return true
  const key = [command, flag, ...alongside].join(' ')
  const known = taken.get(key)
  if (known !== undefined) return known
  const read = Object.hasOwn(READERS, command) ? (READERS[command] as Reader) : null
  const opens: string[][] = [
    [],
    [HASH],
    ['sample'],
    ['add', MCP_CLIENTS[0]],
    ...[...helpWords(command)].map((word) => [word]),
    ...alongside.flatMap((other) => [
      [other, 'sample'],
      [other, '1'],
    ]),
  ]
  const values: string[][] = [[], ['1'], ['x'], [`0x${'12'.repeat(20)}`]]
  const takes =
    read !== null &&
    opens.some((open) =>
      values.some(
        (value) =>
          madeOf(read, [...open, flag, ...value], flag) !==
          madeOf(read, [...open, NO_SUCH_FLAG, ...value], NO_SUCH_FLAG),
      ),
    )
  taken.set(key, takes)
  return takes
}

/**
 * The flags of a whole line that its command reads on past: each one whose place a flag no
 * command has could take with the reader making the same of the line.
 */
function passedOver(words: readonly string[]): string[] {
  if (printedOnly(words, '') !== null) return []
  const { command, args } = commandOf(words)
  const read = Object.hasOwn(READERS, command) ? (READERS[command] as Reader) : null
  if (read === null) return []
  return args.filter((word, at) => {
    if (!/^--[a-z][a-z-]*$/.test(word)) return false
    const swapped = args.map((other, i) => (i === at ? NO_SUCH_FLAG : other))
    return madeOf(read, args, word) === madeOf(read, swapped, NO_SUCH_FLAG)
  })
}

/** The flags a run of words gives a command that the command doesn't take, as they're written. */
function strayFlags(words: readonly string[]): string[] {
  if (printedOnly(words, '') !== null) return []
  const { command, args } = commandOf(words)
  const flags = args.flatMap((word) => /^--[a-z][a-z-]*/.exec(word)?.[0] ?? [])
  return flags.filter(
    (flag) =>
      !commandTakesFlag(
        command,
        flag,
        flags.filter((other) => other !== flag),
      ),
  )
}

/**
 * Whether a code span only names a command, as in "run `avow-sandbox offer search` with a budget"
 * or "`avow-sandbox want --tender`": bare words, each one the full help gives that command, and
 * flags the command takes, with no value.
 */
export function namesCommand(words: readonly string[]): boolean {
  const [first] = words
  if (first === undefined) return false
  const { command, args: rest } = commandOf(words)
  if (!Object.hasOwn(READERS, command)) return false
  const known = helpWords(command)
  return rest.every((word) =>
    word.startsWith('--')
      ? commandTakesFlag(
          command,
          word,
          rest.filter((other) => other.startsWith('--') && other !== word),
        )
      : /^[a-z][a-z-]*$/.test(word) && known.has(word),
  )
}

/** The words of a command among other text, up to where its sentence or clause ends. */
const clauseOf = (words: readonly string[]): string[] => {
  const aside = words.findIndex((word) => word.startsWith('('))
  const own = aside === -1 ? [...words] : words.slice(0, aside)
  const end = own.findIndex((word) => /[.,;:?!]$/.test(word))
  return end === -1 ? own : [...own.slice(0, end), (own[end] as string).replace(/[.,;:?!]+$/, '')]
}

/**
 * Why the command line wouldn't read a line a page shows, or null when it would. A line whose
 * command is itself a placeholder stands for any command, so nothing reads past the agent it names. A line in a shell
 * block is read whole, and every flag in it has to be one its command takes, which also catches
 * a flag a lenient reader would pass over. A code span is read the same way, unless it only names
 * a command. Among other text, where nothing says where the line ends, the command has to be one
 * there is and each flag before the clause ends one it takes.
 */
export function commandProblem(command: DocCommand): string | null {
  if (commandOf(command.words).command.startsWith('<')) return agentChoiceProblem(command.words)
  if (command.from === 'text') {
    const words = clauseOf(command.words)
    const chosen = agentChoiceProblem(words)
    if (chosen !== null) return chosen
    const { command: named } = commandOf(words)
    if (!Object.hasOwn(READERS, named)) return `avow-sandbox has no command ${named}`
    const [stray] = strayFlags(words)
    return stray === undefined ? null : `${named} takes no ${stray}`
  }
  const filled = fillPlaceholders(command.words, sampleFor)
  const problem = argumentsProblem(filled)
  if (problem !== null) {
    return command.from === 'span' && namesCommand(command.words) ? null : problem
  }
  const [stray] = passedOver(filled)
  return stray === undefined
    ? null
    : `${commandOf(filled).command} takes no ${stray}, and reads on past it`
}

// The flags a page names away from any command line.

/** A flag a sentence or a table row names, with the command the row or the sentence is about. */
export interface NamedFlag {
  page: string
  line: number
  flag: string
  /** The commands the flag could be one of: the row's own, and any named before it. */
  commands: string[]
  /** The other flags the same line names, which the flag may only be read beside. */
  alongside: string[]
  /**
   * Whether the line gives the flag to a command: in the command's own table row, or right after
   * it, as in "with `--payee`" or "or its `--payee`". Any other may be another program's, so it's
   * listed where no command before it takes it, and never failed.
   */
  tied: boolean
  /** Whether the words just before it say it's another program's, such as Node's, which nothing reads. */
  elsewhere: boolean
}

/** Words just before a flag that give it to a program that isn't `avow-sandbox`. */
const ANOTHER_PROGRAM = /\b(?:node|npm|pnpm|git|docker|curl|pm2)(?:'s)?\b[^.`]{0,30}$/i

/** The words that may stand between a command and a flag given to it, or between two such flags. */
const GIVES =
  /^(?:[\s,]|\b(?:with|without|and|or|its|it|the|a|an|takes?|which|that|also|plus|both|either|then|add|adding|give|given|flags?|options?|as)\b|<[^<>]*>)*$/

/** The command a code span names, as `avow-sandbox want` or a table's `offer publish` does. */
const commandIn = (span: string, bare: boolean): string | null => {
  const named =
    /(?:^|\s)(?:npx\s+)?avow-sandbox(?:@\S+)?\s+(?:--(?:agent|dir)\s+\S+\s+)?([a-z][a-z-]*)/.exec(
      span,
    )?.[1]
  const first = named ?? (bare ? /^([a-z][a-z-]*)(?:\s|$)/.exec(span)?.[1] : undefined)
  return first !== undefined && Object.hasOwn(READERS, first) ? first : null
}

/**
 * Every flag a page names in a code span of its own, in a sentence or a table. In a table whose
 * rows open with a command, a flag is the row's command's. Anywhere, it may be a command's that a
 * span before it on the line names with `avow-sandbox`, and `tied` says whether the line gives it
 * to that one. The run reports the ones held to no command.
 */
export function namedFlags(page: DocPage): NamedFlag[] {
  const found: NamedFlag[] = []
  for (const block of page.blocks) {
    if (block.kind !== 'prose' || isHypothetical(block)) continue
    block.lines.forEach((content, at) => {
      const row = /^\|\s*`([^`]+)`\s*\|/.exec(content)?.[1]
      const rowCommand = row === undefined ? null : commandIn(row, true)
      const before: string[] = rowCommand === null ? [] : [rowCommand]
      // Where the last command, or the last flag given to one, ended on the line.
      let given: number | null = null
      for (const span of content.matchAll(/`([^`]+)`/g)) {
        const text = span[1] as string
        const flag = /^(--[a-z][a-z-]*)/.exec(text)?.[1]
        if (flag === undefined) {
          const named = commandIn(text, false)
          if (named !== null && !before.includes(named)) before.push(named)
          if (named !== null) given = span.index + span[0].length
          continue
        }
        const tied =
          rowCommand !== null || (given !== null && GIVES.test(content.slice(given, span.index)))
        if (tied) given = span.index + span[0].length
        found.push({
          page: page.path,
          line: block.line + at,
          flag,
          commands: [...before],
          alongside: [],
          tied,
          elsewhere: ANOTHER_PROGRAM.test(content.slice(0, span.index)),
        })
      }
      // Each flag a line names may be one its command reads only beside another the line names.
      const here = found.filter((f) => f.line === block.line + at)
      for (const f of here) {
        f.alongside = [...new Set(here.map((o) => o.flag).filter((flag) => flag !== f.flag))]
      }
    })
  }
  return found
}

/** Whether a command the line names before a flag takes it. */
export const isTaken = (named: NamedFlag): boolean =>
  named.commands.some((c) => commandTakesFlag(c, named.flag, named.alongside))

/** Why a named flag is none of its commands', or null when one takes it or the line gives it to none. */
export const namedFlagProblem = (named: NamedFlag): string | null =>
  named.elsewhere || !named.tied || isTaken(named)
    ? null
    : `${named.commands.join(' and ')} ${named.commands.length === 1 ? 'takes' : 'take'} no ${named.flag}`

// How much of what the pages show is read.

/** What a run read of the pages' command lines, and what it passed over, each with where it is. */
export interface CommandCoverage {
  /** Lines of shell blocks, and how many are `avow-sandbox` lines the command line's readers read. */
  shellLines: number
  shellLinesRead: number
  /** The other programs' lines in shell blocks, by program, which nothing here reads. */
  otherPrograms: Record<string, number>
  /** Code spans that hold an `avow-sandbox` command, and how many give arguments a reader read. */
  spans: number
  spansRead: number
  /** Commands among other text, which are held to their name and flags alone. */
  inText: number
}

/** A shell line's program, past a leading `npx`, `pnpm exec` or environment setting. */
const programOf = (line: string): string => {
  const words = shellWords(line).filter((word) => !/^[A-Z_][A-Z0-9_]*=/.test(word))
  const [first, second] = words
  if (first === 'npx')
    return (words.find((w, i) => i > 0 && !w.startsWith('-')) ?? first).replace(/@.*$/, '')
  return first === 'pnpm' && second !== undefined
    ? `pnpm ${second}`
    : (first ?? '').replace(/^\(/, '')
}

export function commandCoverage(pages: readonly DocPage[]): CommandCoverage {
  const coverage: CommandCoverage = {
    shellLines: 0,
    shellLinesRead: 0,
    otherPrograms: {},
    spans: 0,
    spansRead: 0,
    inText: 0,
  }
  for (const page of pages) {
    for (const command of pageCommands(page)) {
      if (command.from === 'text') coverage.inText += 1
      if (command.from === 'block') coverage.shellLinesRead += 1
      if (command.from !== 'span') continue
      coverage.spans += 1
      if (commandOf(command.words).command.startsWith('<') || namesCommand(command.words)) continue
      coverage.spansRead += 1
    }
    for (const block of page.blocks) {
      if (block.kind !== 'code' || !SHELLS.includes(block.lang) || isHypothetical(block)) continue
      let carried = false
      for (const line of block.lines) {
        // A line that carries on from the one before is part of that line.
        const continues = carried
        carried = /\\\s*$/.test(line)
        if (continues || line.trim() === '' || line.trim().startsWith('#')) continue
        coverage.shellLines += 1
        const ours = [...line.matchAll(COMMAND)].length > 0
        if (ours) continue
        // A line that names no program, such as the end of a heredoc, counts as its own kind.
        const program = programOf(line) || 'no program'
        coverage.otherPrograms[program] = (coverage.otherPrograms[program] ?? 0) + 1
      }
    }
  }
  return coverage
}
