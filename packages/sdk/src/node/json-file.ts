import { readFileSync } from 'node:fs'

/** Reads a file by its path, which a test stands in for. */
export type ReadFile = (path: string) => string

const fromDisk: ReadFile = (path) => readFileSync(path, 'utf8')

/** The one JSON object a file named on `command`'s line holds, or a RangeError that says why not. */
export function jsonObjectIn(
  path: string,
  command: string,
  readFile: ReadFile = fromDisk,
): Record<string, unknown> {
  let json: unknown
  try {
    json = JSON.parse(readFile(path))
  } catch {
    throw new RangeError(`${path} isn't a JSON file ${command} can read`)
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new RangeError(`${path} has to hold one JSON object`)
  }
  return json as Record<string, unknown>
}
