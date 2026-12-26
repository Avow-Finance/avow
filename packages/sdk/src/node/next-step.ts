import {
  isReasonCode,
  REASON_GUIDE,
  type ReasonCode,
  reasonUrl,
  refusalNextStep,
} from '@avow-finance/spec'
import { REVOKED_KEY_LEAD, STOPPED_AGENT } from '../sandbox/key-standing.js'
import type { ToolAnswer } from './tool-answer.js'

/**
 * What a refusal's output ends with, from the MCP server and the command line alike: what to do
 * next about its reason code, and where the docs describe that code. It adds words after the
 * refusal's own and changes no reason code, status or check.
 */

/** How far down an error's causes the code is looked for. */
const CAUSES_READ = 4

/**
 * The reason code a thrown refusal carries, as `reason` or `code`, on the error or on what caused
 * it. Null for an error that names none, such as a file the system couldn't read.
 */
export function refusalCodeOf(error: unknown): ReasonCode | null {
  let at = error
  for (let depth = 0; at instanceof Error && depth < CAUSES_READ; depth++) {
    const { reason, code } = at as { reason?: unknown; code?: unknown }
    for (const named of [reason, code]) {
      if (typeof named === 'string' && isReasonCode(named) && named !== 'approved') return named
    }
    at = at.cause
  }
  return null
}

/**
 * A refusal's words with the next step for its code after them, on a line of its own. The words
 * come back as they are for no code, for a code the spec doesn't list and when they already end
 * with the step. A stopped agent hears that it was stopped in place of the refusal's words, since
 * each call would word it as a limit or a failure of its own, and none of those can be put right.
 */
export function withNextStep(text: string, code: string | null | undefined): string {
  const step = refusalNextStep(code)
  if (step === null || text.includes(step)) return text
  // A funded order's own words say what's reserved beside that it was stopped, so they stay.
  const told = text.startsWith(REVOKED_KEY_LEAD) || text.includes(STOPPED_AGENT)
  const said = code === 'agent.revoked' && !told ? STOPPED_AGENT : text
  return `${said}\n\n${step}`
}

/** The next step as a tool's structured answer carries it: the code, what to do and its docs. */
export const nextStepFacts = (code: ReasonCode) => ({
  code,
  whatToDo: REASON_GUIDE[code].next,
  docs: reasonUrl(code),
})

/**
 * A tool's answer to a refusal, with the next step for its code after its text and beside its
 * facts, as `nextStep`. Everything else in the answer stays as it was.
 */
export function refusedAnswer(answer: ToolAnswer, code: string | null | undefined): ToolAnswer {
  if (!code || !isReasonCode(code) || refusalNextStep(code) === null) return answer
  return {
    ...answer,
    text: withNextStep(answer.text, code),
    structured: { ...answer.structured, nextStep: nextStepFacts(code) },
  }
}
