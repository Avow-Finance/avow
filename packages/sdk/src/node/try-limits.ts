import { formatUsd, handsToPerson, newPurchaseId, refusalSentence } from '@avow-finance/spec'
import {
  AwaitingAdministrator,
  Refusal,
  type SandboxAgent,
  UnsettledCommitment,
} from '../sandbox/agent.js'
import type { LiftingChange } from '../sandbox/lifting-change.js'
import { LOOP_RESOURCE } from '../sandbox/loop.js'
import { fromDollars, toDollars } from '../sandbox/terms.js'
import { changeSaid, type TryEnd, untilPasses, type WaitDeps } from './try-ask.js'

/**
 * `avow-sandbox try limits`. The agent tries a booking a dollar over the most its mandate lets one
 * commitment reserve, and the SDK refuses it before any money moves, with its reason code. The
 * agent then asks its business's administrator to raise that limit, says how to approve it in the
 * console, waits, and books once the raise is active. It approves nothing itself.
 */

export interface LimitsDeps {
  /** Avow's demo GPU supplier, by its business id, and the name it goes by. */
  supplier: { id: string; name: string }
  agent: Pick<
    SandboxAgent,
    | 'mandate'
    | 'check'
    | 'book'
    | 'left'
    | 'dailyLeft'
    | 'askToRaise'
    | 'askToNameSupplier'
    | 'bookable'
  >
  wait: WaitDeps
}

/** What the scenario tries, and what it says before it books or asks for anything. */
export function limitsIntro(o: {
  supplier: string
  cap: bigint
  over: bigint
  asks: readonly LiftingChange[]
}): string[] {
  const asks = o.asks.map(changeSaid)
  return [
    `Your agent tries to book one H100 for four minutes from ${o.supplier} with a ${formatUsd(o.over)} reserve, a dollar over the ${formatUsd(o.cap)} your mandate lets one commitment reserve. The SDK refuses it before anything is signed or any money moves.`,
    `Then your agent asks your administrator to ${asks.join(', then to ')}. You approve or decline ${asks.length === 1 ? 'it' : 'each'} in the console with your passkey, and this scenario approves nothing.`,
    `Once the change is active, your agent books again. That booking holds ${formatUsd(o.over)} of your business's test dollars in its lock, and the agent keeps it, so the lock gives all of it back at the release date, about eight minutes after booking. It runs on Tempo's Moderato testnet, and nothing moves real money.`,
  ]
}

/** Why the scenario stops when the mandate hands a booking of `reserve` to a person. */
const HANDED_TO_PERSON = (reserve: bigint) =>
  ({
    why: `Your agent's mandate asks your administrator before a ${formatUsd(reserve)} booking, and this scenario asks only for changes to the mandate, never for one booking, so nothing was booked. Run it once your administrator signs a mandate that doesn't ask before a booking this size.`,
    reason: 'approval.human_required',
  }) as const

