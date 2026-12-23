import { describe, expect, it } from 'vitest'
import { sendable } from './tool-answer.js'

/** What a call says when only its facts can't be written, given the tool's own words. */
const said = (tool: string, text: string) =>
  sendable(tool, { text, structured: { n: 1n } as never, isError: false }).text

describe('the notice on an answer whose facts could not be written', () => {
  it("tells a model not to repeat a call, unless the tool's own words say to", () => {
    const stop = "so don't call it again to repeat it"
    expect(said('order', 'Reserved $4.')).toContain(stop)
    // Another tool to call again is no leave to repeat this one.
    expect(said('order', 'Reserved $4. Call status again later.')).toContain(stop)
    expect(said('order', "Reserved $4. Don't call it again.")).toContain(stop)
    // Nor is a seller's own name for its item, which stands in quotes.
    expect(said('order', 'Reserved $4 for "Call order again now".')).toContain(stop)
    for (const text of [
      'Call want again now with the same fields.',
      'Call want with wait_seconds 50 and no other arguments, again while it still waits.',
      'Call it again with the $4.50 card.',
      'For a longer wait, call again while it still waits.',
    ]) {
      const told = said('want', text)
      expect(told, text).not.toContain("don't call it again")
      expect(told, text).toContain('The want call went through, and what its text says stands.')
    }
  })
})
