import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mandateHash, sellerOnlyMandate } from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { AgentOnlySells, ONLY_SELLS, onlySells } from '../sandbox/only-sells.js'
import { loadAgentItem, memoryStore, type SandboxStore, saveAgentItem } from '../sandbox/store.js'
import { accountSigner, signMandate } from '../sign.js'
import { folderWithAgent } from '../test/agent-folder.js'
import { deployment, domain, LOCK, TOKEN } from '../test/sandbox-business.js'
import { tempFolder } from '../test/temp.js'
import { mcpAgent } from './mcp.js'
import { fileStore } from './platform.js'
import { readSetupInput } from './setup-input.js'

/** The records of an agent connected to sell and to buy nothing. */
async function sellingFolder(store: SandboxStore = memoryStore()) {
  const root = Account.fromSecp256k1(generatePrivateKey())
  const agentKey = generatePrivateKey()
  const businessId = 'sandbox-shop'
  const message = sellerOnlyMandate({
    mandateId: `0x${'11'.repeat(32)}`,
    businessId,
    agentId: 'agt_shop',
    account: root.address,
    agentKey: privateKeyToAccount(agentKey).address,
    token: TOKEN,
    expiry: 1_900_000_000n,
  })
  await saveAgentItem(store, {
    agentKey,
    business: { ...deployment, account: root.address, lock: LOCK, businessId },
    mandate: await signMandate(message, domain, accountSigner(root.address, root)),
    mandateHash: mandateHash(message, domain),
    keyAuthorizedIn: `0x${'ab'.repeat(32)}`,
    suppliers: [],
  })
  return store
}

describe('an agent that only sells, asked to buy', () => {
  it.each([
    'want',
    'check',
    'order',
    'book',
    'confirm_booking',
    'negotiate',
    'search_offers',
    'request_change',
    'top_up',
    'delegate',
    'post_tender',
    'order_award',
  ])('answers %s with what it is and who can buy, and sends nothing', async (tool) => {
    const folder = tempFolder('avow-only-sells-')
    await sellingFolder(fileStore(join(folder, '.avow')))
    let sent = 0
    const agent = mcpAgent(folder, {
      fetch: (async () => {
        sent += 1
        throw new Error('Nothing is sent')
      }) as typeof fetch,
    })
    const answer = await agent.call(tool, {})
    expect(answer.isError).toBe(true)
    expect(answer.text).toContain(ONLY_SELLS)
    expect(sent).toBe(0)
  })

  it.each([
    ['want'],
    ['order'],
    ['negotiate'],
    ['tender'],
    ['ask-to-change'],
    ['top-up'],
    ['loop'],
  ])('stops the command %s the same way', async (command) => {
    const folder = tempFolder('avow-only-sells-')
    await sellingFolder(fileStore(join(folder, '.avow')))
    const cli = fileURLToPath(new URL('../../dist/node/cli.js', import.meta.url))
    const done = spawnSync(process.execPath, [cli, command], {
      cwd: folder,
      env: { ...process.env, HOME: tempFolder('avow-home-'), AVOW_AGENT: '' },
      input: '',
      encoding: 'utf8',
    })
    expect(done.stderr).toContain(ONLY_SELLS)
    expect(done.status).toBe(1)
  })

  it('says of its authority that it only sells, with no buying limit and nothing read or sent', async () => {
    const folder = tempFolder('avow-only-sells-')
    await sellingFolder(fileStore(join(folder, '.avow')))
    let sent = 0
    const agent = mcpAgent(folder, {
      fetch: (async () => {
        sent += 1
        throw new Error('Nothing is sent')
      }) as typeof fetch,
    })
    const told = await agent.call('authority', {})
    expect(told.isError).toBe(false)
    expect(told.text).toContain('This agent only sells for sandbox-shop')
    expect(told.text).toContain('No lock or keychain holds a seller to it')
    expect(told.text).not.toMatch(/\$|commit up to|a day|at once/)
    expect(Object.keys(told.structured).sort()).toEqual([
      'agentId',
      'businessId',
      'expiry',
      'mandateHash',
      'onlySells',
      'screen',
    ])
    expect(sent).toBe(0)
  })

  it('is told apart by its mandate alone', async () => {
    const sells = await loadAgentItem(await sellingFolder())
    const buys = await loadAgentItem(
      (
        await folderWithAgent('sandbox-shop', {
          sells: true,
          suppliers: [],
          categories: ['service'],
        })
      ).store,
    )
    expect(sells && onlySells(sells)).toBe(true)
    expect(buys && onlySells(buys)).toBe(false)
    expect(new AgentOnlySells().code).toBe('mandate.action_not_permitted')
  })
})

describe('a setup that proposes selling and no buying', () => {
  const seller = {
    terms: {
      currency: 'USD',
      limits: [
        {
          category: 'service',
          item: 'Test H100 hour',
          minUnitPrice: '2000000',
          maxUnitsPerOrder: 8,
          maxUnitsPerDay: 20,
        },
      ],
      maxOrderValue: '100000000',
      maxOutstanding: '200000000',
      maxDeliveryHorizon: '86400',
      minLateCancellationBps: 0,
      minNoShowBps: 0,
      maxFreeCancelWindow: '0',
      buyers: [],
      excludedBuyers: [],
      excludedCountries: [],
      requiresBusinessCheck: false,
      negotiable: [],
      approvalRule: { kind: 'never' },
      expiry: '1900000000',
    },
    reason: 'It sells test hours',
  }
  const args = { name: 'Shop agent', businessName: 'Shop', country: 'JP', seller }

  it('is read as one that only sells where the deployment takes one', () => {
    const read = readSetupInput(args, undefined, undefined, true)
    expect(read.buyer).toBeNull()
    expect(read.reasons).toEqual({ buyer: null, seller: { terms: 'It sells test hours' } })
    expect(read.seller?.maxOrderValue).toBe(100_000_000n)
  })

  it('still needs a buyer anywhere else', () => {
    expect(() => readSetupInput(args)).toThrow(
      "This deployment doesn't take a setup without a buyer's mandate",
    )
  })
})
