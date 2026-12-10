/**
 * What a live file's failures were, read from the report vitest's `json` reporter writes, and kept
 * small enough to hand from the job that ran them to the job that opens an issue about them.
 *
 * A failure is the test's full name and the first lines of its error, with the stack left out. A
 * file that failed before any test ran, such as one whose import threw, is one failure named after
 * the file, with the error vitest gave for it.
 */

/** How many lines of one error are kept. The first few say what broke, and the rest is a stack. */
export const ERROR_LINES = 6

/** How long one kept line may be. An error can print a whole commitment on one line. */
export const LINE_LENGTH = 300

/** How many failures of one file are kept, so a file where everything failed stays readable. */
export const FAILURES_PER_FILE = 10

// Colour codes a terminal draws, which mean nothing in an issue.
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape byte is what's matched
const ANSI = /\u001b\[[0-9;]*[a-zA-Z]/g

/** The first lines of an error, without colour codes, blank lines or the stack under it. */
export function firstErrorLines(message) {
  return String(message ?? '')
    .replace(ANSI, '')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '' && !/^\s*at\s/.test(line))
    .slice(0, ERROR_LINES)
    .map((line) => (line.length > LINE_LENGTH ? `${line.slice(0, LINE_LENGTH - 3)}...` : line))
}

/**
 * Every failure in a vitest JSON report, as `{ name, lines }`. A report that isn't one, or that
 * couldn't be read, gives an empty list, and the caller still has the file's outcome.
 */
export function failuresIn(report, file) {
  const results = Array.isArray(report?.testResults) ? report.testResults : []
  const failures = results.flatMap((result) => {
    const failed = (Array.isArray(result.assertionResults) ? result.assertionResults : []).filter(
      (a) => a.status === 'failed',
    )
    if (failed.length === 0 && result.status === 'failed') {
      return [{ name: file, lines: firstErrorLines(result.message) }]
    }
    return failed.map((a) => ({
      name: a.fullName || a.title || file,
      lines: firstErrorLines((a.failureMessages ?? []).join('\n')),
    }))
  })
  return failures.slice(0, FAILURES_PER_FILE)
}