/** Runs the scenario, as the module's comment sets out, saying each step through `log`. */
export async function runLimits(d: LimitsDeps): Promise<TryEnd> {
  const { agent, supplier } = d
  const { log } = d.wait
  const booking = (reserve: number) => ({ supplier: supplier.id, resource: LOOP_RESOURCE, reserve })
  // A dollar's booking reads the limits the mandate holds now, whether or not it would pass.
  const probe = await agent.check(booking(1))
  // A mandate that hands even a dollar's booking to a person hands every one to them.
  if (probe.passes && probe.needsAdministrator)
    return { ok: false, ...HANDED_TO_PERSON(1_000_000n) }
  const cap = probe.amounts.capPerCommitment
  if (cap === null) {
    return {
      ok: false,
      why: "Your agent's check didn't say its limit for one commitment.",
      reason: null,
    }
  }
  const over = cap + 1_000_000n
  // A raise would be approved for good, so a mandate that hands the raised booking to a person
  // stops the scenario before anyone is asked for one.
  if (handsToPerson(agent.mandate.message.approvalRule, over)) {
    return { ok: false, ...HANDED_TO_PERSON(over) }
  }
  const reserve = toDollars(over)
  const [left, dailyLeft, bookable] = await Promise.all([
    agent.left(),
    agent.dailyLeft(),
    agent.bookable(),
  ])
  // The key's daily limit is set on chain by the business's root key, and no request lifts it.
  if (dailyLeft !== null && fromDollars(dailyLeft) < over) {
    return {
      ok: false,
      why: `The booking needs ${formatUsd(over)}, and your agent's key can move ${formatUsd(fromDollars(dailyLeft))} more today, a limit your business set on chain that no request raises. Run this tomorrow.`,
      reason: 'keychain.over_daily_limit',
    }
  }
  const asks: LiftingChange[] = []
  if (!bookable.some((s) => s.id === supplier.id)) {
    asks.push({ kind: 'name_supplier', supplier: supplier.id })
  }
  asks.push({ kind: 'raise_limit', limit: 'per_commitment', to: reserve })
  const held = probe.amounts.authority - fromDollars(left)
  if (fromDollars(left) < over) {
    asks.push({ kind: 'raise_limit', limit: 'open_reserves', to: toDollars(held + over) })
  }
  for (const line of limitsIntro({ supplier: supplier.name, cap, over, asks })) log(line)

  const first = await agent.check(booking(reserve))
  if (first.passes) {
    return {
      ok: false,
      why: `A ${formatUsd(over)} booking passes your agent's check already, so there's no limit to show. Nothing was booked.`,
      reason: null,
    }
  }
  if (first.code === 'mandate.over_commitment_cap') {
    // The booking goes to the SDK, which refuses it on the agent's machine before it signs.
    log(`Booking ${formatUsd(over)} with ${supplier.name}.`)
    try {
      await agent.book(booking(reserve))
      return {
        ok: false,
        why: 'The booking went through, so there was no limit to show.',
        reason: null,
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error
      log(`Refused before any money moved. ${refusalSentence(error)}`)
      log(`The reason code is ${error.code}.`)
    }
  }

  const passing = await untilPasses({
    check: () => agent.check(booking(reserve)),
    agent,
    supplier: supplier.id,
    wait: d.wait,
    // Only the refusal the booking itself printed was shown already.
    ...(first.code === 'mandate.over_commitment_cap' ? { shown: first.code } : {}),
  })
  if (!passing.passes) return { ok: false, why: passing.why, reason: passing.reason }
  // The mandate the change brought can hand the booking to a person, as the check now says.
  if (passing.needsAdministrator) return { ok: false, ...HANDED_TO_PERSON(over) }

  log(`The ${formatUsd(over)} booking passes your agent's check now. Booking it.`)
  let made: Awaited<ReturnType<typeof agent.book>>
  try {
    made = await agent.book({ ...booking(reserve), newPurchase: newPurchaseId() })
  } catch (error) {
    if (error instanceof AwaitingAdministrator) {
      return {
        ok: false,
        why: `Your mandate hands this booking to your administrator as well, so nothing was booked. Your agent asked at ${error.asked.link}, and confirm_booking funds it from an MCP client once it's approved.`,
        reason: null,
      }
    }
    if (error instanceof Refusal) {
      return { ok: false, why: refusalSentence(error), reason: error.code }
    }
    // The reserve may sit in the lock though the booking didn't finish, so the person hears where.
    if (error instanceof UnsettledCommitment) {
      const back = new Date(Number(error.releaseDate) * 1000).toISOString()
      return {
        ok: false,
        why:
          error.landed === 'unknown'
            ? `Your business's lock may hold ${formatUsd(error.amount)} for ${error.reference.commitmentId}, since its reserve's transaction went out and the chain didn't show whether it landed. If it did, it comes back whole by its release date, ${back}. Check it at ${error.link}`
            : `Your business's lock holds ${formatUsd(error.amount)} for ${error.reference.commitmentId}, and your agent's folder couldn't keep the commitment. It comes back whole by its release date, ${back}. Check it at ${error.link}`,
        reason: null,
      }
    }
    throw error
  }
  const releaseDate = made.commitment.terms.backing.releaseDate
  log(
    `Reserved ${formatUsd(over)} in your business's lock, ${made.reference.commitmentId}. Anyone can check it at ${made.link}`,
  )
  if (!(await made.accepted())) {
    return {
      ok: false,
      why: `${supplier.name} didn't accept before its deadline, so the lock gives the reserve back.`,
      reason: null,
    }
  }
  log(
    `${supplier.name} accepted on the lock. The reserve comes back whole at ${new Date(Number(releaseDate) * 1000).toISOString()}, and the higher limit stands until your administrator signs another mandate.`,
  )
  return { ok: true }
}
