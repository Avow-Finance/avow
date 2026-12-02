import {
  describeReason,
  formatUsd,
  type ReasonCode,
  type RefusalAmounts,
  type RefusalLayer,
  refusalSentence,
} from '@avow-finance/spec'
import type { SandboxAgent } from '../sandbox/agent.js'
import { type AskedChange, changeWords, hasSettled, isUsable } from '../sandbox/requests.js'

/**
 * How a try scenario gets past a refusal a person could lift. It names the one change that lifts
 * it, asks the business's administrator for that change with the agent's own key, says how to
 * approve it in the console, and waits for the decision. It never approves anything, and a
 * refusal no request can lift stops the scenario with its reason code.
 */

/** How a scenario ended, and why it stopped when it didn't finish. */
export type TryEnd = { ok: true } | { ok: false; why: string; reason: ReasonCode | null }

/** A check's answer, as a booking's or an order's preflight gives it. */
export type Checked =
  | { passes: true }
  | {
      passes: false
      code: ReasonCode
      /** Present on a booking's check, which says which layer would refuse it. */
      layer?: RefusalLayer
      amounts: RefusalAmounts | null
    }

/** A refusal in plain words, with its amounts when the check had them. */
export function refusedWords(r: Extract<Checked, { passes: false }>): string {
  return r.amounts && r.layer
    ? refusalSentence({ code: r.code, layer: r.layer, amounts: r.amounts })
    : `${describeReason(r.code)}.`
}

/** A change a person can approve that lifts one refusal. */
export type LiftingChange =
  | { kind: 'name_supplier'; supplier: string }
  | { kind: 'raise_limit'; limit: 'per_commitment' | 'open_reserves'; to: number }

const dollars = (micros: bigint) => Number(micros) / 1_000_000

/**
 * The one change that lifts a refusal, or null when no request can. The key's daily limit is
 * held on chain by a key the agent can't ask to change, so no request lifts it.
 */
export function liftingChange(
  r: Extract<Checked, { passes: false }>,
  supplier: string,
): LiftingChange | null {
  if (r.code === 'mandate.supplier_not_allowed') return { kind: 'name_supplier', supplier }
  if (!r.amounts) return null
  const { needed, left, authority } = r.amounts
  if (r.code === 'mandate.over_commitment_cap') {
    return { kind: 'raise_limit', limit: 'per_commitment', to: dollars(needed) }
  }
  if (r.code === 'mandate.over_open_reserves_cap') {
    // What the lock holds now stays held, so the new limit has room for it and this booking.
    return { kind: 'raise_limit', limit: 'open_reserves', to: dollars(authority - left + needed) }
  }
  return null
}

/**
 * A change in a few words, for saying up front what the person will be asked to approve, as what
 * the administrator is asked to do.
 */
export function changeSaid(c: LiftingChange): string {
  if (c.kind === 'name_supplier') return `name ${c.supplier} among your agent's suppliers`
  const which =
    c.limit === 'per_commitment' ? 'the most one commitment may reserve' : 'the most held at once'
  return `raise ${which} to ${formatUsd(BigInt(Math.round(c.to * 1_000_000)))}`
}

/** What the scenario says once the agent has asked, with how the person approves in the console. */
export function askedLines(asked: AskedChange): string[] {
  const { title, rows } = changeWords(asked.request)
  const change = rows.map((r) =>
    'value' in r ? `${r.label} ${r.value}` : `${r.label} from ${r.before} to ${r.after}`,
  )
  return [
    `Your agent asked your business's administrator to ${title.toLowerCase()}${change.length ? `, ${change.join(', ')}` : ''}, request ${asked.request.id}. It only asks, and nothing changes until they approve.`,
    'To approve it, open this link on a device that has your business passkey, sign in, check the console shows the same change, and approve. Declining stops the scenario with nothing booked.',
    `  ${asked.link}`,
  ]
}

/** What waiting on a request uses, which a test replaces. */
export interface WaitDeps {
  /** Reads one of the agent's own requests from Avow, by its id. */
  read: (id: string) => Promise<AskedChange>
  sleep: (ms: number) => Promise<void>
  log: (line: string) => void
}

