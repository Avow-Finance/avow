/**
 * One word as a POSIX shell reads it back unchanged: as it is when it holds nothing the shell
 * treats specially, and otherwise in single quotes, with each single quote inside closed, escaped
 * and opened again.
 */
export function shellWord(word: string): string {
  return /^[A-Za-z0-9_/.,:=@%+-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`
}

/** A command line of words, each as `shellWord` writes it. */
export const shellLine = (words: readonly string[]): string => words.map(shellWord).join(' ')

/** A command line that runs in `dir` first, for a command that acts on the folder it runs in. */
export const inFolder = (dir: string, line: string): string => `cd ${shellWord(dir)} && ${line}`
