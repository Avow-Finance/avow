import { SANDBOX_CONSOLE_URL } from '../sandbox/connect.js'
import { quotedSpans } from './quoted-spans.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * How a server's answers name Avow's console. Every answer passes here as it leaves, so each link in
 * its text and its facts names the one console the server is given, and a link a person approves a
 * booking on comes with the code its page shows.
 */
export interface ConsoleLinks {
  /** The console's origin. */
  consoleUrl: string
  /** The code Avow's pages show for this agent, or null where the answer names none. */
  code: string | null
}

/** A link that opens one request on its signing page. */
const SIGNING = /https?:\/\/[^\s/"]+\/#sign-[0-9a-f]{32}\b/

/** Facts in a seller's own words. An offer's id is a hash of every one of them. */
const SELLERS: ReadonlySet<string> = new Set(['offer', 'item'])

const codeWords = (code: string) =>
  `Code: ${code}. Avow's page shows the same code, so check they match.`

export function withConsole(answer: ToolAnswer, { consoleUrl, code }: ConsoleLinks): ToolAnswer {
  // The address alone or the start of one of its links, and never a longer host that begins alike.
  const ours = new RegExp(
    `${SANDBOX_CONSOLE_URL.replaceAll('.', '\\.')}(?![\\w-]|\\.\\w|:\\d)`,
    'g',
  )
  const moved = (text: string) => text.replace(ours, consoleUrl)
  /** Another business's words, which stand in quotes, stay whole. */
  const own = (text: string, change: (t: string) => string) =>
    quotedSpans(text)
      .map((part) => (part.quoted ? part.text : change(part.text)))
      .join('')
  const facts = (value: unknown): unknown => {
    if (typeof value === 'string') return own(value, moved)
    if (Array.isArray(value)) return value.map(facts)
    if (value === null || typeof value !== 'object') return value
    const read = Object.fromEntries(
      Object.entries(value).map(([key, v]) => [key, SELLERS.has(key) ? v : facts(v)]),
    )
    const asks = typeof read.link === 'string' && SIGNING.test(read.link)
    return code !== null && asks ? { ...read, code } : read
  }
  // Beside the first link alone, since each one an answer names shows the same agent's code.
  let told = code === null
  const coded = (text: string) =>
    text.replace(new RegExp(`${SIGNING.source}\\.?`, 'g'), (link) => {
      if (told) return link
      told = true
      return `${link.replace(/\.$/, '')}. ${codeWords(code ?? '')}`
    })
  return {
    ...answer,
    text: own(answer.text, (text) => coded(moved(text))),
    structured: facts(answer.structured) as ToolAnswer['structured'],
  }
}
