import type { CommitmentReference, Mandate } from '@avow-finance/spec'
import type { LockedBacking } from '@avow-finance/verifier'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { AvowApiError } from '../http.js'
import {
  Refusal,
  type SandboxCommitment,
  type SandboxPreflight,
  UnsettledCommitment,
} from './agent.js'
import type { LateChargeReport } from './late-charge.js'
import { checkLoop, type LoopDeps, type LoopStep, LoopStopped, runLoop } from './loop.js'

const SUPPLIER = 'avow-demo-gpu'
const MANDATE_HASH = `0x${'4d'.repeat(32)}` as Hex
const START = 1_800_000_000n
const idOf = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex
const passes: SandboxPreflight = {
  passes: true,
  needsAdministrator: false,
  amounts: {
    needed: 10_000_000n,
    left: 500_000_000n,
    authority: 500_000_000n,
    capPerCommitment: 100_000_000n,
    price: null,
    priceCapPerCommitment: null,
    pricePeriodLimit: null,
    dailyLimit: null,
    dailyLeft: null,
  },
}

/** A world where the agent books, Avow records and the lock moves on a clock the test drives. */
function world(
  o: {
    actions?: Mandate['actions']
    suppliers?: readonly string[]
    check?: SandboxPreflight
    left?: number
    dailyLeft?: number | null
    cancel?: (id: Hex, attempt: number) => Promise<{ cancelledAt: bigint }>
    confirms?: boolean
    releases?: boolean
    acceptDelay?: bigint
    /** Makes the nth booking throw this instead of booking. */
    bookFails?: { nth: number; error: unknown }
    /** Makes the nth booking go unaccepted. */
    unaccepted?: number
    /** Makes the supplier's report request throw this. */
    chargeFails?: unknown
    /** Makes the second booking come back under a mandate the agent no longer holds. */
    mandateReplaced?: boolean
    /** Makes the lock pay a confirmed charge once its contest window closes. */
    pays?: boolean
  } = {},
) {
  let now = START
  let booked = 0
  let cancelAttempts = 0
  const steps: LoopStep[] = []
  const asked: { id: Hex; mandate: Mandate }[] = []
  const times = new Map<Hex, { freeCancelBy: bigint; releaseDate: bigint }>()
  let reportedAt: bigint | null = null
  const mandate = {
    message: { actions: o.actions ?? ['reserve', 'cancel', 'start'], agentKey: '0x1' },
  } as unknown as SandboxCommitment['commitment'] & { message: Mandate }

  const book = async (): Promise<SandboxCommitment> => {
    if (o.bookFails?.nth === booked + 1) throw o.bookFails.error
    booked++
    const nth = booked
    const id = idOf(booked)
    const freeCancelBy = now + 120n
    const noShowFrom = now + 360n
    const releaseDate = now + 480n
    times.set(id, { freeCancelBy, releaseDate })
    const reference = { commitmentId: id } as CommitmentReference
    return {
      reference,
      link: `https://try.testnet.avow.finance/#verify=${booked}`,
      amount: 10,
      left: 490,
      commitment: {
        terms: {
          remedies: {
            freeCancelBy,
            charges: [{ kind: 'noShow', amount: 10_000_000n, earliest: noShowFrom }],
            chargeDeadline: releaseDate,
          },
          backing: { amount: 10_000_000n, releaseDate },
          resolution: { contestWindow: 600n },
        },
        agreement: {
          message: {
            mandateHash: o.mandateReplaced && nth === 2 ? `0x${'99'.repeat(32)}` : MANDATE_HASH,
          },
        },
      },
      verify: async () => [],
      accepted: async () => {
        now += o.acceptDelay ?? 0n
        return o.unaccepted !== nth
      },
    } as unknown as SandboxCommitment
  }

  const backing = async (id: Hex): Promise<LockedBacking | null> => {
    const t = times.get(id)
    if (!t) return null
    const base = { hasReport: false, chargeStart: 0n } as LockedBacking
    if (id === idOf(1)) {
      if (reportedAt === null) return { ...base, state: 'accepted' }
      if (o.confirms === false || now < reportedAt + 60n) {
        return { ...base, state: 'accepted', hasReport: true }
      }
      const chargeStart = reportedAt + 60n
      // A confirmed charge holds its amount, gives the rest back, and pays when the window closes.
      if (o.pays && now >= chargeStart + 600n + 5n) return { ...base, state: 'charged', held: 0n }
      return { ...base, state: 'charge_pending', chargeStart, held: 5_000_000n }
    }
    const released = o.releases !== false && now >= t.releaseDate + 20n
    return { ...base, state: released ? 'released' : 'accepted' }
  }

  const deps: LoopDeps = {
    supplier: { id: SUPPLIER, name: "Avow's demo GPU supplier (test business)" },
    reserve: 10,
    agent: {
      bookable: async () =>
        (o.suppliers ?? [SUPPLIER]).map((id) => ({ id, url: 'https://supplier.test' })),
      mandate: mandate as never,
      mandateHash: MANDATE_HASH,
      check: async () => o.check ?? passes,
      left: async () => o.left ?? 490,
      dailyLeft: async () => (o.dailyLeft === undefined ? null : o.dailyLeft),
      book,
    } as LoopDeps['agent'],
    cancel: async (id) => {
      cancelAttempts++
      if (o.cancel) return o.cancel(id, cancelAttempts)
      return { cancelledAt: now }
    },
    askForLateCharge: async (id, m): Promise<LateChargeReport> => {
      asked.push({ id, mandate: m })
      if (o.chargeFails !== undefined) throw o.chargeFails
      reportedAt = now
      return {
        commitmentId: id,
        amount: 5_000_000n,
        transaction: `0x${'ee'.repeat(32)}`,
        outcome: 'awaiting_avow',
      }
    },
    backing,
    clockMargin: 30n,
    now: () => now,
    sleep: async (ms) => {
      now += BigInt(Math.max(1, Math.round(ms / 1000)))
    },
    onStep: (s) => steps.push(s),
  }
  return {
    deps,
    steps,
    asked,
    booked: () => booked,
    cancelAttempts: () => cancelAttempts,
    reportedAt: () => reportedAt ?? -1n,
    now: () => now,
  }
}

