import { quotedSpans } from './quoted-spans.js'
import type { ToolAnswer } from './tool-answer.js'
import { TOOL_SET_OF } from './tool-sets.js'

/**
 * What answers name as the next call on a server that has only some of the tools, such as one that
 * serves a connected app. The SDK words its next steps for a server with them all, so here each one
 * becomes the call this server has for the same thing, and a step none of its tools takes says so.
 */

/** Whether a server has a tool, by name. */
export type HasTool = (name: string) => boolean

/**
 * The longest any call of a connected app takes, in milliseconds, whatever it still waits on. Some
 * apps give a call a minute, and what holds the call open may stop a little before that, so an
 * answer has to come first.
 */
export const CONNECTED_LIMIT_MS = 44_000

/** The longest a connected app's `request_status` waits for the person, in seconds. */
export const CONNECTED_WAIT = 35

/** The longest a connected app's call waits on a seller, or on an order or a bargain, in milliseconds. */
export const CONNECTED_STEP_MS = 20_000

/** The calls that carry work on, each with the one that does the same where a server lacks it. */
const CARRY_ON: readonly { lacks: string; uses: string; from: RegExp; to: string }[] = [
  {
    lacks: 'confirm_booking',
    uses: 'request_status',
    from: /\bconfirm_booking with request ([0-9a-f]{32})\b/g,
    to: `request_status with id $1 and wait_seconds ${CONNECTED_WAIT}`,
  },
  {
    lacks: 'negotiate',
    uses: 'order',
    from: /\bnegotiate with order ([0-9a-f]{32})\b/g,
    to: 'order with order $1',
  },
]

/** The step a refusal ends with where its usual one takes a tool this server lacks. */
const TELL_PERSON =
  "Tell your person what this answer says. This app can't change it, and only they change what it may do, on Avow with their passkey."

/** The tools with a name that is no plain word, which a text can only mean as a tool. */
const PLAINLY_TOOLS = Object.keys(TOOL_SET_OF).filter((name) => name.includes('_'))

/** An answer with its next steps in the calls this server has. Another business's words stay whole. */
export function inHostCalls(answer: ToolAnswer, has: HasTool): ToolAnswer {
  const own = (text: string) =>
    CARRY_ON.reduce((t, c) => (has(c.lacks) || !has(c.uses) ? t : t.replace(c.from, c.to)), text)
  const said = (text: string) =>
    quotedSpans(text)
      .map((part) => (part.quoted ? part.text : own(part.text)))
      .join('')
  const next = answer.structured.nextStep as { whatToDo?: unknown } | undefined
  const step = typeof next?.whatToDo === 'string' ? next.whatToDo : null
  const lacking = step !== null && PLAINLY_TOOLS.some((t) => !has(t) && step.includes(t))
  if (step === null || !lacking) return { ...answer, text: said(answer.text) }
  return {
    ...answer,
    text: said(answer.text.replace(step, TELL_PERSON)),
    structured: { ...answer.structured, nextStep: { ...next, whatToDo: TELL_PERSON } },
  }
}
