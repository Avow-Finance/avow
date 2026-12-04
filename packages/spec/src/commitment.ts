import type { Hex } from 'viem'
import type { ContestReason } from './contest.js'
import type { BackingRef, RailState } from './rail.js'
import type { Reference } from './references.js'
import { type AnyTerms, enforceableTerms } from './terms.js'
import type { Side } from './types.js'

/** The 11 commitment states. The last four are endings. */
export const COMMITMENT_STATES = [
  'draft',
  'agreed',
  'awaiting_approval',
  'reserved',
  'accepted',
  'charge_pending',
  'paused',
  'expired',
  'released',
  'charged',
  'resolved',
] as const
export type CommitmentState = (typeof COMMITMENT_STATES)[number]

export const ENDINGS = ['expired', 'released', 'charged', 'resolved'] as const
export type Ending = (typeof ENDINGS)[number]

export function isEnding(state: CommitmentState): state is Ending {
  return (ENDINGS as readonly string[]).includes(state)
}

/**
 * The states that live only on Avow's servers, because no money has reached the lock. Tempo sees a
 * commitment in every other state, from the moment its reserve is locked.
 */
export const OFF_CHAIN_STATES = [
  'draft',
  'agreed',
  'awaiting_approval',
  'expired',
] as const satisfies readonly CommitmentState[]

export function isOffChain(state: CommitmentState): boolean {
  return (OFF_CHAIN_STATES as readonly string[]).includes(state)
}

/**
 * Every move between states. A draft can move to itself on a
 * counter-offer, and an ending moves nowhere.
 */
export const TRANSITIONS: { readonly [S in CommitmentState]: readonly CommitmentState[] } = {
  // Both sides sign the terms, or one side counter-offers.
  draft: ['draft', 'agreed'],
  // Avow's mandate check passes, or the offer lapses.
  agreed: ['awaiting_approval', 'expired'],
  // The administrator approves when the mandate asks and money moves into the lock, or nobody
  // approves in time.
  awaiting_approval: ['reserved', 'expired'],
  // The supplier's key records acceptance, or nobody accepts in time, or the agent is revoked.
  reserved: ['accepted', 'released'],
  // Released when the agent cancels in time, the supplier consents, or the release date passes
  // with nothing reported. Charge pending when Avow confirms a late cancellation or no-show
  // reported by the charge deadline. Paused when Avow refers the report, when the report goes
  // unanswered past its deadline and anyone sends the trigger, when the business contests a report
  // Avow hasn't confirmed or referred, or at once when a new report follows a contested one the
  // supplier withdrew.
  accepted: ['released', 'charge_pending', 'paused'],
  // The contest window closes, the business contests within it or Avow pauses it, or the supplier
  // consents to give the reserve back.
  charge_pending: ['charged', 'paused', 'released'],
  // Resolved by a ruling 24 hours after it's posted or by the day-90 default. Released by the
  // supplier's consent before a ruling is posted. Accepted again when the supplier withdraws a
  // report the business contested before Avow confirmed or referred it, with the contest kept.
  paused: ['resolved', 'released', 'accepted'],
  expired: [],
  released: [],
  charged: [],
  resolved: [],
}

export function canMove(from: CommitmentState, to: CommitmentState): boolean {
  return TRANSITIONS[from].includes(to)
}

/**
 * The states the lock takes the supplier's consent to give the reserve back in: an accepted
 * reserve, a pending charge, and a paused charge until a ruling is posted. `TRANSITIONS` moves each
 * of them to `released`.
 */
export const CONSENT_STATES = [
  'accepted',
  'charge_pending',
  'paused',
] as const satisfies readonly CommitmentState[]
export type ConsentState = (typeof CONSENT_STATES)[number]

/** Whether the lock takes the supplier's consent in a commitment's state or a backing's. */
export function takesConsent(state: CommitmentState | RailState): state is ConsentState {
  return (CONSENT_STATES as readonly string[]).includes(state)
}

