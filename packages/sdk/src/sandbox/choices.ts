import { type Hex, isHash } from 'viem'
import { inTurn, isRecord, readJson, type SandboxStore, write } from './store.js'

/**
 * Why the agent chose each seller, written by the SDK from the choice it made as it orders, never
 * by a model and never afterwards. The folder keeps the words by the order's commitment id before
 * the order is sent, so an order another run funds still has them, and the commitment takes them
 * once it's funded. An order nobody gave a reason for keeps none, and an answer then says so.
 */

/** How many choices wait for their order to be funded, newest last. An order that lapsed drops off. */
const CHOICES_MAX = 50

interface KeptChoice {
  commitmentId: Hex
  chosen: string
}

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase()

async function keptChoices(store: SandboxStore): Promise<KeptChoice[]> {
  const text = await store.read('choices')
  if (text === null) return []
  const { choices } = readJson(text, 'choices')
  return (Array.isArray(choices) ? choices : []).flatMap((c: unknown): KeptChoice[] =>
    isRecord(c) &&
    typeof c.commitmentId === 'string' &&
    isHash(c.commitmentId) &&
    typeof c.chosen === 'string'
      ? [{ commitmentId: c.commitmentId, chosen: c.chosen }]
      : [],
  )
}

/**
 * Keeps why an order's seller was chosen, before the order is sent. The words are for an answer
 * later and hold no booking back, so a folder that can't keep them books without them.
 */
export const keepChoice = (
  store: SandboxStore,
  commitmentId: Hex,
  chosen: string | undefined,
): Promise<void> =>
  chosen === undefined
    ? Promise.resolve()
    : inTurn(store, async () => {
        const others = (await keptChoices(store)).filter((c) => !same(c.commitmentId, commitmentId))
        await write(store, 'choices', {
          choices: [...others, { commitmentId, chosen }].slice(-CHOICES_MAX),
        })
      }).catch(() => {})

/** Why an order's seller was chosen, as it was kept when the order was sent, or null for none. */
export const choiceOf = async (store: SandboxStore, commitmentId: Hex): Promise<string | null> =>
  (await keptChoices(store).catch(() => [])).find((c) => same(c.commitmentId, commitmentId))
    ?.chosen ?? null
