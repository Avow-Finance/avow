import { describe, expect, it } from 'vitest'
import { IN_USE_FOR, type Read, someoneAtComputer } from './at-computer.js'

const UNLOCKED = '<plist><dict><key>IOConsoleUsers</key><array><dict></dict></array></dict></plist>'
const LOCKED =
  '<plist><dict><key>IOConsoleUsers</key><array><dict><key>CGSSessionScreenIsLocked</key>\n\t<true/></dict></array></dict></plist>'

/** A Mac answering each read, with null for one that fails. */
const mac =
  (o: { counted: string | null; held?: string | null; session?: string | null }): Read =>
  (command, args) =>
    command === '/usr/bin/osascript'
      ? o.counted
      : args.includes('IOHIDSystem')
        ? (o.held ?? null)
        : o.session === undefined
          ? UNLOCKED
          : o.session

describe('whether someone is at this computer', () => {
  it('is so while its keyboard or mouse was used in the last few minutes', () => {
    expect(someoneAtComputer('darwin', mac({ counted: '4.25\n' }))).toBe(true)
    expect(someoneAtComputer('darwin', mac({ counted: `${IN_USE_FOR + 1}\n` }))).toBe(false)
  })

  it("reads the system's other count where the first says nothing", () => {
    const held = (ns: string) => mac({ counted: null, held: `  | "HIDIdleTime" = ${ns}\n` })
    expect(someoneAtComputer('darwin', held('5000000000'))).toBe(true)
    expect(someoneAtComputer('darwin', held('900000000000'))).toBe(false)
  })

  it('is never so with the screen locked, or where nothing could be read', () => {
    expect(someoneAtComputer('darwin', mac({ counted: '1', session: LOCKED }))).toBe(false)
    expect(someoneAtComputer('darwin', mac({ counted: '1', session: null }))).toBe(false)
    expect(someoneAtComputer('darwin', mac({ counted: 'undefined' }))).toBe(false)
    expect(someoneAtComputer('darwin', mac({ counted: null }))).toBe(false)
  })

  it('is never said of another system, which is asked nothing', () => {
    const read: Read = () => {
      throw new Error('nothing is read')
    }
    expect(someoneAtComputer('win32', read)).toBe(false)
    expect(someoneAtComputer('linux', read)).toBe(false)
  })
})