/** How often the scenario reads a request it waits on. */
const READ_EVERY_MS = 5000

const STATE_WORDS: Record<AskedChange['request']['status']['state'], string> = {
  waiting: 'It waits for your administrator.',
  approved: 'Your administrator approved it, and the change is landing.',
  executing: 'Your administrator approved it, and the change is landing.',
  active: 'The change is active.',
  declined: 'Your administrator declined it.',
  expired: 'It lapsed unanswered.',
  stale: "Your agent's authority changed since it asked, so this request can never be used.",
  failed: "The change didn't land.",
}

/**
 * Reads a request until the agent can act on it or it settles, saying each state it moves to, and
 * answers with where it stood last.
 */
export async function waitForDecision(asked: AskedChange, d: WaitDeps): Promise<AskedChange> {
  d.log('Waiting for the decision. Ctrl+C stops waiting, and the request keeps waiting for a day.')
  let last = asked
  let said: string | null = null
  for (;;) {
    const state = last.request.status.state
    if (state !== said) {
      d.log(STATE_WORDS[state])
      said = state
    }
    if (isUsable(last.request) || hasSettled(last.request)) return last
    await d.sleep(READ_EVERY_MS)
    last = await d.read(asked.request.id)
  }
}

/** What getting a check to pass uses, which a test replaces. */
export interface PassDeps {
  check: () => Promise<Checked>
  agent: Pick<SandboxAgent, 'askToRaise' | 'askToNameSupplier'>
  /** The supplier the booking or order is with, which a `name_supplier` request names. */
  supplier: string
  wait: WaitDeps
  /** A refusal the scenario has already shown, so it isn't said twice. */
  shown?: ReasonCode
}

/** How many changes a scenario asks for at most before it stops. */
const MOST_ASKS = 3
/**
 * How many times a scenario checks again after a change is active, and how long apart. The agent
 * reads its newest mandate from Avow at most every half minute, so a raise shows within a minute.
 */
const RECHECKS = 9
const RECHECK_MS = 10_000

/** Whether a check now passes, or why the scenario stops, with the reason code where one applies. */
export type Passing = { passes: true } | { passes: false; why: string; reason: ReasonCode | null }

/**
 * Checks, and while a refusal is one a person could lift, asks for the change that lifts it and
 * waits for the decision, then checks again. A change asked for once is never asked for twice.
 */
export async function untilPasses(d: PassDeps): Promise<Passing> {
  const { log } = d.wait
  let asks = 0
  let waitingFor: ReasonCode | null = null
  let rechecks = 0
  for (;;) {
    const checked = await d.check()
    if (checked.passes) return { passes: true }
    // A change that's active reaches the agent's checks within a minute, so the same refusal is
    // checked again for a while before anything new is asked.
    if (checked.code === waitingFor && rechecks < RECHECKS) {
      rechecks++
      await d.wait.sleep(RECHECK_MS)
      continue
    }
    if (checked.code === waitingFor) {
      return {
        passes: false,
        why: `The change is active, and your agent's check still refuses the booking. ${refusedWords(checked)}`,
        reason: checked.code,
      }
    }
    const change = liftingChange(checked, d.supplier)
    if (!change || asks >= MOST_ASKS) {
      return {
        passes: false,
        why: `${refusedWords(checked)} ${change ? 'The scenario asked for as many changes as it will' : 'No request your agent can make lifts that'}, so it stops here.`,
        reason: checked.code,
      }
    }
    if (checked.code !== d.shown) log(`Refused with ${checked.code}. ${refusedWords(checked)}`)
    const asked =
      change.kind === 'name_supplier'
        ? await d.agent.askToNameSupplier(change.supplier)
        : await d.agent.askToRaise({ limit: change.limit, to: change.to })
    asks++
    for (const line of askedLines(asked)) log(line)
    const decided = await waitForDecision(asked, d.wait)
    if (!isUsable(decided.request)) {
      return {
        passes: false,
        why: `Request ${decided.request.id} ended ${decided.request.status.state}, so nothing changed and the scenario stops with nothing more booked.`,
        reason: null,
      }
    }
    waitingFor = checked.code
    rechecks = 0
  }
}
