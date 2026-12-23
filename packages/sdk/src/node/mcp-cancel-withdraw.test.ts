import type { SetupRequest } from '@avow-finance/spec'
import { describe, expect, it, vi } from 'vitest'
import { memoryStore } from '../sandbox/store.js'
import type { WantWithdrawal } from '../sandbox/want-options.js'
import { NOW, setup } from '../test/quoted-want.js'

// What cancelling the folder's want setup came to: Avow cancelled it, and the quotes it kept were
// withdrawn, one taken and one Avow carries no withdrawal for.
const withdrawn: WantWithdrawal[] = [
  { supplier: 'sandbox-tinderbrook', askId: 'a'.repeat(32), outcome: { kind: 'withdrawn' } },
  { supplier: 'sandbox-ashgrove', askId: 'b'.repeat(32), outcome: { kind: 'unavailable' } },
]
const cancelled = { ...setup(undefined), status: { state: 'cancelled', at: NOW } } as SetupRequest
let served: WantWithdrawal[] = withdrawn

vi.mock('../sandbox/want-setup.js', async (original) => ({
  ...(await original<typeof import('../sandbox/want-setup.js')>()),
  cancelWantSetup: async () => ({
    standing: { request: cancelled, link: '', pairingCode: '' },
    withdrawn: served,
  }),
}))

const { setupTools } = await import('./mcp-setup.js')

describe('cancel_setup for a want that kept firm quotes', () => {
  it('says what came of withdrawing each, in words and in its facts, as the command does', async () => {
    served = withdrawn
    const told = await setupTools({ store: memoryStore() }).call('cancel_setup', {})
    expect(told.text).toContain('This agent withdrew 1 firm quote')
    expect(told.text).toContain(
      "Avow didn't take the withdrawal of 1 firm quote, so it lapses by itself",
    )
    expect(told.structured).toMatchObject({
      withdrawn: [
        { supplier: 'sandbox-tinderbrook', outcome: 'withdrawn' },
        { supplier: 'sandbox-ashgrove', outcome: 'unavailable' },
      ],
    })
  })

  it('says nothing of withdrawals when the setup kept no quotes', async () => {
    served = []
    const told = await setupTools({ store: memoryStore() }).call('cancel_setup', {})
    expect(told.text).not.toContain('withdr')
    expect(told.structured).not.toHaveProperty('withdrawn')
  })
})
