import { readLoopArgs } from './loop.js'
import { readOrderArgs } from './mailbox.js'
import { ordersService, readServiceOrderArgs } from './services.js'
import { readTryArgs } from './try.js'

/**
 * `--then` on `connect` and `set-up`, so an agent started for a job carries on into it the moment
 * its person approves, with no one there to run the next command. Only commands that act with the
 * agent's key alone and within the mandate it was just given may follow, and each runs exactly as
 * it would on its own, checking the mandate before it spends anything.
 */

/** The commands `--then` may carry on into. */
export const THEN_COMMANDS = ['try', 'loop', 'order', 'listen'] as const
type ThenCommand = (typeof THEN_COMMANDS)[number]

/**
 * What each command reads its arguments with, so a mistake in them is found before the person is
 * asked to approve, and not once the agent holds its authority.
 */
const READ_ARGS: Record<ThenCommand, (args: readonly string[]) => object | { error: string }> = {
  try: readTryArgs,
  loop: (args) => readLoopArgs(args),
  order: (args) => (ordersService(args) ? readServiceOrderArgs(args) : readOrderArgs(args)),
  listen: (args) => (args.length === 0 ? {} : { error: 'listen takes nothing more' }),
}

/** What each command spends of the business's test dollars, said before it starts. */
const SPENDS: Record<ThenCommand, string> = {
  try: 'It says what the scenario spends in test dollars before it books anything.',
  loop: 'It says what each booking reserves in test dollars before it books.',
  order:
    "Once the supplier's quote checks out, it reserves the amount the quoted terms name from your business's test dollars, in its lock.",
  listen:
    "For each job it quotes, it first books the compute the job runs on, which reserves your business's test dollars in its lock. Selling a service reserves none.",
}

/** What follows a command that picks up authority, read from its arguments, or why it can't. */
export function readThen(
  command: 'connect' | 'set-up',
  args: readonly string[],
): { own: string[]; next: string[] | null; picksUp: boolean } | { error: string } {
  const at = args.indexOf('--then')
  const own = at < 0 ? [...args] : args.slice(0, at)
  // `set-up status` and `set-up cancel` only read or take back a setup, so they leave nothing to
  // carry on from.
  const picksUp = command === 'connect' || (own[0] !== 'status' && own[0] !== 'cancel')
  if (at < 0) return { own, next: null, picksUp }
  const next = args.slice(at + 1)
  const [following, ...rest] = next
  if (following === undefined) {
    return { error: `--then needs a command to carry on into, one of ${THEN_COMMANDS.join(', ')}` }
  }
  const then = THEN_COMMANDS.find((c) => c === following)
  if (!then) {
    return {
      error: `${command} carries on only into ${THEN_COMMANDS.join(', ')}, which act within the agent's mandate, and not ${following}`,
    }
  }
  if (!picksUp) return { error: `set-up ${own[0]} picks up no authority, so it takes no --then` }
  const read = READ_ARGS[then](rest)
  if ('error' in read) return { error: `--then ${then}: ${read.error}` }
  return { own, next, picksUp }
}

/** What the terminal prints before it carries on, or once connected with nothing to carry on into. */
export function carryOnLine(next: readonly string[] | null): string {
  const then = next && THEN_COMMANDS.find((c) => c === next[0])
  return next && then
    ? `Carrying on with avow-sandbox ${next.join(' ')}, within the limits your person approved. ${SPENDS[then]}`
    : 'Carry on with the task this agent was started for. avow-sandbox try first-deal makes a first backed commitment with a test seller, and --then <command> on connect or set-up goes straight on next time.'
}
