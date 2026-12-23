import type { Address } from 'viem'
import { checkShared, isPayee, sharedSentences } from '../sandbox/shared.js'
import { withNextStep } from './next-step.js'

/**
 * What `avow-sandbox verify` takes, read from its arguments, or why it can't run: the first word
 * that isn't `--payee`'s value is the link, and anything after it is left unread.
 */
export function readVerifyArgs(
  args: readonly string[],
): { link: string; payee: Address | null } | { error: string } {
  let link: string | null = null
  let payee: string | null = null
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--payee') payee = args[++i] ?? ''
    else if (arg !== undefined && link === null) link = arg
  }
  if (!link) {
    return { error: 'Give the link someone shared: avow-sandbox verify <link> [--payee <address>]' }
  }
  if (payee === null) return { link, payee: null }
  return isPayee(payee) ? { link, payee } : { error: `${payee} isn't an address` }
}

/**
 * `avow-sandbox verify <link> [--payee <address>]`. Checks a commitment someone shared against the
 * chain, as the MCP server's verify tool does, from any folder and with no agent or business.
 * It exits 1 when the chain doesn't back the commitment, so a script can rely on the answer.
 */
export async function verifyCommand(args: readonly string[]): Promise<void> {
  const read = readVerifyArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const { link, payee } = read
  const checked = await checkShared(payee ? { link, payee } : { link })
  // A commitment the chain doesn't back ends with what to do next about its reason code.
  console.log(
    withNextStep(sharedSentences(checked).join('\n'), checked.standing ? null : checked.reason),
  )
  if (!checked.standing || checked.paysYou === false) process.exitCode = 1
}
