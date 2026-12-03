import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMMITMENT_STATES,
  CONSENT_OUTCOMES,
  CONSENT_STATES,
  CONTESTED_STATES,
  type CommitmentState,
  canMove,
  ENDINGS,
  type Ending,
  isContested,
  isEnding,
  isOffChain,
  OFF_CHAIN_STATES,
  OUTCOME_ENDINGS,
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
    expect(canMove('charge_pending', 'charged')).toBe(true)
    expect(canMove('charge_pending', 'paused')).toBe(true)
    expect(canMove('charge_pending', 'released')).toBe(true)
    expect(canMove('paused', 'resolved')).toBe(true)
    expect(canMove('paused', 'released')).toBe(true)
  })

  it('refuses shortcuts the diagram leaves out', () => {
    expect(canMove('draft', 'reserved')).toBe(false)
    expect(canMove('agreed', 'reserved')).toBe(false)
    expect(canMove('reserved', 'charge_pending')).toBe(false)
    expect(canMove('accepted', 'charged')).toBe(false)
    expect(canMove('paused', 'charged')).toBe(false)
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

  it('carries a contest in exactly the states a commitment reaches only through one', () => {
    // A contest moves a pending charge to paused, and every state after paused keeps it.
    expect(TRANSITIONS.charge_pending).toContain('paused')
    const throughContest = reachable('paused')
    const withoutContest = reachable('draft', 'paused')
    const onlyThrough = [...throughContest].filter((s) => !withoutContest.has(s))
    expect(onlyThrough.sort()).toEqual([...CONTESTED_STATES].sort())
    for (const state of COMMITMENT_STATES) {
      expect(isContested(state), state).toBe(onlyThrough.includes(state))
    }
    // A release comes either way, after a contest only through the supplier's consent.
    expect([...throughContest].filter((s) => withoutContest.has(s))).toEqual(['released'])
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
  const diagram = /```mermaid\n([\s\S]*?)```/.exec(page)?.[1] ?? ''
  const lines = diagram.split('\n').map((line) => line.trim())
  const classed = (name: string) =>
    lines
      .find((line) => line.startsWith('class ') && line.endsWith(` ${name}`))
      ?.slice('class '.length, -name.length - 1)
      .split(',')
      .sort()

  // A counter-offer moves a draft to itself, which the page marks as coming, since no SDK call
  // opens a thread order yet.
  const COMING = ['draft draft']
  // The lock pauses a report Avow referred, left unanswered or saw contested straight from
  // accepted, without passing through charge_pending.
  const LOCK_ONLY = ['accepted paused']

  it('draws every state and nothing else', () => {
    const drawn = lines.flatMap((line) => /^state "[^"]+" as ([a-z_]+)$/.exec(line)?.[1] ?? [])
    expect(drawn.sort()).toEqual([...COMMITMENT_STATES].sort())
  })

  it('draws every move, each with who makes it', () => {
    const edges = lines.flatMap((line) => {
      const m = /^([a-z_]+) --> ([a-z_]+): (.+)$/.exec(line)
      return m ? [`${m[1]} ${m[2]}`] : []
    })
    const listed = Object.entries(TRANSITIONS).flatMap(([from, targets]) =>
      targets.map((to) => `${from} ${to}`),
    )
    expect(edges.sort()).toEqual(
      [...listed.filter((e) => !COMING.includes(e)), ...LOCK_ONLY].sort(),
    )
    for (const e of LOCK_ONLY) expect(listed).not.toContain(e)
    expect(diagram).toContain('note left of draft: Counter-offers are coming')
    // Every arrow carries a label.
    for (const line of lines.filter((l) => l.includes('-->'))) expect(line).toMatch(/: \S/)
  })

  it('marks the states off the chain and the endings', () => {
    expect(classed('offChain')).toEqual([...OFF_CHAIN_STATES].sort())
    expect(classed('ending')).toEqual([...ENDINGS].sort())
  })

  it("lists each ending's outcomes as the spec holds them", () => {
    const section = page.slice(page.indexOf('## The four endings'))
    const rows = [...section.matchAll(/^\| (Expired|Released|Charged|Resolved) \| ([^|]+) \|/gm)]
    const listed = Object.fromEntries(
      rows.map(([, ending, kinds]) => [
        (ending as string).toLowerCase(),
        [...(kinds as string).matchAll(/`([a-z_0-9]+)`/g)].map((m) => m[1]).sort(),
      ]),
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
