import { writeSync } from 'node:fs'
import { format } from 'node:util'

/**
 * The two flags every `avow-sandbox` command reads before its own, and the one JSON document a
 * command prints under `--json`.
 *
 * `--json` leaves standard output to one JSON document, written as the process exits: the
 * command's name, whether it exited with 0, whether it was a dry run, the command's facts under
 * `result`, and under `error` what it said went wrong with a reason code when it has one. Every
 * line a command prints for a person goes to standard error instead, so a link a person has to open
 * while the command waits still shows. Exit codes are the same with and without it.
 *
 * `--dry-run` runs the checks a command can make before it signs, and signs, sends and writes
 * nothing. Only the commands in `DRY_RUN_COMMANDS` take it, and every other command refuses it, so
 * a script that asks for a dry run never gets a real one. A dry run may still read from Avow.
 */

/** The flag that leaves standard output to one JSON document. */
export const JSON_FLAG = '--json'
/** The flag that runs a command's checks and signs and sends nothing. */
export const DRY_RUN_FLAG = '--dry-run'

/**
 * The commands that take `--dry-run`: each would reserve test dollars or send an order, a
 * proposal, a notice or a bid. Other commands send too, a decline, a withdrawal or an ask among
 * them, and have no dry run. `cli.ts` hands the flag to exactly these, and the help names them.
 */
export const DRY_RUN_COMMANDS = [
  'want',
  'order',
  'negotiate',
  'counter',
  'accept',
  'tender',
  'auction',
  'bid',
  'loop',
  'sell-loop',
] as const

/** Whether a command takes `--dry-run`. */
export const takesDryRun = (command: string | undefined): boolean =>
  (DRY_RUN_COMMANDS as readonly (string | undefined)[]).includes(command)

/** What a dry run says last, whatever it checked. */
export const DRY_RUN_WORDS = 'This was a dry run, so nothing was signed, sent or reserved.'

/** A command line with the two shared flags read out of it, wherever they stood. */
export interface CommandLine {
  /** The command's own arguments, without the shared flags. */
  args: string[]
  json: boolean
  dryRun: boolean
}

/** Reads `--json` and `--dry-run` out of a command line, leaving the command its own arguments. */
export function readCommandLine(argv: readonly string[]): CommandLine {
  return {
    args: argv.filter((a) => a !== JSON_FLAG && a !== DRY_RUN_FLAG),
    json: argv.includes(JSON_FLAG),
    dryRun: argv.includes(DRY_RUN_FLAG),
  }
}

/** The commands whose next word names what they do, so the document names both. */
const TWO_WORD_COMMANDS: Record<string, readonly string[] | null> = {
  offer: null,
  mcp: null,
  sell: null,
  try: null,
  'set-up': ['status', 'cancel'],
}

/** A command as the JSON document names it, such as `want`, `offer publish` or `set-up status`. */
export function commandName(args: readonly string[]): string {
  const [first, second] = args
  if (!first || first.startsWith('-'))
    return first === '--help' || first === '-h' ? 'help' : 'start'
  const seconds = Object.hasOwn(TWO_WORD_COMMANDS, first) ? TWO_WORD_COMMANDS[first] : undefined
  if (seconds === undefined || !second || second.startsWith('-')) return first
  return seconds === null || seconds.includes(second) ? `${first} ${second}` : first
}

/** The document `--json` prints, the same shape for every command. */
export interface JsonDocument {
  /** The command as it was typed, such as `want` or `offer publish`. */
  command: string
  /** Whether the command exited with 0. */
  ok: boolean
  /** Whether it ran with `--dry-run`, so nothing was signed, sent or reserved. */
  dryRun: boolean
  /** The command's facts, the same ones its lines say. */
  result: Record<string, unknown>
  /** What the command said went wrong, on any exit but 0, with its reason code when it has one. */
  error?: { message: string; code?: string }
}

/** What a command has told so far. One command runs in a process, so one report is enough. */
const report: { result: Record<string, unknown>; code: string | null; said: string[] } = {
  result: {},
  code: null,
  said: [],
}

/**
 * Adds facts to the command's JSON document. A command tells them whether or not `--json` was
 * given, so its lines and its document come from the same values. A later fact of the same name
 * replaces an earlier one.
 */
