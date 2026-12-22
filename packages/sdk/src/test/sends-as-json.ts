import { expect } from 'vitest'
import type { ToolAnswer } from '../node/tool-answer.js'

/** The answer, once it's shown that a client reading its JSON gets every fact as it was given. */
export function sendsAsJson(answer: ToolAnswer): ToolAnswer {
  expect(JSON.parse(JSON.stringify(answer.structured))).toEqual(answer.structured)
  return answer
}
