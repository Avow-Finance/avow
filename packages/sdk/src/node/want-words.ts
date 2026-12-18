import { SETUP_ASKED_WORDS_RULE, setupAskedWordsJson } from '@avow-finance/spec'
import type { Want } from '../sandbox/want.js'
import {
  readAskedQuantity,
  timeUnitOf,
  WantWordsRefused,
  wantReading,
} from '../sandbox/want-reading.js'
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
      "Your person's request in one short line of your own words, with every count and length of time they said, such as 8 H100s for 24 hours by Friday, no more than $400. For a thing sold by time, say the total in the seller's unit too, such as 192 H100 hours (8 H100s for 24 hours). Give it with every new want. The quantity is held to it before anything is sent, and when your person has no Avow business yet their setup page opens with it in quotes as your words, beside the seller's terms, so say what they asked and nothing else. Plain text on one line, at most 160 characters",
  },
} as const

/**
 * What the model does with the reading line, said right after it. For an agent with authority the
 * line comes with what the want did, so it stops nothing by itself, and for a setup it comes
 * before the person approves.
 */
export const READING_SAYS =
  "The line above is how this agent read your person's want. Tell it to them as it is, before the rest, so they see what was asked for in their name."

/** What a want with no words for the person's request hears, since its quantity can't be checked. */
export const ASK_FOR_WORDS =
  "Give asked_in_words with your person's request in one short line, such as 8 H100s for 24 hours by Friday, no more than $400, so this agent can check the quantity against it. Nothing was booked or sent."

/** A want's words, read and checked, with the line saying how the agent read the want. */
export type WantWords =
  | { ok: true; reading: string; want: Want }
  | { ok: false; answer: ToolAnswer }

/** The answer a want hears when its words don't account for its quantity, or can't be read. */
export const restateAnswer = (text: string, reason: string): ToolAnswer => ({
  text,
  structured: { status: 'restate', reason },
  isError: true,
})

/** `restateAnswer` for a refusal thrown where the want's fits were read, and null for any other error. */
export const refusedAnswer = (error: unknown): ToolAnswer | null =>
  error instanceof WantWordsRefused ? restateAnswer(error.problem.detail, error.problem.code) : null

/**
 * Reads `words`, the agent's one-line phrasing of the person's request, against `want`, and
 * answers the want carrying them, so whatever finds its fits holds each to the words too. Where
 * the words are `required`, a want without them is refused, so a model can't leave the check out.
 * A want that names its unit of time is checked here, before anything is read, and the reading
 * splits its quantity into a count and a length when the words gave both. A want that names none
 * is checked once its best fit says what it's sold by.
 */
export function readWantWords(want: Want, words: unknown, required: boolean): WantWords {
  if (words === undefined || words === null) {
    return required
      ? { ok: false, answer: restateAnswer(ASK_FOR_WORDS, 'want.words_missing') }
      : { ok: true, reading: wantReading(want, null), want }
  }
  const parsed = setupAskedWordsJson.safeParse(words)
  if (!parsed.success) {
    return {
      ok: false,
      answer: restateAnswer(
        `asked_in_words can't be used. ${SETUP_ASKED_WORDS_RULE}. Write your person's request again in one plain line and call want with it. Nothing was booked or sent.`,
        'want.words_unreadable',
      ),
    }
  }
  const carried = { ...want, words: parsed.data }
  if (timeUnitOf(want.what) === null) {
    return { ok: true, reading: wantReading(want, null), want: carried }
  }
  const read = readAskedQuantity(want, parsed.data)
  if ('problem' in read) {
    return { ok: false, answer: restateAnswer(read.problem.detail, read.problem.code) }
  }
  return { ok: true, reading: wantReading(want, read.split), want: carried }
}

/** An answer led by the reading line and what the model does with it. */
export const withReading = (answer: ToolAnswer, reading: string): ToolAnswer => ({
  ...answer,
  text: `${reading}\n\n${READING_SAYS}\n\n${answer.text}`,
  structured: { ...answer.structured, reading },
})
