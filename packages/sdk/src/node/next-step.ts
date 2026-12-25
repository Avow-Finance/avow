import {
  isReasonCode,
  REASON_GUIDE,
  type ReasonCode,
  reasonUrl,
  refusalNextStep,
} from '@avow-finance/spec'
import { budgetLink } from '../sandbox/connect.js'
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
 * with the step.
 */
export function withNextStep(text: string, code: string | null | undefined): string {
  const step = refusalNextStep(code)
  if (step === null || text.includes(step)) return text
  const page = personsPage(code)
  return page === null ? `${text}\n\n${step}` : `${text}\n\n${step}\n\n${page.words}`
}

/**
 * The console page where the agent's person acts on a refusal no request of the agent's can lift,
 * or null for a code with no such page. The link grants nothing, and the words say so.
 */
function personsPage(code: string | null | undefined): { link: string; words: string } | null {
  if (code !== 'business.over_budget') return null
  const link = budgetLink()
  return {
    link,
    words: `Send your person this link. It shows who used the budget and when room comes back, and it's where they change it with their passkey. The link grants nothing. ${link}`,
  }
}

/** The next step as a tool's structured answer carries it: the code, what to do and its docs. */
export const nextStepFacts = (code: ReasonCode) => {
  const page = personsPage(code)
  return {
    code,
    whatToDo: REASON_GUIDE[code].next,
    docs: reasonUrl(code),
    ...(page === null ? {} : { personsPage: page.link }),
  }
}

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
