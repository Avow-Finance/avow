import {
  cancelSandboxCommitment,
  loadSandboxDeployment,
  moderatoClient,
  Refusal,
  sandbox,
} from '@avow-finance/sdk'
import { Abis } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import {
  LIVE_PASSPHRASE,
  LIVE_SUPPLIER,
  useSharedBusiness,
} from '../../../scripts/live/shared-business.mjs'

/**
 * How the two limits meet on Moderato. The authority caps what the agent holds at once, and the
 * key's daily limit caps what it moves in a day, cancelled reserves included. Runs when
 * AVOW_LIVE_TEMPO=1, against the run's sandbox business with an agent key made for this file.
 */
const live = process.env.AVOW_LIVE_TEMPO === '1'
const supplier = LIVE_SUPPLIER
const prompts = {
  newPassphrase: async () => LIVE_PASSPHRASE,
  passphrase: async () => LIVE_PASSPHRASE,
  confirm: async () => true,
}
const booking = (reserve: number) => ({
  supplier: supplier.id,
  resource: { gpu: 'H100', count: 8, hours: 1 },
  reserve,
})

describe.skipIf(!live)('the two limits on Moderato', () => {
  it(
    'refuses a third $400 at the keychain, though the agent holds nothing',
    async () => {
      const store = sandbox.memoryStore()
      await useSharedBusiness(store)
      await sandbox.business({
        config: {
          name: 'Limits Live Test',
          authority: 500,
          dailyLimit: 1000,
          suppliers: [supplier],
        },
        prompts,
        store,
        session: null,
        log: () => {},
      })
      const agent = await sandbox.agent({ store, session: null, log: () => {} })
      expect(agent.dailyLimit).toBe(1000)
      // The keychain counts each rise in the lock's approval against the day's limit, and a
      // booking sets the approval to its reserve. So an approval an earlier key left on the run's
      // business, such as the bypass file's dollar, is counted less on the first booking.
      const { token } = await loadSandboxDeployment()
      const leftOver = await moderatoClient().readContract({
        address: token,
        abi: Abis.tip20,
        functionName: 'allowance',
        args: [agent.business.account, agent.business.lock],
      })
      const counted = 800_000_000n - (leftOver < 400_000_000n ? leftOver : 400_000_000n)
      const dailyLeft = 1_000_000_000n - counted
      // The third $400 has to be past what the day has left, or this checks nothing.
      expect(dailyLeft).toBeLessThan(400_000_000n)
      // Twice, the agent books $400 and the business cancels it inside free cancellation.
      for (let i = 0; i < 2; i++) {
        const c = await agent.book(booking(400))
        await cancelSandboxCommitment({ commitmentId: c.commitment.commitmentId, prompts, store })
      }
      expect(await agent.left()).toBe(500)
      expect(await agent.dailyLeft()).toBe(Number(dailyLeft) / 1_000_000)
      const refused = await agent.book(booking(400)).then(
        () => null,
        (error: unknown) => error,
      )
      expect(refused).toBeInstanceOf(Refusal)
      expect(refused).toMatchObject({
        code: 'keychain.over_daily_limit',
        layer: 'keychain',
        amounts: {
          needed: 400_000_000n,
          left: 500_000_000n,
          dailyLimit: 1_000_000_000n,
          dailyLeft,
        },
      })
    },
    15 * 60_000,
  )
})
