import {
  reasonUrl,
  SETUP_ASKED_WORDS_RULE,
  setupAskedWordsJson,
  type WantReason,
} from '@avow-finance/spec'
import { momentWords } from '../sandbox/time-words.js'
import type { Want } from '../sandbox/want.js'
import { timeUnitOf } from '../sandbox/want-numbers.js'
import { pickWordsProblem, type WantPick } from '../sandbox/want-pick.js'
import { readAskedQuantity, WantWordsRefused } from '../sandbox/want-quantity.js'
import { computerZoneReading, wantReading } from '../sandbox/want-reading.js'
import { meantQuestion, sellerWordsProblem, wordsMeaning } from '../sandbox/want-seller.js'
import { nextStepFacts, refusedAnswer } from './next-step.js'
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
      "Your person's request in one short line of your own words, with every count and length of time they said, such as 8 H100s for 24 hours by Friday, no more than $400. For a thing sold by time, say the total in the seller's unit too, such as 192 H100 hours (8 H100s for 24 hours). Give it with every new want. The quantity is held to it before anything is sent, and when your person has no Avow business yet their setup page opens with it in quotes as your words, beside the seller's terms, so say what they asked and nothing else. When they named who to buy from, keep it as from and the name, such as from Practice GPU Co. Plain text on one line, at most 160 characters",
  },
} as const

/**
 * What the model does with the reading line, said right after it. For an agent with authority the
 * line comes with what the want did, so it stops nothing by itself, and for a setup it comes
 * before the person approves.
 */
export const READING_SAYS = 'Tell your person the line above first, as it is.'

/** What a want with no words for the person's request hears, since its quantity can't be checked. */
export const ASK_FOR_WORDS =
  "Give asked_in_words with your person's request in one short line, such as 8 H100s for 24 hours by Friday, no more than $400, so this agent can check the quantity against it. Nothing was booked or sent."

/**
 * The line saying how the agent read a want, given the item of the offer it was checked against,
 * or null when no offer was read. A `what` that names no unit of time is said in its fit's unit,
 * so with no fit there's no line for it, since "192 H100s" would say what nobody asked for, but for
 * a delivery read in the computer's time zone, which is said by itself.
 */
export interface WantReadingFor {
  (fit: string): string
  (fit: string | null): string | null
}

/** Whether a want names its unit of time, so it can be read back whole before any offer is read. */
export const wantNamesUnit = (want: Pick<Want, 'what'>): boolean => timeUnitOf(want.what) !== null

/** `WantReadingFor` for `want`. */
function readingFor(want: Want): WantReadingFor {
  function say(fit: string): string
  function say(fit: string | null): string | null
  function say(fit: string | null): string | null {
    return fit === null && !wantNamesUnit(want) ? computerZoneReading(want) : wantReading(want, fit)
  }
  return say
}

/** A want's words, read and checked, with the line saying how the agent read the want. */
export type WantWords =
  | {
      ok: true
      reading: WantReadingFor
      /** The want carrying its words, without a `pick` they don't plainly say. */
      want: Want
      /** The `pick` left out of the want, with the refusal it gets where the person won't choose. */
      unsaid: { pick: WantPick; detail: string } | null
    }
  | { ok: false; answer: ToolAnswer }

/**
 * The answer a want hears when its words don't account for its quantity, or can't be read, with
 * the next step for its reason after its text and beside its facts, as every refusal carries it.
 */
export const restateAnswer = (text: string, reason: WantReason): ToolAnswer =>
  refusedAnswer({ text, structured: { status: 'restate', reason }, isError: true }, reason)

/** What a new want hears when the model didn't say whether its person named a seller, or null. */
export const sellerUnanswered = (seller: unknown): ToolAnswer | null =>
  seller !== undefined && seller !== null
    ? null
    : restateAnswer(
        'Say whom your person named to buy from in seller, exactly as they said it, or nobody named when they named no one, since nothing was booked or sent.',
        'want.seller_missing',
      )

/** `restateAnswer` for a refusal thrown where the want's fits were read, and null for any other error. */
export function restateFor(error: unknown): ToolAnswer | null {
  if (!(error instanceof WantWordsRefused)) return null
  const { detail, code, sellers } = error.problem
  const told = restateAnswer(detail, code)
  // The sellers a person has to choose between, for a client that shows its model the facts alone.
  return sellers
    ? { ...told, structured: { ...told.structured, sellers: sellers.map((s) => ({ ...s })) } }
    : told
}

/**
 * `restateFor` for a new want called with `args`. Where the seller's name was a short one that fits
 * one seller alone, it's one question for the person and the whole call to make once they say yes.
 * Nothing is taken from the short name itself, so the want books nobody until that call.
 */
