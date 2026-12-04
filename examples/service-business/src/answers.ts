import { NOT_NEGOTIABLE, type SellerTermsAnswers } from '@avow-finance/sdk'
import { type ApprovalRule, dollars } from '@avow-finance/spec'

/**
 * A person's answers for the seller's mandate, read from the command line. A seller's mandate is
 * the administrator's to sign and a person's to propose, so every answer is typed by the person and
 * none has a value of its own here. A missing answer stops the command with the flag that sets it,
 * and the agent asks for nothing until every one is given.
 *
 * The flags are the ones `npx avow-sandbox ask-to-sell` takes, so a person who learned one knows
 * the other. A job opens nothing to bargaining, so there is no bargaining question.
 */

/** Each answer's flag, with the question it answers. */
export const ANSWER_FLAGS = {
  '--sells':
    'What the agent may sell: item for this one kind of work alone, or every for every job',
  '--lowest-price': 'The lowest price for one job, in whole dollars',
  '--most-outstanding':
    'The most the agent may have promised and not yet delivered, in whole dollars',
  '--horizon-hours': 'How far ahead the agent may promise delivery, in whole hours',
  '--ends': 'The last day the mandate runs, as YYYY-MM-DD',
  '--buyers': 'any, or the business ids the agent may sell to, separated by commas',
  '--decides':
    "agent, so it sells by itself inside these limits. No person can approve a job's sale yet, so person is refused",
} as const

export type AnswerFlag = keyof typeof ANSWER_FLAGS

export type ReadAnswers =
  | { ok: true; answers: SellerTermsAnswers }
  | { ok: false; missing: readonly AnswerFlag[] }
  | { ok: false; error: string }

const isFlag = (word: string): word is AnswerFlag => Object.hasOwn(ANSWER_FLAGS, word)

const wholeDollars = (flag: string, text: string): bigint | string =>
  /^[1-9][0-9]{0,8}$/.test(text) ? dollars(Number(text)) : `${flag} takes whole dollars, such as 40`

/** The end of the UTC day a `YYYY-MM-DD` names, in unix seconds, or why it doesn't read. */
function endOfDay(text: string, now: bigint): bigint | string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  const day = match
    ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    : Number.NaN
  if (!match || Number.isNaN(day) || new Date(day).toISOString().slice(0, 10) !== text) {
    return '--ends takes a day as YYYY-MM-DD'
  }
  const end = BigInt(day / 1000) + 86_399n
  return end > now ? end : '--ends has to be a day that has not ended'
}

/**
 * Reads the answers from `--flag value` pairs, at `now` in unix seconds. `item` is the kind of work
 * the one offer the folder publishes names, which `--sells item` limits the agent to.
 */
export function readAnswers(args: readonly string[], now: bigint, item: string): ReadAnswers {
  const given = new Map<AnswerFlag, string>()
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i] as string
    const value = args[i + 1]
    if (!isFlag(flag)) return { ok: false, error: `mandate doesn't take ${flag}` }
    if (value === undefined || value.startsWith('--')) {
      return { ok: false, error: `${flag} needs a value` }
    }
    given.set(flag, value.trim())
  }
  const missing = (Object.keys(ANSWER_FLAGS) as AnswerFlag[]).filter((flag) => !given.has(flag))
  if (missing.length > 0) return { ok: false, missing }
  const at = (flag: AnswerFlag) => given.get(flag) as string

  const sells = at('--sells')
  if (sells !== 'item' && sells !== 'every') {
    return { ok: false, error: '--sells takes item or every' }
  }
  const lowest = wholeDollars('--lowest-price', at('--lowest-price'))
  if (typeof lowest === 'string') return { ok: false, error: lowest }
  const outstanding = wholeDollars('--most-outstanding', at('--most-outstanding'))
  if (typeof outstanding === 'string') return { ok: false, error: outstanding }
  const hours = at('--horizon-hours')
  if (!/^[1-9][0-9]{0,4}$/.test(hours)) {
    return { ok: false, error: '--horizon-hours takes whole hours, such as 2' }
  }
  const expiry = endOfDay(at('--ends'), now)
  if (typeof expiry === 'string') return { ok: false, error: expiry }
  const buyersText = at('--buyers')
  const buyers =
    buyersText === 'any'
      ? []
      : buyersText
          .split(',')
          .map((b) => b.trim())
          .filter(Boolean)
  if (buyersText !== 'any' && buyers.length === 0) {
    return { ok: false, error: '--buyers takes any, or business ids separated by commas' }
  }
  const decides = at('--decides')
  if (decides === 'person') {
    return {
      ok: false,
      error:
        "No person can approve a job's sale yet, so a mandate where a person decides would sell no job. Answer --decides agent.",
    }
  }
  if (decides !== 'agent') return { ok: false, error: '--decides takes agent' }
  const approvalRule: ApprovalRule = { kind: 'never' }

  return {
    ok: true,
    answers: {
      item: sells === 'every' ? null : item,
      minUnitPrice: lowest,
      maxOutstanding: outstanding,
      maxDeliveryHorizon: BigInt(hours) * 3600n,
      expiry,
      buyers,
      approvalRule,
      negotiable: NOT_NEGOTIABLE,
    },
  }
}
