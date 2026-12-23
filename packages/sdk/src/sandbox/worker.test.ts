import { budgetBuyer, isSetupBudgetMandate, SERVICE_CATEGORY } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { folderWithAgent } from '../test/agent-folder.js'
import {
  loadAgentItem,
  loadWorkerItem,
  memoryStore,
  saveWorkerItem,
  type WorkerItem,
} from './store.js'
import { workerKeyMandate } from './worker.js'

const BUYER = `sandbox-${'b0'.repeat(20)}`

/** A folder whose agent's key began under the mandate a setup's budget lands. */
async function budgetAgent() {
  const b = budgetBuyer(
    { amount: 400_000_000n, weeklyTotal: 1_200_000_000n, suppliers: ['biz_s'], expiry: 1n },
    { amount: 400_000_000n, weeklyTotal: 1_200_000_000n },
  )
  const made = await folderWithAgent(BUYER, {
    suppliers: b.suppliers,
    categories: b.categories ?? [],
    caps: { perCommitment: b.capPerCommitment, atOnce: b.capOpenReserves },
    ...(b.priceLimit === undefined ? {} : { priceCap: b.priceLimit }),
    ...(b.pricePeriodLimit ? { period: b.pricePeriodLimit } : {}),
    approvalRule: { kind: 'never' },
  })
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('the folder holds an agent')
  return item
}

/** A folder whose agent's key acts under an ordinary mandate, as after a replacement. */
async function plainAgent() {
  const made = await folderWithAgent(BUYER, {
    suppliers: ['biz_s'],
    categories: [SERVICE_CATEGORY],
  })
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('the folder holds an agent')
  return item
}

describe("a worker's own check", () => {
  it("reads whether the key began under a budget on the agent's first mandate", async () => {
    const first = await budgetAgent()
    const now = await plainAgent()
    const worker: WorkerItem = {
      workerKey: `0x${'11'.repeat(32)}`,
      business: first.business,
      agentKey: `0x${'22'.repeat(20)}`,
      // The agent's mandate was replaced since its key began under the budget.
      mandate: now.mandate,
      keyMandate: first.mandate,
      sliceId: `0x${'33'.repeat(32)}`,
      label: null,
      suppliers: [],
    }
    expect(isSetupBudgetMandate(worker.mandate.message)).toBe(false)
    expect(isSetupBudgetMandate(workerKeyMandate(worker))).toBe(true)
    // It's kept with the worker, and read back as it was.
    const store = memoryStore()
    await saveWorkerItem(store, worker)
    const read = await loadWorkerItem(store)
    expect(read && isSetupBudgetMandate(workerKeyMandate(read))).toBe(true)
  })

  it('reads a worker kept before the first mandate was, by the mandate it acts under', async () => {
    const first = await budgetAgent()
    const store = memoryStore()
    await saveWorkerItem(store, {
      workerKey: `0x${'11'.repeat(32)}`,
      business: first.business,
      agentKey: `0x${'22'.repeat(20)}`,
      mandate: first.mandate,
      keyMandate: null,
      sliceId: `0x${'33'.repeat(32)}`,
      label: null,
      suppliers: [],
    })
    const kept = JSON.parse((await store.read('worker')) as string)
    delete kept.keyMandate
    await store.write('worker', JSON.stringify(kept))
    const read = await loadWorkerItem(store)
    expect(read?.keyMandate).toBeNull()
    expect(read && workerKeyMandate(read)).toEqual(first.mandate.message)
  })
})
