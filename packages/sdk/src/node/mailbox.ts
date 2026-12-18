import { type MailboxOrder, mailboxStatusAt } from '@avow-finance/spec'
import { MAILBOX_ORDER_SECONDS, sandboxMailbox } from '../sandbox/mailbox.js'
import { DRY_RUN_WORDS, tell, tellReason } from './cli-output.js'
import { fileStore } from './platform.js'
import { declineSentence } from './services.js'

/** What `avow-sandbox order` takes, read from its arguments, or why it can't run. */
export function readOrderArgs(
  args: readonly string[],
): { supplier: string; expiresIn: bigint } | { error: string } {
  let supplier: string | null = null
  let expiresIn = MAILBOX_ORDER_SECONDS
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    const value = args[i + 1]
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` }
    if (flag === '--supplier') supplier = value
    else if (flag === '--expires-in' && /^[1-9][0-9]{0,4}$/.test(value)) expiresIn = BigInt(value)
    else if (flag === '--expires-in') return { error: '--expires-in takes whole seconds' }
    else return { error: `order doesn't take ${flag}` }
  }
  if (!supplier) return { error: 'order needs --supplier, the business ID of the agent that sells' }
  return { supplier, expiresIn }
}

const describe = (order: MailboxOrder) =>
  `${order.orderId} for ${order.supplierBusinessId}, ${mailboxStatusAt(order, BigInt(Math.floor(Date.now() / 1000)))}`

/**
 * `avow-sandbox order --supplier <id>`. Orders the demo job from another business and sees it
 * through: waits for the quote, checks it, funds the commitment and waits for the acceptance. An
 * order to that business this agent sent and didn't see through is picked up instead.
 */
export async function orderCommand(args: readonly string[], dryRun = false): Promise<void> {
  const read = readOrderArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort(new Error('Stopped waiting')))
  const mailbox = await sandboxMailbox({ store: fileStore() })
  // An order this agent sent before it stopped is seen through first, so none is sent twice.
  const left = (await mailbox.unfinished()).find((r) => r.supplierBusinessId === read.supplier)
  if (dryRun) {
    // A job's terms are the supplier's to quote, so there's no check to run before the order goes.
    tell({
      status: 'would_send',
      supplier: read.supplier,
      resumes: left?.orderId ?? null,
      checks: [],
    })
    console.log(
      [
        left
          ? `A run would pick up order ${left.orderId}, which this agent sent to ${read.supplier} and didn't see through.`
          : `A run would send ${read.supplier} an order for the demo job, with nothing reserved.`,
        "A job order has no check before it's sent, since the supplier quotes its terms. A run checks the quote and the booking it relies on, then your agent's mandate, before it funds anything.",
        DRY_RUN_WORDS,
      ].join('\n'),
    )
    return
  }
  if (left) console.log(`Picking up order ${left.orderId}, sent before this agent stopped.`)
  const outcome = await mailbox.buy({
    supplier: read.supplier,
    ...(left ? { resume: left.orderId } : {}),
    expiresIn: read.expiresIn,
    signal: stop.signal,
    onStep: (step) => {
      if (step.step === 'ordered')
        console.log(`Ordered ${describe(step.order)}. Nothing is reserved.`)
      else if (step.step === 'quoted')
        console.log('Quoted. Checking the terms and the booking they rely on.')
      else if (step.step === 'reserved') console.log('Funded. Waiting for the supplier to accept.')
      else console.log('Accepted.')
    },
  })
  tell({
    order: outcome.order.orderId,
    supplier: outcome.order.supplierBusinessId,
    status: mailboxStatusAt(outcome.order, BigInt(Math.floor(Date.now() / 1000))),
    committed: outcome.ok,
  })
  if (!outcome.ok) {
    tellReason(outcome.reason)
    console.error(`Stopped at ${describe(outcome.order)}: ${outcome.reason}`)
    process.exit(1)
  }
}
