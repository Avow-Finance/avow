import type { Hex } from 'viem'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type Run,
  run,
  sameKeyElsewhere,
  steppedFetch,
  steppedStore,
} from '../test/killed-process.js'
import { LOCK } from '../test/sandbox-business.js'
import { FUNDED, offer, sharedSandbox } from '../test/shared-sandbox.js'
import { AlreadyBought, PurchaseUnsettled } from './intents.js'
import type { SandboxStore } from './store.js'

/** What the business's one lock holds, whichever agent or folder reads it. */
const lock = new Map<Hex, { state: string; acceptBy: bigint }>()
const commits = vi.fn()
let clockOffset = 0
const realNow = Date.now.bind(Date)
const clock = () => BigInt(Math.floor(Date.now() / 1000))

vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({ readContract: async () => LOCK }),
}))
vi.mock('./mailbox-context.js', async (original) => {
  const real = await original<typeof import('./mailbox-context.js')>()
  return {
    ...real,
    mailboxContext: async (o: Parameters<typeof real.mailboxContext>[0]) => ({
      ...(await real.mailboxContext(o)),
      held: async (id: Hex) => lock.get(id) ?? null,
      finalizedTime: async () => clock(),
      commit: commits,
      signsOnly: async () => false,
      supplierProfile: async (businessId: string) => ({ businessId }),
    }),
  }
})
vi.mock('./agent.js', async (original) => ({
  ...(await original<typeof import('./agent.js')>()),
  sandboxAgent: async () => ({ checkOrder: async () => ({ passes: true }) }),
}))

const { sandboxServices } = await import('./services.js')

type Shared = Awaited<ReturnType<typeof sharedSandbox>>
type Kind = 'service' | 'thread'

/** The approvals Avow gave, by when each ends, and the reserves on their way to the lock. */
let approvals: Map<Hex, bigint>
let inFlight: Map<Hex, bigint>

/** Lets time pass. A reserve on its way lands, and settlement never says anything. */
function pass(seconds: number) {
  clockOffset += seconds * 1000
  for (const [id, at] of inFlight) {
    if (at > clock()) continue
    inFlight.delete(id)
    lock.set(id, { state: 'reserved', acceptBy: clock() + 900n })
  }
}

/** The commitments that stand: accepted, or reserved while their seller can still accept. */
const standing = () =>
  [...lock.values()].filter((b) => b.state === 'accepted' || b.acceptBy > clock())

/** Buys in one run of the agent, or carries on the order an earlier run left open. */
async function buy(s: Shared, store: SandboxStore, kind: Kind, r: Run, resume?: string) {
  commits.mockImplementation(async (q: { agreement: { commitmentId: Hex } }) => {
    const id = q.agreement.commitmentId
    const refused = await r.step('approve', async () => {
      const ends = approvals.get(id)
      if (ends !== undefined) return ends > clock() ? null : 'message.replayed'
      if (!s.avow.approve(id)) return 'purchase.superseded'
      approvals.set(id, clock() + 120n)
      return null
    })
    if (refused) return { ok: false, reason: refused, layer: 'avow' }
    await r.step('send', async () => {
      // It lands as late as its approval lets it.
      if (!lock.has(id)) inFlight.set(id, clock() + 115n)
    })
    await r.step('receipt', async () => pass(116))
    return { ok: true, commitment: { reservedIn: FUNDED }, dependencies: [] }
  })
  const what = resume ? { resume } : { offer, quantity: 2 }
  return r.live(async () => {
    const agent = await sandboxServices({
      store: steppedStore(store, r),
      fetch: steppedFetch(s.fetch, r),
    })
    return kind === 'service'
      ? await agent.buy({ ...what, pollEvery: 1 })
      : await agent.negotiate({ ...what, pollEvery: 1 })
  })
}

beforeEach(() => {
  clockOffset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + clockOffset)
})

describe('a run killed at every step of a purchase', () => {
  const elsewhere = {
    'the same folder': async (_: Shared, store: SandboxStore) => store,
    'the same key on another machine': (_: Shared, store: SandboxStore) => sameKeyElsewhere(store),
    'another agent of the business': (s: Shared) => s.folder(),
  }
  for (const kind of ['service', 'thread'] as const) {
    for (const [who, from] of Object.entries(elsewhere)) {
      for (const when of ['before', 'after'] as const) {
        it(`leaves one ${kind} commitment, asked again from ${who}, killed ${when} the step`, async () => {
          for (let at = 1; ; at++) {
            lock.clear()
            approvals = new Map()
            inFlight = new Map()
            clockOffset = 0
            const s = await sharedSandbox({ sandboxServices, lock, clock })
            const store = await s.folder()
            const r = run(at, when)
            const whole = await buy(s, store, kind, r).then(
              (o) => o.ok,
              () => false,
            )
            if (whole) {
              expect(at, 'the steps of a whole run').toBeGreaterThan(10)
              break
            }
            const retrying = await from(s, store)
            const heard: string[] = []
            let resume: string | undefined
            for (let n = 0; n < 45 && !/^(ok|booked)$/.test(heard.at(-1) ?? ''); n++) {
              const said = await buy(s, retrying, kind, run(), resume).then(
                (o) => (o.ok ? 'ok' : 'ended'),
                (e: unknown) => e,
              )
              resume = undefined
              if (said instanceof AlreadyBought) {
                const { state, order, likeness } = said.earlier
                heard.push(state)
                expect(likeness).toBe('same')
                if (state === 'under_way') resume = order?.orderId
              } else if (said instanceof PurchaseUnsettled) heard.push('unsettled')
              else if (String(said).includes('Carry it on with resume')) {
                // An order kept and never sent is picked up as a restarted command picks it up.
                heard.push('still open')
                const agent = await sandboxServices({ store: retrying, fetch: s.fetch })
                resume = (await agent.unfinished())[0]?.orderId
              } else heard.push(typeof said === 'string' ? said : String(said))
              expect(standing().length, heard.join(', ')).toBeLessThanOrEqual(1)
              pass(60)
            }
            const story = `killed at ${r.steps.at(-1)}, step ${at}: ${heard.join(', ')}`
            expect(standing(), story).toMatchObject([{ state: 'accepted' }])
            expect(heard.at(-1), story).toMatch(/^(ok|booked)$/)
          }
        }, 240_000)
      }
    }
  }
})