export function restateCall(
  error: unknown,
  args: Record<string, unknown>,
  want: Want,
): ToolAnswer | null {
  const told = restateFor(error)
  const meant = error instanceof WantWordsRefused ? error.problem.meant : undefined
  if (!told || !meant) return told
  const words = setupAskedWordsJson.safeParse(wordsMeaning(want, meant))
  if (!words.success) return told
  // The ID's own digits must not read as a count the person never said.
  if (timeUnitOf(want.what) !== null && 'problem' in readAskedQuantity(want, words.data))
    return told
  const question = meantQuestion(meant)
  const call = {
    tool: 'want',
    arguments: { ...args, seller: meant.businessId, asked_in_words: words.data },
  }
  const whatToDo = `Ask your person this, as it is, and never answer it for them. ${question} Only once they say yes, call want with these arguments. ${JSON.stringify(call.arguments)} If they say no, ask which seller they mean.`
  return {
    ...told,
    text: `Nothing was booked or sent. ${whatToDo} More on want.seller_unclear at ${reasonUrl('want.seller_unclear')}`,
    structured: {
      ...told.structured,
      question,
      call,
      nextStep: { ...nextStepFacts('want.seller_unclear'), whatToDo },
    },
  }
}

/**
 * Reads `words`, the agent's one-line phrasing of the person's request, against `want`, and
 * answers the want carrying them, so whatever finds its fits holds each to the words too. Where
 * the words are `required`, a want without them is refused, so a model can't leave the check out.
 * A want that names its unit of time is checked here, before anything is read. A want that names
 * none is checked once its best fit says what it's sold by, and its reading says that fit's unit.
 * A `pick` the words don't plainly say is left out of the want and named in `unsaid`, and the caller
 * refuses the want for it unless the person will choose from the bookings on the setup page.
 */
export function readWantWords(want: Want, words: unknown, required: boolean): WantWords {
  if (words === undefined || words === null) {
    if (required) return { ok: false, answer: restateAnswer(ASK_FOR_WORDS, 'want.words_missing') }
    // A way to pick is the person's, so it needs their words even where a want's words are optional.
    const held = heldPick(want, undefined)
    return { ok: true, reading: readingFor(held.want), ...held }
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
  // A way to pick is held to the person's words as a quantity is, so the agent can't choose one.
  const held = heldPick(want, parsed.data)
  const carried = { ...held.want, words: parsed.data }
  const unsaidSeller = sellerWordsProblem(carried)
  if (unsaidSeller) {
    return { ok: false, answer: restateAnswer(unsaidSeller.detail, unsaidSeller.code) }
  }
  if (timeUnitOf(want.what) !== null) {
    const read = readAskedQuantity(want, parsed.data)
    if ('problem' in read) {
      return { ok: false, answer: restateAnswer(read.problem.detail, read.problem.code) }
    }
  }
  return { ok: true, reading: readingFor(carried), want: carried, unsaid: held.unsaid }
}

/** The want with its `pick` when `words` plainly say it, and without it, saying so, when they don't. */
function heldPick(want: Want, words: string | undefined): Pick<ReadWant, 'want' | 'unsaid'> {
  const detail = want.pick ? pickWordsProblem(want.pick, words) : null
  if (!want.pick || detail === null) return { want, unsaid: null }
  const { pick, ...rest } = want
  return { want: rest, unsaid: { pick, detail } }
}

type ReadWant = Extract<WantWords, { ok: true }>

/** What a want says of a `pick` it went on without, before what came of the choice. */
export const unsaidPickWords = (pick: WantPick): string =>
  `pick ${pick} was left out, since your person's words in asked_in_words don't plainly say to pick that way.`

/**
 * An answer led by the reading line and what the model does with it, or as it is with no line. An
 * answer for a booking ends with it instead.
 */
export const withReading = (answer: ToolAnswer, reading: string | null): ToolAnswer =>
  reading === null
    ? answer
    : {
        ...answer,
        // A booking's own lines say what was bought, so there the reading is the model's to keep.
        text:
          answer.structured.status === 'booked'
            ? `${answer.text} This agent read the want this way. ${reading}`
            : `${reading}\n\n${READING_SAYS}\n\n${answer.text}`,
        structured: { ...answer.structured, reading },
      }

/** What a want hears while another app that uses its folder books what its person approved. */
export const elsewhereWords = (until: bigint, offsetMinutes?: number): string =>
  `Another app that uses this folder took up the booking your person approved, so nothing more was sent. If that app closed, this one can carry the booking on at ${momentWords(until, offsetMinutes)} at the latest.`
