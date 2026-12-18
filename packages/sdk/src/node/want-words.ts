import { SETUP_ASKED_WORDS_RULE, setupAskedWordsJson } from '@avow-finance/spec'
import type { Want } from '../sandbox/want.js'
import { readAskedQuantity, wantReading } from '../sandbox/want-reading.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * How the MCP server's `want` and `avow-sandbox want` take the person's request in the agent's own
 * words, check that the want's quantity accounts for its counts and length of time, and say back
 * how the agent read it before anything is sent.
 */

/** The field `want` takes the person's request in, for every new want. */
export const WANT_WORDS_PROPERTY = {
  asked_in_words: {
    type: 'string',
    description:
      "Your person's request in one short line of your own words, with every count and length of time they said, such as 8 H100s for 24 hours by Friday, no more than $400. Give it with every new want. The quantity is checked against it before anything is sent, and when your person has no Avow business yet their setup page opens with it in quotes as your words, beside the seller's terms, so say what they asked and nothing else. Plain text on one line, at most 160 characters",
  },
} as const

/** What the model does with the reading line, said right after it. */
export const READING_SAYS =
  "The line above is how this agent read your person's want. Tell it to them as it is, before the rest, so they can catch a misreading."

/** What a want with no words for the person's request hears, since its quantity can't be checked. */
export const ASK_FOR_WORDS =
  "Give asked_in_words with your person's request in one short line, such as 8 H100s for 24 hours by Friday, no more than $400, so this agent can check the quantity against it. Nothing was booked or sent."

/** A want's words, read and checked, with the line saying how the agent read the want. */
export type WantWords =
  | { ok: true; reading: string; words?: string }
  | { ok: false; answer: ToolAnswer }

const refused = (text: string, reason: string): WantWords => ({
  ok: false,
  answer: { text, structured: { status: 'restate', reason }, isError: true },
})

/**
 * Reads `words`, the agent's one-line phrasing of the person's request, against `want`. Where the
 * words are `required`, a want without them is refused, so a model can't leave the check out. The
 * reading splits the quantity into a count and a length of time when the words gave both.
 */
export function readWantWords(want: Want, words: unknown, required: boolean): WantWords {
  if (words === undefined || words === null) {
    return required
      ? refused(ASK_FOR_WORDS, 'want.words_missing')
      : { ok: true, reading: wantReading(want, null) }
  }
  const parsed = setupAskedWordsJson.safeParse(words)
  if (!parsed.success) {
    return refused(
      `asked_in_words can't be used. ${SETUP_ASKED_WORDS_RULE}.`,
      'want.words_unreadable',
    )
  }
  const read = readAskedQuantity(want, parsed.data)
  if ('problem' in read) return refused(read.problem.detail, read.problem.code)
  return { ok: true, reading: wantReading(want, read.split), words: parsed.data }
}

/** An answer led by the reading line and what the model does with it. */
export const withReading = (answer: ToolAnswer, reading: string): ToolAnswer => ({
  ...answer,
  text: `${reading}\n\n${READING_SAYS}\n\n${answer.text}`,
  structured: { ...answer.structured, reading },
})
