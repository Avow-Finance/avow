/**
 * `--then` on `connect` and `set-up`, so an agent started for a job carries on into it the moment
 * its person approves, with no one there to run the next command. Only commands that act with the
 * agent's key alone and within the mandate it was just given may follow, and each runs exactly as
 * it would on its own, checking the mandate before it spends anything.
 */

/** The commands `--then` may carry on into. */
export const THEN_COMMANDS = ['try', 'loop', 'order', 'listen'] as const

/** What follows a command that picks up authority, read from its arguments, or why it can't. */
export function readThen(
  command: 'connect' | 'set-up',
  args: readonly string[],
): { own: string[]; next: string[] | null } | { error: string } {
  const at = args.indexOf('--then')
  if (at < 0) return { own: [...args], next: null }
  const own = args.slice(0, at)
  const next = args.slice(at + 1)
  const [following] = next
  if (following === undefined) {
    return { error: `--then needs a command to carry on into, one of ${THEN_COMMANDS.join(', ')}` }
  }
  if (!(THEN_COMMANDS as readonly string[]).includes(following)) {
    return {
      error: `${command} carries on only into ${THEN_COMMANDS.join(', ')}, which act within the agent's mandate, and not ${following}`,
    }
  }
  if (command === 'set-up' && (own[0] === 'status' || own[0] === 'cancel')) {
    return { error: `set-up ${own[0]} picks up no authority, so it takes no --then` }
  }
  return { own, next }
}

/** What the terminal prints before it carries on, or once connected with nothing to carry on into. */
export function carryOnLine(next: readonly string[] | null): string {
  return next
    ? `Carrying on with avow-sandbox ${next.join(' ')}, within the limits your person approved.`
    : 'Carry on with the task this agent was started for. avow-sandbox try first-deal makes a first backed commitment with a test seller, and --then <command> on connect or set-up goes straight on next time.'
}
