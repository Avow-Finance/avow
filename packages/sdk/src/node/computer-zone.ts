import { type BrowserPlace, browserProblem } from './open-approval.js'

/**
 * The time zone of the computer the MCP server runs on, or null where it may not be the one its
 * person is at. It's read only where the approval page could open in front of them, so over SSH, in
 * CI and under a client nobody is known to work in, an answer stays in UTC.
 */
export const computerZone = (place: BrowserPlace): string | null =>
  browserProblem(place) === null ? Intl.DateTimeFormat().resolvedOptions().timeZone || null : null