export function tell(facts: Record<string, unknown>): void {
  Object.assign(report.result, facts)
}

/** Names the reason code of the refusal a command is about to exit with. */
export function tellReason(code: string): void {
  report.code = code
}

/**
 * Keeps what went wrong for the document's error, for a command that says it on standard output
 * as it always has. Whatever a command says with `console.error` is kept without this.
 */
export function tellProblem(message: string): void {
  report.said.push(message)
}

/** The facts and the reason code told so far, which a test reads. */
export const told = (): { result: Record<string, unknown>; code: string | null } => ({
  result: report.result,
  code: report.code,
})

/** Forgets everything told, for the next command a test runs. */
export function forgetTold(): void {
  report.result = {}
  report.code = null
  report.said = []
}

/** A test dollar amount in micros as a decimal string of dollars, such as `12.50`. */
export function usd(micros: bigint): string {
  const sign = micros < 0n ? '-' : ''
  const abs = micros < 0n ? -micros : micros
  const cents = (abs % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '').padEnd(2, '0')
  return `${sign}${abs / 1_000_000n}.${cents}`
}

/** `usd` for an amount that may be absent. */
export const usdOrNull = (micros: bigint | null | undefined): string | null =>
  micros === null || micros === undefined ? null : usd(micros)

/** A unix time in seconds as a JSON number. */
export const seconds = (unix: bigint): number => Number(unix)

/** The reason code an error carries, as the SDK's refusals name theirs, or null. */
export function reasonOf(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null
  const { code, reason } = error as { code?: unknown; reason?: unknown }
  for (const named of [code, reason]) {
    if (typeof named === 'string' && /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(named)) return named
  }
  return null
}

/** The document for what was told, as it's written when the process exits with `exitCode`. */
export function jsonDocument(command: string, dryRun: boolean, exitCode: number): JsonDocument {
  const ok = exitCode === 0
  return {
    command,
    ok,
    dryRun,
    result: report.result,
    ...(ok
      ? {}
      : {
          error: {
            message: report.said.join('\n'),
            ...(report.code ? { code: report.code } : {}),
          },
        }),
  }
}

/**
 * The document as one line of JSON. A bigint a command told is written as its decimal string, so
 * no fact can stop the document being printed, and a fact JSON still can't write leaves a document
 * that says so with the command's exit code as it was.
 */
export function documentText(document: JsonDocument): string {
  const plain = (_key: string, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value
  try {
    return JSON.stringify(document, plain)
  } catch (error) {
    const message = `The command's facts couldn't be written as JSON (${error instanceof Error ? error.message : String(error)}).`
    const said = document.error?.message
    return JSON.stringify({
      command: document.command,
      ok: document.ok,
      dryRun: document.dryRun,
      result: {},
      error: { ...document.error, message: said ? `${said}\n${message}` : message },
    })
  }
}

/** Whether `--json` is on for this process. */
let jsonOn = false

/**
 * Where a child process this command starts writes its standard output: the terminal's, or
 * standard error under `--json`, so another program's words never sit beside the document.
 */
export const childStdout = (): 'inherit' | 2 => (jsonOn ? 2 : 'inherit')

/** Writes all of a text to standard output before the process exits, a full pipe included. */
function writeOut(text: string): void {
  const bytes = Buffer.from(text)
  let at = 0
  while (at < bytes.length) {
    try {
      at += writeSync(1, bytes, at)
    } catch (error) {
      // A pipe that isn't ready is tried again. Anything else has nobody left to hear it.
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') return
    }
  }
}

/**
 * Turns `--json` on for this process. From here every write to standard output goes to standard
 * error, whichever module makes it, what `console.error` says is kept as the error's message, and
 * the document is written to standard output as the process exits. A child process a command
 * starts is handed standard error for its output through `childStdout`.
 */
export function startJsonOutput(command: string, dryRun: boolean): void {
  jsonOn = true
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write
  const sayError = console.error.bind(console)
  console.error = (...items: unknown[]) => {
    report.said.push(format(...items))
    sayError(...items)
  }
  process.once('exit', (exitCode) => {
    writeOut(`${documentText(jsonDocument(command, dryRun, exitCode))}\n`)
  })
}
