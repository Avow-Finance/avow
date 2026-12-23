import { SERVICE_CATEGORY } from '@avow-finance/spec'
import { loadAgentItem, type SandboxStore } from '../sandbox/store.js'
import { folderWithAgent } from './agent-folder.js'
import { deployment, LOCK } from './sandbox-business.js'
import { type avow, BUYER, TINDERBROOK } from './want-setup-avow.js'

/**
 * The person's approval as Avow carries it out: the agent's authority lands in the folder and Avow
 * serves the booking's approval the page signed.
 */
export async function approveSetup(
  fake: ReturnType<typeof avow>,
  store: SandboxStore,
): Promise<void> {
  const terms = fake.asks.at(-1)?.terms as Record<string, unknown>
  const proposed = terms.booking as Record<string, string>
  const made = await folderWithAgent(BUYER, {
    suppliers: [TINDERBROOK],
    categories: [SERVICE_CATEGORY],
  })
  const item = await loadAgentItem(made.store)
  if (!item) throw new Error('the folder holds an agent')
  fake.useMandate(item.mandateHash)
  fake.useBooking({
    type: 'HumanApproval',
    schemaVersion: '1',
    chainId: deployment.chainId,
    lock: LOCK,
    message: {
      mandateHash: item.mandateHash,
      commitmentId: proposed.commitmentId,
      termsHash: proposed.termsHash,
      supplier: TINDERBROOK,
      payee: proposed.payee,
      amount: '76800000',
      nonce: BigInt(`0x${'ab'.repeat(16)}`).toString(),
      expiry: String(Math.floor(Date.now() / 1000) + 600),
    },
    signature: `0x${'00'.repeat(65)}`,
  })
  await store.write('agent', (await made.store.read('agent')) as string)
}
