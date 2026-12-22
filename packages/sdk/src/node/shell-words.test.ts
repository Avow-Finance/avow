import { describe, expect, it } from 'vitest'
import { windowsLine } from './shell-words.js'

describe("a command line for Windows' command shell", () => {
  it('leaves plain words alone, and keeps a path with spaces as one word', () => {
    expect(windowsLine(['claude', 'mcp', '--', 'C:\\Program Files\\nodejs\\node.exe'])).toBe(
      'claude mcp -- ^"C:\\Program^ Files\\nodejs\\node.exe^"',
    )
  })

  it('escapes quotes, the backslashes before them and what the shell would act on', () => {
    expect(windowsLine(['{"a":"b c"}'])).toBe('^"{\\^"a\\^":\\^"b^ c\\^"}^"')
    expect(windowsLine(['a \\\\"b'])).toBe('^"a^ \\\\\\\\\\^"b^"')
    expect(windowsLine(['a & b%PATH%', 'x y\\'])).toBe('^"a^ ^&^ b^%PATH^%^" ^"x^ y\\\\^"')
  })
})