/**
 * The states a record can hold the business's contest in. A contest pauses a reported charge, and
 * it stays on record when the supplier withdraws a report contested before Avow acted, which takes
 * the commitment back to accepted. The lock pauses the next report on it at once, so a commitment
 * with a contest never reaches a pending charge again. It ends in a ruling, the day-90 default or
 * one of `RELEASES_AFTER_CONTEST`. No state needs a contest, since Avow pauses, refers and lets a
 * report go unanswered without one.
 */
export const CONTEST_STATES = [
  'accepted',
  'paused',
  'released',
  'resolved',
] as const satisfies readonly CommitmentState[]
export type ContestState = (typeof CONTEST_STATES)[number]

export function canHoldContest(state: CommitmentState): state is ContestState {
  return (CONTEST_STATES as readonly string[]).includes(state)
}

/**
 * How a commitment ended, with the ending each kind belongs to. `kept` is the supplier's consent to
 * give the reserve back because the commitment was kept, which the lock takes at any time.
 * `reached_release_date` is a reserve that went back at its release date with no report. A record
 * before version 3 used `kept` for both, so one that ended as `kept` stays version 2.
 */
export const OUTCOME_ENDINGS = {
  expired: 'expired',
  kept: 'released',
  reached_release_date: 'released',
  cancelled_in_time: 'released',
  supplier_failed: 'released',
  not_accepted: 'released',
  agent_revoked: 'released',
  cancelled_late: 'charged',
  no_show: 'charged',
  ruled: 'resolved',
  day_90_default: 'resolved',
} as const satisfies Record<string, Ending>
export type OutcomeKind = keyof typeof OUTCOME_ENDINGS

/** The kinds of outcome the supplier's consent records, one for each reason a consent gives. */
export const CONSENT_OUTCOMES = [
  'kept',
  'supplier_failed',
] as const satisfies readonly OutcomeKindIn<'released'>[]
export type ConsentOutcome = (typeof CONSENT_OUTCOMES)[number]

export function isConsentOutcome(kind: OutcomeKind): kind is ConsentOutcome {
  return (CONSENT_OUTCOMES as readonly string[]).includes(kind)
}

/**
 * The releases a commitment with a contest on record can end in. The supplier's consent comes
 * from paused or from accepted, and the release date passes with nothing reported once the
 * supplier withdrew the contested report. The lock takes no report before free cancellation ends,
 * so a cancellation in time never follows a contest, and a reserve nobody accepted never had one.
 */
export const RELEASES_AFTER_CONTEST = [
  ...CONSENT_OUTCOMES,
  'reached_release_date',
] as const satisfies readonly OutcomeKindIn<'released'>[]
export type ReleaseAfterContest = (typeof RELEASES_AFTER_CONTEST)[number]

export function isReleaseAfterContest(kind: OutcomeKind): kind is ReleaseAfterContest {
  return (RELEASES_AFTER_CONTEST as readonly string[]).includes(kind)
}

/** The kinds of outcome that end a commitment in `E`. */
export type OutcomeKindIn<E extends Ending> = {
  [K in OutcomeKind]: (typeof OUTCOME_ENDINGS)[K] extends E ? K : never
}[OutcomeKind]

/**
 * How a commitment ended, as one of the kinds `K`, or as any kind when `K` is left out. Amounts
 * are micros. Charged plus released equals the reserve, or zero when nothing was locked, and
 * `commitmentFitsState` checks that against the ending.
 */
export interface Outcome<K extends OutcomeKind = OutcomeKind> {
  kind: K
  charged: bigint
  released: bigint
}

/** What stands behind one side. This release backs the buyer's side only, with cash in the business's lock. */
export interface BackingRecord {
  side: Side
  type: 'cash'
  provider: string
  /**
   * `reserve` settles automatically up to the amount, `agreement` is a legal obligation between
   * the two businesses beyond the reserve, and `partner` is a licensed third party, later.
   */
  enforcement: 'reserve' | 'agreement' | 'partner'
  ref: BackingRef
  status: RailState
}

/** The evidence that a job started: Avow's timestamp and the supplier's signed receipt. */
export interface StartRecord {
  requestHash: Hex
  /** Avow's timestamp on the start request. */
  requestedAt: bigint
  /** The supplier's signed receipt, null until it arrives. */
  receipt: Hex | null
}

