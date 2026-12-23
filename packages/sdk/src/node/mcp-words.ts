import { KEY_STAYS, type McpWords } from './mcp-host.js'
import { quotedSpans } from './quoted-spans.js'

/** What a server that keeps no folder on a person's computer says in place of the folder's words. */
export interface PlaceWords extends Pick<McpWords, 'instructions' | 'keptIn' | 'anotherAgent'> {
  /** What stands for "this folder" in the middle of a sentence, such as "this connection". */
  here: string
  /** The sentence on who holds the agent's key, in place of the one on the person's computer. */
  keyStays: string
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/**
 * The wording for an agent kept somewhere other than a folder on its person's computer. Words another
 * business wrote reach an answer in double quotes, and those stay exactly as they are.
 */
export function placeWords(p: PlaceWords): McpWords {
  const own = (text: string) =>
    text
      .replaceAll(KEY_STAYS, () => p.keyStays)
      .replace(/\b([Tt])(?:his|he) (?:agent's )?folder\b/g, (_whole, t: string) =>
        t === 'T' ? capital(p.here) : p.here,
      )
  const all = <T>(value: T): T => {
    if (typeof value === 'string') return own(value) as T
    if (Array.isArray(value)) return value.map(all) as T
    if (typeof value === 'object' && value !== null) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, all(v)])) as T
    }
    return value
  }
  return {
    instructions: p.instructions,
    keptIn: p.keptIn,
    anotherAgent: p.anotherAgent,
    tool: all,
    answer: (text) =>
      quotedSpans(text)
        .map((part) => (part.quoted ? part.text : own(part.text)))
        .join(''),
    strings: all,
  }
}
