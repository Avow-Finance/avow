import { knownClient } from './agent-name.js'
import { awayFromPerson, type BrowserPlace } from './open-approval.js'

/**
 * The time zone a want's delivery is read in when its person named none, so "by Friday" costs no
 * question. It's the zone of the computer the agent runs on, and only where that computer is the
 * one its person is at. Anywhere else, such as over SSH, in CI, in a container or on a hosted
 * server, the clock says nothing of the person, so nothing is guessed and the want says it needs
 * the offset.
 */

/** Settings a hosted workspace or a development container sets, whose clock is its own. */
const HOSTED = ['CODESPACES', 'REMOTE_CONTAINERS', 'GITPOD_WORKSPACE_ID'] as const

/** The zone of the computer a command runs on, or null where it may not be the person's. */
export function commandZone(place: Pick<BrowserPlace, 'platform' | 'env'>): string | null {
  if (awayFromPerson(place) !== null || HOSTED.some((name) => place.env[name])) return null
  return Intl.DateTimeFormat().resolvedOptions().timeZone || null
}

/**
 * The zone of the computer an MCP server runs on, or null where it may not be the person's. A
 * client not known as one a person works in may run agents anywhere, so it gets none.
 */
export const mcpZone = (place: BrowserPlace): string | null =>
  knownClient(place.client) === null ? null : commandZone(place)

/** A day alone, or a day and a time, with no offset. */
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/

const MINUTE = 60_000
const DAY = 86_400_000

/** The minutes east of UTC a zone's clocks show at a moment in milliseconds. */
function offsetAt(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(at)
  const n = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value)
  const shown = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'))
  return Math.round((shown - at) / MINUTE)
}

const two = (n: number) => String(n).padStart(2, '0')

/**
 * A day or a time with no offset as the exact time it is in `zone`, with the offset in force then,
 * or null when it isn't one. A day alone ends at its last second. Where the clocks go back and a
 * time comes twice, a time given is the earlier one, so nothing arrives later than was asked, and a
 * day alone ends at the later.
 */
export function exactTimeIn(value: string, zone: string): string | null {
  const m = LOCAL.exec(value)
  if (!m) return null
  const wholeDay = m[4] === undefined
  const time = wholeDay ? '23:59:59' : `${m[4]}:${m[5]}:${m[6] ?? '00'}`
  const local = `${m[1]}-${m[2]}-${m[3]}T${time}`
  const shown = Date.parse(`${local}Z`)
  // A day no calendar holds rolls over in some engines, so it has to read back as it was given.
  if (Number.isNaN(shown) || new Date(shown).toISOString().slice(0, 19) !== local) return null
  const near = [offsetAt(shown - DAY, zone), offsetAt(shown + DAY, zone)]
  const real = near.filter((o) => offsetAt(shown - o * MINUTE, zone) === o)
  // A larger offset is an earlier moment. In the hour the clocks skip, the offset before stands.
  const offset =
    real.length === 0 ? (near[0] as number) : wholeDay ? Math.min(...real) : Math.max(...real)
  const abs = Math.abs(offset)
  return `${local}${offset < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
}
