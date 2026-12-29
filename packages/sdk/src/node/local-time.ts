import { existsSync } from 'node:fs'
import { isTimeZone, offsetsOf } from '../sandbox/time-words.js'
import { awayFromPerson, type BrowserPlace, clientAway } from './open-approval.js'

/**
 * The time zone of the person's computer, the one rule for it: a want's delivery is read in it when
 * its person named none, so "by Friday" costs no question, and what an agent committed them to is
 * told in it. It's the zone of the computer the agent runs on, and only where that computer is the
 * one its person is at. Anywhere else, such as over SSH, in CI, in a container or on a hosted
 * server, the clock says nothing of the person, so nothing is guessed: a want says it
 * needs the offset, and an answer stays in UTC.
 */

/** Settings a hosted workspace or a development container sets, whose clock is its own. */
const HOSTED = ['CODESPACES', 'REMOTE_CONTAINERS', 'GITPOD_WORKSPACE_ID'] as const

/** Settings a container's own manager gives what runs in it: podman, LXC, systemd or Kubernetes. */
const CONTAINER_ENV = ['container', 'KUBERNETES_SERVICE_HOST'] as const

/** Files only a container holds: Docker's, podman's, and the one systemd writes for any other. */
const CONTAINER_FILES = ['/.dockerenv', '/run/.containerenv', '/run/systemd/container'] as const

/**
 * Whether this is a Linux container. It keeps a clock of its own, UTC unless someone set it, and
 * may still draw on the display of the desktop around it.
 */
const inContainer = (
  { platform, env }: Pick<BrowserPlace, 'platform' | 'env'>,
  exists: (path: string) => boolean,
): boolean =>
  platform === 'linux' &&
  (CONTAINER_ENV.some((name) => env[name]) || CONTAINER_FILES.some((path) => exists(path)))

/**
 * The zone of the computer a command runs on, or null where it may not be the person's or names no
 * zone, as an empty `TZ` leaves it. `exists` says whether a file is there, which a test replaces.
 */
export function commandZone(
  place: Pick<BrowserPlace, 'platform' | 'env'>,
  exists: (path: string) => boolean = existsSync,
): string | null {
  const away = awayFromPerson(place) !== null || HOSTED.some((name) => place.env[name])
  if (away || inContainer(place, exists)) return null
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return isTimeZone(zone) ? zone : null
}

/**
 * The zone of the computer an MCP server runs on, or null where it may not be the person's. A
 * client not known as one a person works in may run agents anywhere, so it gets none, and one that
 * passes on chats from other devices gets it only while someone is using this computer.
 */
export const mcpZone = (place: BrowserPlace, exists?: (path: string) => boolean): string | null => {
  const zone = commandZone(place, exists)
  return zone === null || clientAway(place) !== null ? null : zone
}

/** A day alone, or a day and a time, with no offset. */
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/

const MINUTE = 60_000
const DAY = 86_400_000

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
  const zoneAt = offsetsOf(zone)
  const offsetAt = (ms: number) => zoneAt(BigInt(ms) / 1000n)
  const near = [offsetAt(shown - DAY), offsetAt(shown + DAY)]
  const real = near.filter((o) => offsetAt(shown - o * MINUTE) === o)
  // A larger offset is an earlier moment. In the hour the clocks skip, the offset before stands.
  const offset =
    real.length === 0 ? (near[0] as number) : wholeDay ? Math.min(...real) : Math.max(...real)
  const abs = Math.abs(offset)
  return `${local}${offset < 0 ? '-' : '+'}${two(Math.floor(abs / 60))}:${two(abs % 60)}`
}