/**
 * A contest. Every contest carries one of the six reasons and the hash of the business's
 * statement, `contestStatementHash`, as the lock logged them.
 */
export interface ContestRecord {
  reasonCode: ContestReason
  statementHash: Hex
  evidenceHashes: readonly Hex[]
  contestedAt: bigint
}

/** The fields a commitment record holds in every state. */
export interface CommitmentFields {
  /**
   * The record's own version, `COMMITMENT_RECORD_VERSION`, or 2 for a record that ended as `kept`
   * before version 3. Its terms carry theirs.
   */
  schemaVersion: string
  commitmentId: Hex
  category: string
  buyer: { businessId: string; agentId: string; mandateId: Hex }
  supplier: { businessId: string; agentId: string | null }
  /** Version 2 terms, or version 1 for a commitment made under them. */
  terms: AnyTerms
  /** The salted terms hash. The salt stays with Avow and goes to the supplier. */
  termsHash: Hex
  backing: readonly BackingRecord[]
  start: StartRecord | null
  /** Other commitments and payments this record cites. A version 1 record cites none. */
  references: readonly Reference[]
}

/** A commitment record in the state `S`, holding the contest and outcome that state calls for. */
export type CommitmentIn<S extends CommitmentState> = CommitmentFields & {
  state: S
} & ContestAndOutcome<S>

/**
 * The contest and outcome a record in `S` holds. The business's contest, once made, is in a record
 * in any of `CONTEST_STATES` and null in every other, and a release holds one only when it's one of
 * `RELEASES_AFTER_CONTEST`. The outcome is how the commitment ended, of a kind that belongs to its
 * ending, and null before one.
 */
type ContestAndOutcome<S extends CommitmentState> = S extends 'released'
  ?
      | { contest: null; outcome: Outcome<OutcomeKindIn<S>> }
      | { contest: ContestRecord; outcome: Outcome<ReleaseAfterContest> }
  : {
      contest: S extends ContestState ? ContestRecord | null : null
      outcome: S extends Ending ? Outcome<OutcomeKindIn<S>> : null
    }

/**
 * One promise between a buyer and a supplier, as the API stores it and the SDK reads it. Its state
 * decides what else it holds, so a draft with an outcome or a pending charge with a contest can't
 * be written as one.
 */
export type Commitment = { [S in CommitmentState]: CommitmentIn<S> }[CommitmentState]

/**
 * A commitment record whose contest and outcome nobody has checked against its state yet, as a
 * reader holds one before `commitmentFitsState` passes it.
 */
export type UncheckedCommitment = CommitmentFields & {
  state: CommitmentState
  contest: ContestRecord | null
  outcome: Outcome | null
}

/**
 * Whether a record holds the contest and outcome its state calls for. An outcome belongs to the
 * endings and to no other state, with a kind that belongs to the record's own ending and amounts
 * that fit it. A contest belongs only to the states that can hold one, and to a release only when
 * it's one that can follow a contest.
 */
export function commitmentFitsState(record: UncheckedCommitment): record is Commitment {
  const { state, contest, outcome } = record
  if (contest !== null && !canHoldContest(state)) return false
  if (!isEnding(state)) return outcome === null
  if (outcome === null || OUTCOME_ENDINGS[outcome.kind] !== state) return false
  if (contest !== null && state === 'released' && !isReleaseAfterContest(outcome.kind)) return false
  return amountsFit(state, outcome, enforceableTerms(record.terms).reserve)
}

/**
 * Whether an outcome's amounts fit its ending. An expired commitment never locked anything, a
 * release gives the whole reserve back, a charge pays the supplier part or all of it, and every
 * ending after the reserve was locked accounts for all of it.
 */
function amountsFit(ending: Ending, o: Outcome, reserve: bigint): boolean {
  switch (ending) {
    case 'expired':
      return o.charged === 0n && o.released === 0n
    case 'released':
      return o.charged === 0n && o.released === reserve
    case 'charged':
      return o.charged > 0n && o.charged + o.released === reserve
    case 'resolved':
      return o.charged + o.released === reserve
  }
}
