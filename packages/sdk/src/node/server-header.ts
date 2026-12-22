/**
 * The first line of the MCP server's one-file build, which says its version and the sha256 of
 * every byte after that line. The build writes it and `lasting-server.ts` reads it, so a copy that
 * was cut short or changed is told from a whole one, whichever version is looking.
 */
export interface ServerHeader {
  /** The version as `major.minor.patch`. */
  version: string
  /** The sha256 of the file after its first line, in hex. */
  sha256: string
}

const HEADER = /^\/\/ avow-sandbox MCP server (\d+\.\d+\.\d+), sha256 ([0-9a-f]{64})$/

/** The header's line, without the newline that ends it. */
export function serverHeader(header: ServerHeader): string {
  const line = `// avow-sandbox MCP server ${header.version}, sha256 ${header.sha256}`
  if (!HEADER.test(line)) throw new RangeError(`${line} isn't a server header`)
  return line
}

/** The header a line holds, or null for any other line. */
export function readServerHeader(line: string): ServerHeader | null {
  const [, version, sha256] = HEADER.exec(line) ?? []
  return version === undefined || sha256 === undefined ? null : { version, sha256 }
}
