import { spawnSync } from 'node:child_process'

/**
 * Whether someone is at this computer now. Claude Desktop runs its servers on the computer it's
 * installed on, and a chat from a phone or a browser elsewhere can reach them through it, with
 * nothing in the call to say so. What the computer can say for itself is whether anyone used its
 * keyboard, mouse or trackpad in the last few minutes with the screen unlocked, so that's read.
 *
 * It says someone is there, never who, so it only decides whether a page that grants nothing opens
 * and whose clock a day is read by, which the answer always says. It reads when the last input was
 * and nothing about what it was. macOS alone answers here, and anything it can't read counts as
 * nobody there.
 */

/** How long after its last input a computer still counts as in use, in seconds. */
export const IN_USE_FOR = 180

/** Runs one of the system's own commands and answers what it printed, or null when it failed. */
export type Read = (command: string, args: readonly string[]) => string | null

const readSystem: Read = (command, args) => {
  const ran = spawnSync(command, [...args], {
    encoding: 'utf8',
    timeout: 2000,
    maxBuffer: 16 * 1024 * 1024,
    shell: false,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return ran.status === 0 ? ran.stdout : null
}

/**
 * Seconds since the last input from this Mac's own devices, as Core Graphics counts them. 1 is its
 * number for those devices, and the other is its number for input of any kind.
 */
const SINCE_INPUT =
  'ObjC.import("CoreGraphics"); $.CGEventSourceSecondsSinceLastEventType(1, 4294967295)'

/** Seconds since this Mac's last input, or null when neither of its two counts can be read. */
function idleSeconds(read: Read): number | null {
  const counted = read('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SINCE_INPUT])?.trim()
  if (counted && /^\d+(\.\d+)?(e-?\d+)?$/.test(counted)) return Number(counted)
  const held = read('/usr/sbin/ioreg', ['-c', 'IOHIDSystem'])
  const nanoseconds = /"HIDIdleTime"\s*=\s*(\d+)/.exec(held ?? '')?.[1]
  return nanoseconds === undefined ? null : Number(nanoseconds) / 1e9
}

/** Whether someone used this computer in the last `IN_USE_FOR` seconds, with its screen unlocked. */
export function someoneAtComputer(platform: NodeJS.Platform, read: Read = readSystem): boolean {
  if (platform !== 'darwin') return false
  const idle = idleSeconds(read)
  if (idle === null || idle > IN_USE_FOR) return false
  const session = read('/usr/sbin/ioreg', ['-n', 'Root', '-d1', '-a'])
  // The key is there only while the screen is locked, so a read without the session says nothing.
  if (!session?.includes('IOConsoleUsers')) return false
  return !/<key>CGSSessionScreenIsLocked<\/key>\s*<true\s*\/>/.test(session)
}