describe('runLoop', () => {
  it('keeps one booking, cancels the other late, and follows both on the lock', async () => {
    const w = world()
    const outcome = await runLoop(w.deps)
    expect(w.booked()).toBe(2)
    expect(outcome.kept?.state).toBe('released')
    expect(outcome.kept?.reference.commitmentId).toBe(idOf(2))
    expect(outcome.cancelled.reference.commitmentId).toBe(idOf(1))
    // Avow is asked to record the cancellation the clock margin inside the late window, and the
    // supplier is asked to report the margin after it, so Avow confirms rather than refers.
    expect(outcome.cancelled.cancelledAt).toBeGreaterThanOrEqual(START + 120n + 30n)
    expect(outcome.cancelled.cancelledAt).toBeLessThanOrEqual(START + 360n - 30n)
    expect(w.reportedAt()).toBeGreaterThanOrEqual(outcome.cancelled.cancelledAt + 30n)
    expect(outcome.cancelled.charge).toMatchObject({ outcome: 'confirmed', amount: 5_000_000n })
    expect(outcome.cancelled.charge.paysAt).not.toBeNull()
    // The supplier is asked about the cancelled booking, with the mandate it was made under.
    expect(w.asked.map((a) => a.id)).toEqual([idOf(1)])
    expect(w.asked[0]?.mandate.actions).toContain('cancel')
    expect(w.steps.map((s) => s.type)).toEqual([
      'booking',
      'booked',
      'booking',
      'booked',
      'accepted',
      'accepted',
      'waiting',
      'cancelling',
      'cancelled',
      'reported',
      'waiting',
    ])
  })

  it('books only the booking it cancels, and follows the charge until the lock pays it', async () => {
    const w = world({ pays: true })
    const outcome = await runLoop({ ...w.deps, shape: { keep: false, untilPaid: true } })
    expect(w.booked()).toBe(1)
    expect(outcome.kept).toBeNull()
    expect(outcome.cancelled.reserve).toBe(10_000_000n)
    expect(outcome.cancelled.charge).toMatchObject({ outcome: 'charged', held: 0n })
    // The run waits past the close of the contest window, which the confirmed charge set.
    const paysAt = w.reportedAt() + 60n + 600n
    expect(w.now()).toBeGreaterThanOrEqual(paysAt)
    expect(w.steps.map((s) => s.type)).toEqual([
      'booking',
      'booked',
      'accepted',
      'waiting',
      'cancelling',
      'cancelled',
      'reported',
      'waiting',
      'waiting',
    ])
    expect(w.steps.at(-1)).toMatchObject({ type: 'waiting', for: 'payment' })
  })

  it('needs room for one reserve when it keeps none, and says where an unpaid charge stands', async () => {
    const single = { keep: false, untilPaid: true }
    // Fifteen dollars left fits one $10 reserve, which the whole loop's two wouldn't.
    const w = world({ left: 15 })
    const outcome = await runLoop({ ...w.deps, shape: single })
    expect(w.booked()).toBe(1)
    // A lock that doesn't pay by the end of the wait leaves the charge overdue, with what it holds.
    expect(outcome.cancelled.charge).toMatchObject({ outcome: 'payment_overdue', held: 5_000_000n })
  })

  it.each([
    [
      'a mandate that names another supplier',
      { suppliers: ['someone-else'] },
      'mandate.supplier_not_allowed',
    ],
    [
      'a mandate that does not permit cancelling',
      { actions: ['reserve'] as Mandate['actions'] },
      'mandate.action_not_permitted',
    ],
    [
      'a booking the check refuses',
      {
        check: {
          ...passes,
          passes: false,
          code: 'mandate.over_commitment_cap',
          layer: 'sdk',
        } as SandboxPreflight,
      },
      'mandate.over_commitment_cap',
    ],
    [
      'a booking the mandate hands to the administrator',
      { check: { ...passes, needsAdministrator: true } as SandboxPreflight },
      'approval.human_required',
    ],
    ['too little authority left for two reserves', { left: 15 }, 'mandate.over_open_reserves_cap'],
    ['too little left on the key today', { dailyLeft: 19.99 }, 'keychain.over_daily_limit'],
  ] as const)('stops before booking anything on %s', async (_, o, reason) => {
    const w = world(o)
    const error = await runLoop(w.deps).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LoopStopped)
    expect((error as LoopStopped).reason).toBe(reason)
    expect(w.booked()).toBe(0)
  })

  it("asks Avow again while Avow's clock says free cancellation is still open", async () => {
    const w = world({
      cancel: async (_, attempt) => {
        if (attempt < 3) {
          throw new AvowApiError('Cancel on the lock', {
            status: 409,
            reason: 'commitment.cancel_on_lock',
            requestId: `0x${'00'.repeat(32)}`,
            definite: true,
          })
        }
        return { cancelledAt: START + 200n }
      },
    })
    const outcome = await runLoop(w.deps)
    expect(w.cancelAttempts()).toBe(3)
    expect(outcome.cancelled.cancelledAt).toBe(START + 200n)
  })

  it('stops with Avow’s reason when Avow refuses the cancellation outright', async () => {
    const w = world({
      cancel: async () => {
        throw new AvowApiError('Closed', {
          status: 409,
          reason: 'commitment.cancel_closed',
          requestId: `0x${'00'.repeat(32)}`,
          definite: true,
        })
      },
    })
    const error = await runLoop(w.deps).catch((e: unknown) => e)
    expect((error as LoopStopped).reason).toBe('commitment.cancel_closed')
    expect(w.asked).toEqual([])
  })

  it('stops without cancelling when the late window is too near its close to confirm', async () => {
    const w = world({ acceptDelay: 170n })
    const error = await runLoop(w.deps).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LoopStopped)
    expect(w.cancelAttempts()).toBe(0)
  })

  it('says where each booking stands when Avow or the release takes longer than the run waits', async () => {
    const w = world({ confirms: false, releases: false })
    const outcome = await runLoop(w.deps)
    expect(outcome.cancelled.charge).toMatchObject({ outcome: 'awaiting_avow', paysAt: null })
    expect(outcome.kept?.state).toBe('accepted')
  })

  describe('a run that stops after booking says what it left in the lock', () => {
    const stopOf = async (w: ReturnType<typeof world>) => {
      const error = await runLoop(w.deps).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(LoopStopped)
      return error as LoopStopped
    }

    it('when the second booking fails', async () => {
      const refusal = new Refusal({
        code: 'keychain.over_daily_limit',
        layer: 'keychain',
        amounts: passes.amounts,
      })
      const stop = await stopOf(world({ bookFails: { nth: 2, error: refusal } }))
      expect(stop.reason).toBe('keychain.over_daily_limit')
      expect(stop.held).toEqual([
        expect.objectContaining({
          role: 'cancelled',
          reference: expect.objectContaining({ commitmentId: idOf(1) }),
          link: 'https://try.testnet.avow.finance/#verify=1',
          reserve: 10_000_000n,
          releaseDate: START + 480n,
          chargeAsked: false,
        }),
      ])
    })

    it.each([
      ['its outcome on the chain is unknown', 'unknown'],
      ['the folder failed to save it after funding', 'yes'],
    ] as const)('when the second booking was sent but %s', async (_, landed) => {
      const unsettled = new UnsettledCommitment('the booking did not finish', {
        reference: { commitmentId: idOf(9) } as CommitmentReference,
        link: 'https://try.testnet.avow.finance/#verify=9',
        amount: 10_000_000n,
        releaseDate: START + 500n,
        landed,
        cause: new Error('cut short'),
      })
      const stop = await stopOf(world({ bookFails: { nth: 2, error: unsettled } }))
      expect(stop.held).toEqual([
        expect.objectContaining({ role: 'cancelled', landed: 'yes' }),
        expect.objectContaining({
          role: 'kept',
          landed,
          reference: expect.objectContaining({ commitmentId: idOf(9) }),
          link: 'https://try.testnet.avow.finance/#verify=9',
          releaseDate: START + 500n,
        }),
      ])
    })

    it('when a crash ends it between the bookings', async () => {
      const stop = await stopOf(
        world({ bookFails: { nth: 2, error: new Error('socket hang up') } }),
      )
      expect(stop.reason).toBeNull()
      expect(stop.message).toContain('socket hang up')
      expect(stop.held.map((h) => h.role)).toEqual(['cancelled'])
    })

    it('when the supplier does not accept', async () => {
      const w = world({ unaccepted: 2 })
      const stop = await stopOf(w)
      expect(stop.held.map((h) => h.role)).toEqual(['cancelled', 'kept'])
      expect(w.cancelAttempts()).toBe(0)
    })

    it('when Avow refuses the cancellation', async () => {
      const w = world({
        cancel: async () => {
          throw new AvowApiError('Closed', {
            status: 409,
            reason: 'commitment.cancel_closed',
            requestId: `0x${'00'.repeat(32)}`,
            definite: true,
          })
        },
      })
      const stop = await stopOf(w)
      expect(stop.reason).toBe('commitment.cancel_closed')
      expect(stop.held.map((h) => [h.role, h.chargeAsked])).toEqual([
        ['cancelled', false],
        ['kept', false],
      ])
      expect(w.asked).toEqual([])
    })

    it('when the supplier is down at the report, after its retries', async () => {
      const down = new AvowApiError('No definite answer from Avow.', {
        status: 0,
        reason: null,
        requestId: `0x${'00'.repeat(32)}`,
        definite: false,
      })
      const stop = await stopOf(world({ chargeFails: down }))
      expect(stop.reason).toBe('service.unavailable')
      // The request may have landed, so the charge it asked for is named against that reserve.
      expect(stop.held.map((h) => [h.role, h.chargeAsked])).toEqual([
        ['cancelled', true],
        ['kept', false],
      ])
    })

    it('when the mandate changed under a booking, once its link is out', async () => {
      const w = world({ mandateReplaced: true })
      const stop = await stopOf(w)
      expect(w.steps.filter((s) => s.type === 'booked')).toHaveLength(2)
      expect(stop.held.map((h) => h.role)).toEqual(['cancelled', 'kept'])
      expect(w.cancelAttempts()).toBe(0)
    })
  })

  it.each([
    ['near the start of the late window', START + 120n + 29n],
    ['near its end', START + 360n - 29n],
  ])('asks for no charge when Avow recorded the cancellation %s', async (_, cancelledAt) => {
    const w = world({ cancel: async () => ({ cancelledAt }) })
    const error = await runLoop(w.deps).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LoopStopped)
    expect((error as LoopStopped).message).toContain('clock margin')
    expect(w.asked).toEqual([])
    expect((error as LoopStopped).held.every((h) => !h.chargeAsked)).toBe(true)
  })

  it('books nothing when the published clock margin leaves no room in the late window', async () => {
    const w = world()
    const error = await runLoop({ ...w.deps, clockMargin: 120n }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(LoopStopped)
    expect((error as LoopStopped).message).toContain('120 seconds')
    expect((error as LoopStopped).held).toEqual([])
    expect(w.booked()).toBe(0)
  })
})

describe('checkLoop', () => {
  it('runs the checks a run makes before it books, and books, cancels and asks nothing', async () => {
    const w = world()
    const checked = await checkLoop(w.deps)
    expect(checked).toMatchObject({ bookings: 2, booking: { supplier: SUPPLIER, reserve: 10 } })
    expect(w.booked()).toBe(0)
    expect(w.cancelAttempts()).toBe(0)
    expect(w.asked).toEqual([])
    expect(w.steps).toEqual([])
  })

  it('stops with the reason a run would stop with', async () => {
    const short = world({ left: 15 })
    await expect(checkLoop(short.deps)).rejects.toMatchObject({
      name: 'LoopStopped',
      reason: 'mandate.over_open_reserves_cap',
    })
    const unnamed = world({ suppliers: [] })
    const real = await runLoop(unnamed.deps).catch((e: unknown) => e)
    await expect(checkLoop(unnamed.deps)).rejects.toMatchObject({
      reason: (real as LoopStopped).reason,
      message: (real as LoopStopped).message,
    })
    expect(short.booked() + unnamed.booked()).toBe(0)
  })
})
