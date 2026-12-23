import { lstatSync, type Stats } from 'node:fs'

/**
 * The check on where Avow keeps the program that runs beside an agent's key. Another user who could
 * write there, or a link planted there, would choose what runs, so each step is this user's own
 * file or folder or the command stops.
 */

/** What a command says of a file under one of its own names that holds something else. */
export const foreignWords = (file: string): string =>
  `${file} holds something Avow's commands didn't write there, which could be an agent's key, so nothing in that folder was changed or deleted. Move it somewhere else, then run this again.`

const statOf = (path: string): Stats | null => {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Whether someone else could change what a path holds. Windows keeps a home folder to its user. */
function shared(stats: Stats, uid: number | undefined): boolean {
  return uid !== undefined && (stats.uid !== uid || (stats.mode & 0o022) !== 0)
}

/**
 * Whether the path is there, as this user's own `kind`. It throws, saying what to do, for a link,
 * another kind of thing, or one that belongs to or can be written by someone else.
 */
export function ownPath(
  path: string,
  kind: 'file' | 'folder',
  uid: number | undefined = process.getuid?.(),
): boolean {
  const stats = statOf(path)
  if (stats === null) return false
  if (stats.isSymbolicLink()) {
    throw new Error(`${path} is a link to somewhere else. Remove the link, then run this again.`)
  }
  if (kind === 'file' ? !stats.isFile() : !stats.isDirectory()) {
    throw new Error(`${path} isn't a ${kind}. Move it away, then run this again.`)
  }
  if (shared(stats, uid)) {
    throw new Error(
      stats.uid === uid
        ? `Other users of this computer can write to ${path}. Run chmod go-w on it, then run this again.`
        : `${path} belongs to another user, with the id ${stats.uid}, and this runs as ${uid}. Run this and your MCP client as that user, or set HOME to a folder of your own for both.`,
    )
  }
  return true
}
