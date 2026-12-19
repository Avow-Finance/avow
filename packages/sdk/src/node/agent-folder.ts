import { REASON_GUIDE } from '@avow-finance/spec'
import { CONNECT_FIRST } from '../sandbox/mailbox-context.js'
import { ASK_FOR_SELLER_MANDATE } from '../sandbox/seller-mandate.js'
import { COMMAND_AVAILABILITY } from './availability.js'
import { TERMS_COMMAND } from './guided-bargain.js'
import { PUBLISH_FIRST } from './guided-setup.js'
import { shellWord } from './shell-words.js'
import { ASK_CHANGE_FROM_FILE } from './want.js'

/**
 * An MCP client can start the server from any folder, while every `avow-sandbox` command acts on
 * the folder it runs in. So each command line the server gives a model names the agent's folder,
 * and the server's instructions say which folder that is.
 */

const COMMANDS = Object.keys(COMMAND_AVAILABILITY)
  .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|')

/**
 * A command line of the sandbox's command, with or without `npx` and a version, that starts no
 * `cd` of its own yet.
 */
const COMMAND_LINE = new RegExp(
  `(?<!&& )(?<!npx )(?<![\\w/@-])(?:npx )?avow-sandbox(@[^\\s]+)? (?=(?:${COMMANDS})\\b)`,
  'g',
)

/**
 * The text with each command line it gives starting in the agent's folder, as
 * `cd <dir> && npx avow-sandbox ...`, so it acts on that agent wherever the model's shell is.
 */
export function inAgentFolder(dir: string, text: string): string {
  return text.replace(
    COMMAND_LINE,
    (_whole, version: string | undefined) =>
      `cd ${shellWord(dir)} && npx avow-sandbox${version ?? ''} `,
  )
}

/** What the server's instructions say about the folder its agent is kept in. */
export function agentFolderInstructions(dir: string): string {
  return `This server acts as the agent kept in ${dir}, whichever folder your client runs in, and "this folder" in its tools and answers means that one. Every npx avow-sandbox command acts on the folder it runs in, so run one as cd ${shellWord(dir)} && npx avow-sandbox <command>, as the command lines in the answers already read.`
}

/** Every string in a value as `inAgentFolder` writes it, everything else as it is. */
export function stringsInAgentFolder<T>(dir: string, value: T): T {
  if (typeof value === 'string') return inAgentFolder(dir, value) as T
  if (Array.isArray(value)) return value.map((v) => stringsInAgentFolder(dir, v)) as T
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, stringsInAgentFolder(dir, v)]),
    ) as T
  }
  return value
}

/**
 * The SDK's own words that carry a command line into an MCP answer, each exactly as the SDK writes
 * it. An answer also holds words the SDK didn't write, such as an offer's name and summary and the
 * offer itself as JSON to hand a buyer whole, and those must reach the model as they are, so only
 * these are rewritten.
 */
export const SDK_COMMAND_WORDS: readonly string[] = [
  ASK_FOR_SELLER_MANDATE,
  TERMS_COMMAND,
  PUBLISH_FIRST,
  ASK_CHANGE_FROM_FILE,
  CONNECT_FIRST,
  ...Object.values(REASON_GUIDE).map((g) => g.next),
]
  .filter((words, i, all) => inAgentFolder('/', words) !== words && all.indexOf(words) === i)
  // The longest first, so words that hold shorter ones are rewritten whole.
  .sort((a, b) => b.length - a.length)

/** Any of the SDK's words, the longest first, found in one pass so none is rewritten twice. */
const SDK_WORDS = new RegExp(
  SDK_COMMAND_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'),
  'g',
)

/**
 * Text with the spans between double quotes kept apart, since a name another party wrote reaches
 * an answer in double quotes and every string in JSON sits between them. A backslash inside one
 * escapes the next character, as JSON writes a quote inside a string.
 */
function quotedSpans(text: string): { text: string; quoted: boolean }[] {
  const parts: { text: string; quoted: boolean }[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    if (text[i] !== '"') {
      i++
      continue
    }
    if (i > start) parts.push({ text: text.slice(start, i), quoted: false })
    let end = i + 1
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
    end = Math.min(end + 1, text.length)
    parts.push({ text: text.slice(i, end), quoted: true })
    start = end
    i = end
  }
  if (start < text.length) parts.push({ text: text.slice(start), quoted: false })
  return parts
}

/**
 * An answer's text with the command lines in the SDK's own words starting in the agent's folder,
 * and everything else as it was: the words another party wrote, an offer's words and any JSON.
 */
export function answerInAgentFolder(dir: string, text: string): string {
  return quotedSpans(text)
    .map((part) =>
      part.quoted ? part.text : part.text.replace(SDK_WORDS, (words) => inAgentFolder(dir, words)),
    )
    .join('')
}
