import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMMITMENT_STATES,
  CONSENT_OUTCOMES,
  CONSENT_STATES,
  CONTEST_STATES,
  type CommitmentState,
  canHoldContest,
  canMove,
  ENDINGS,
  type Ending,
  isConsentOutcome,
  isEnding,
  isOffChain,
  OFF_CHAIN_STATES,
  OUTCOME_ENDINGS,
  RELEASES_AFTER_CONTEST,
  TRANSITIONS,
  takesConsent,
} from './commitment.js'
import { RELEASE_REASONS } from './eip712.js'
import { RAIL_STATES } from './rail.js'

/** Every state reachable from `start`, itself included, without passing through `avoid`. */
function reachable(start: CommitmentState, avoid?: CommitmentState): Set<CommitmentState> {
  const seen = new Set<CommitmentState>([start])
  const queue: CommitmentState[] = [start]
  for (let s = queue.shift(); s; s = queue.shift()) {
    for (const next of TRANSITIONS[s]) {
      if (next !== avoid && !seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return seen
}

describe('commitment states', () => {
  it('has 11 states and 4 endings', () => {
    expect(COMMITMENT_STATES).toHaveLength(11)
    expect(ENDINGS).toEqual(['expired', 'released', 'charged', 'resolved'])
  })

  it('lets an ending move nowhere', () => {
    for (const end of ENDINGS) expect(TRANSITIONS[end]).toEqual([])
  })

  it('follows the state diagram', () => {
    expect(canMove('draft', 'draft')).toBe(true)
    expect(canMove('draft', 'agreed')).toBe(true)
    expect(canMove('agreed', 'awaiting_approval')).toBe(true)
    expect(canMove('agreed', 'expired')).toBe(true)
    expect(canMove('awaiting_approval', 'reserved')).toBe(true)
    expect(canMove('awaiting_approval', 'expired')).toBe(true)
    expect(canMove('reserved', 'accepted')).toBe(true)
    expect(canMove('reserved', 'released')).toBe(true)
    expect(canMove('accepted', 'released')).toBe(true)
    expect(canMove('accepted', 'charge_pending')).toBe(true)
    expect(canMove('accepted', 'paused')).toBe(true)
    expect(canMove('charge_pending', 'charged')).toBe(true)
    expect(canMove('charge_pending', 'paused')).toBe(true)
    expect(canMove('charge_pending', 'released')).toBe(true)
    expect(canMove('paused', 'resolved')).toBe(true)
    expect(canMove('paused', 'released')).toBe(true)
    expect(canMove('paused', 'accepted')).toBe(true)
  })

  it('refuses shortcuts the diagram leaves out', () => {
    expect(canMove('draft', 'reserved')).toBe(false)
    expect(canMove('agreed', 'reserved')).toBe(false)
    expect(canMove('reserved', 'charge_pending')).toBe(false)
    expect(canMove('accepted', 'charged')).toBe(false)
    expect(canMove('paused', 'charged')).toBe(false)
    expect(canMove('paused', 'charge_pending')).toBe(false)
    expect(canMove('charge_pending', 'accepted')).toBe(false)
    expect(canMove('released', 'reserved')).toBe(false)
  })

  it('lets every state reach an ending, so nothing can be stuck', () => {
    for (const start of COMMITMENT_STATES) {
      if (start === 'draft') continue // a draft nobody signs stays a draft, with nothing locked
      expect([...reachable(start)].some(isEnding), start).toBe(true)
    }
  })

  it('gives every outcome an ending, and every ending an outcome', () => {
    const endings = new Set(Object.values(OUTCOME_ENDINGS))
    expect([...endings].sort()).toEqual([...ENDINGS].sort())
  })

  it('holds a contest only in the states a contest can reach', () => {
    // A contest pauses a reported charge, from accepted or from a pending charge.
    expect(COMMITMENT_STATES.filter((s) => TRANSITIONS[s].includes('paused')).sort()).toEqual([
      'accepted',
      'charge_pending',
    ])
    // It stays on record from then on, and the lock pauses the next report on the commitment at
    // once, so a commitment with a contest never reaches a pending charge again.
    expect([...reachable('paused', 'charge_pending')].sort()).toEqual([...CONTEST_STATES].sort())
    for (const state of COMMITMENT_STATES) {
      expect(canHoldContest(state), state).toBe(CONTEST_STATES.includes(state as never))
    }
    // The lock moves a paused commitment back to accepted only when the supplier withdraws a
    // contested report, so an accepted commitment can hold a contest.
    expect(canMove('paused', 'accepted')).toBe(true)
    expect(canHoldContest('accepted')).toBe(true)
  })

  it('ends a commitment with a contest in a release only by consent or the release date', () => {
    for (const kind of RELEASES_AFTER_CONTEST) expect(OUTCOME_ENDINGS[kind], kind).toBe('released')
    for (const kind of CONSENT_OUTCOMES) expect(RELEASES_AFTER_CONTEST, kind).toContain(kind)
    // A paused commitment releases only by consent, and the release date passes only for an
    // accepted reserve with nothing reported, which is how it is once a contested report is
    // withdrawn.
    expect(RELEASES_AFTER_CONTEST.filter((k) => !isConsentOutcome(k))).toEqual([
      'reached_release_date',
    ])
  })

  it("moves each state the lock takes the supplier's consent in to a release", () => {
    expect(COMMITMENT_STATES.filter(takesConsent)).toEqual(['accepted', 'charge_pending', 'paused'])
    for (const state of CONSENT_STATES) expect(canMove(state, 'released'), state).toBe(true)
    expect(takesConsent('none')).toBe(false)
    // One kind of outcome for each reason a consent can give, each of them a release.
    expect(CONSENT_OUTCOMES).toHaveLength(Object.keys(RELEASE_REASONS).length)
    for (const kind of CONSENT_OUTCOMES) expect(OUTCOME_ENDINGS[kind], kind).toBe('released')
  })

  it('keeps a commitment off the chain until its reserve is locked', () => {
    // Money reaches the lock when a commitment moves to reserved.
    expect([...reachable('draft', 'reserved')].sort()).toEqual([...OFF_CHAIN_STATES].sort())
    // The lock reports every other state for a backing.
    for (const state of COMMITMENT_STATES) {
      expect((RAIL_STATES as readonly string[]).includes(state), state).toBe(!isOffChain(state))
    }
  })
})

describe('the lifecycle page', () => {
  const page = readFileSync(
    join(import.meta.dirname, '../../../fern/docs/pages/commitment-lifecycle.mdx'),
    'utf8',
  )
  // The page draws the lifecycle in several diagrams, so every check reads all of them as one.
  const diagrams = [...page.matchAll(/```mermaid\n([\s\S]*?)```/g)].map((m) => m[1] as string)
  const lines = diagrams.flatMap((d) => d.split('\n').map((line) => line.trim()))
  const classed = (name: string) => [
    ...new Set(
      lines.flatMap((line) => {
        const m = /^class ([a-z_,]+) ([A-Za-z]+)$/.exec(line)
        return m && m[2] === name ? (m[1] as string).split(',') : []
      }),
    ),
  ]
  const arrows = lines.filter((line) => line.includes('-->'))

  // A counter-offer moves a draft to itself, which the page marks as coming, since no SDK call
  // opens a thread order yet.
  const COMING = ['draft draft']
  it('has diagrams to read', () => {
    expect(diagrams.length).toBeGreaterThan(0)
  })

  it('draws every state and nothing else', () => {
    const drawn = lines.flatMap((line) => /^state "[^"]+" as ([a-z_]+)$/.exec(line)?.[1] ?? [])
    expect([...new Set(drawn)].sort()).toEqual([...COMMITMENT_STATES].sort())
  })

  it('draws every move once, each with who makes it', () => {
    const edges = arrows.flatMap((line) => {
      const m = /^([a-z_]+) --> ([a-z_]+)\b/.exec(line)
      return m ? [`${m[1]} ${m[2]}`] : []
    })
    const listed = Object.entries(TRANSITIONS).flatMap(([from, targets]) =>
      targets.map((to) => `${from} ${to}`),
    )
    expect(edges.sort()).toEqual(listed.filter((e) => !COMING.includes(e)).sort())
    expect(lines.some((line) => /^note (left|right) of draft: .*\bcoming\b/i.test(line))).toBe(true)
    for (const line of arrows) expect(line).toMatch(/: \S/)
  })

  it('marks the states off the chain and the endings', () => {
    expect(classed('offChain').sort()).toEqual([...OFF_CHAIN_STATES].sort())
    expect(classed('ending').sort()).toEqual([...ENDINGS].sort())
  })

  it("lists each ending's outcomes as the spec holds them", () => {
    const section = page.slice(page.indexOf('## The four endings'))
    const listed = Object.fromEntries(
      ENDINGS.map((ending: Ending) => {
        const label = ending[0]?.toUpperCase() + ending.slice(1)
        const row = new RegExp(`^\\| ${label} \\| ([^|]+) \\|`, 'm').exec(section)?.[1] ?? ''
        return [ending, [...row.matchAll(/`([a-z_0-9]+)`/g)].map((m) => m[1]).sort()]
      }),
    )
    const held = Object.fromEntries(
      ENDINGS.map((ending: Ending) => [
        ending,
        Object.entries(OUTCOME_ENDINGS)
          .filter(([, e]) => e === ending)
          .map(([kind]) => kind)
          .sort(),
      ]),
    )
    expect(listed).toEqual(held)
  })
})
