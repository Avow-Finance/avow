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

/**
 * One word as Windows' command shell hands it on unchanged: in double quotes, with each quote and
 * the backslashes before one escaped the way a program reads its command line, and then each
 * character the shell treats specially escaped with a caret.
 */
function windowsWord(word: string): string {
  if (/^[A-Za-z0-9_/.:=@\\-]+$/.test(word)) return word
  const quoted = `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
  return quoted.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&')
}

/** A command line of words for Windows' command shell. */
export const windowsLine = (words: readonly string[]): string => words.map(windowsWord).join(' ')
