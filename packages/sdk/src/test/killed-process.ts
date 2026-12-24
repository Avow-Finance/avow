import type { SandboxStore } from '../sandbox/store.js'

/** What a step of a run that was stopped throws, so a test tells it from a failure. */
export class Killed extends Error {}

/**
 * One run of an agent that dies at its `at`th step, just before the step does anything or just
 * after, and does nothing from then on. A step is each write to the folder, each request and each
 * move of its reserve. A run that never dies is one with no `at`.
 */
export function run(at = Number.POSITIVE_INFINITY, when: 'before' | 'after' = 'before') {
  const steps: string[] = []
  let dead = false
  let die: (error: Killed) => void = () => {}
  const death = new Promise<never>((_, reject) => {
    die = reject
  })
  death.catch(() => {})
  return {
    steps,
    /** Runs the agent until it's done or killed. What a killed one still tries does nothing. */
    live: <T>(agent: () => Promise<T>): Promise<T> => Promise.race([agent(), death]),
    async step<T>(name: string, act: () => Promise<T>): Promise<T> {
      const killed = new Killed(name)
      if (dead) throw killed
      steps.push(name)
      const last = steps.length === at
      const end = () => {
        dead = true
        die(killed)
        return killed
      }
      if (last && when === 'before') throw end()
      const done = await act()
      if (last) throw end()
      if (dead) throw killed
      return done
    },
  }
}
export type Run = ReturnType<typeof run>

/** The folder as a run writes to it, each write one step. */
export const steppedStore = (store: SandboxStore, r: Run): SandboxStore => ({
  ...store,
  read: (item) => store.read(item),
  write: (item, text) => r.step(`write ${item}`, () => store.write(item, text)),
})

/** Requests as a run sends them, each one step. */
export const steppedFetch = (send: typeof fetch, r: Run) =>
  ((input: string | URL | Request, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    return r.step(pathname.replace(/[0-9a-f]{32}/, ':id'), () => send(input, init))
  }) as typeof fetch

/** The agent's key on another machine, with nothing else the folder holds. */
export async function sameKeyElsewhere(store: SandboxStore): Promise<SandboxStore> {
  const items = new Map<string, string>()
  const agent = await store.read('agent')
  if (agent) items.set('agent', agent)
  return {
    read: async (item) => items.get(item) ?? null,
    write: async (item, text) => void items.set(item, text),
  }
}
