import { toWire } from '@avow-finance/spec'
import { type Address, getAddress } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MODERATO_FACTORIES,
  MODERATO_FACTORY,
  MODERATO_FACTORY_CREATED_IN,
  type TrustedFactory,
} from '../moderato.js'
import { fakeChain } from '../test/fake-chain.js'
import { deployment, LOCK, LOCK_BLOCK } from '../test/sandbox-business.js'
import {
  DEPLOYMENT_FILE_LASTS_MS,
  factoriesToRead,
  loadSandboxDeployment,
  oldestTrustedBlock,
  trustedFactories,
  trustedFactory,
} from './deployment.js'
import { liveKeys, lockCreatedIn } from './keys.js'
import { sandboxTestSellers } from './test-sellers.js'
import { trustedChainReader, trustedLockReaders } from './trusted-readers.js'

const STRANGER: Address = '0x00000000000000000000000000000000000000ff'

/** A sandbox screen that publishes these settings. */
const publishing =
  (settings: unknown): typeof fetch =>
  async () =>
    new Response(JSON.stringify(toWire(settings)), { status: 200 })

describe('the factories the SDK trusts', () => {
  it('are listed oldest first on Moderato, and there are none on any other chain', () => {
    expect(trustedFactories(42431)).toBe(MODERATO_FACTORIES)
    expect(trustedFactories(1)).toEqual([])
    expect(MODERATO_FACTORIES[0]).toEqual({
      address: MODERATO_FACTORY,
      createdIn: MODERATO_FACTORY_CREATED_IN,
    })
  })

  it('include the factory with the supplier registry, created after the first', () => {
    const registryFactory = trustedFactory(42431, '0xeec6e0c0a212868d4bb7c5857338de57e4ca8b91')
    expect(registryFactory).toEqual({
      address: '0xEeC6E0C0a212868D4BB7C5857338DE57E4Ca8b91',
      createdIn: 45_516_423n,
    })
    // Oldest first, so the scan for live keys still starts at the first factory.
    for (let i = 1; i < MODERATO_FACTORIES.length; i++) {
      expect(MODERATO_FACTORIES[i]?.createdIn).toBeGreaterThan(
        MODERATO_FACTORIES[i - 1]?.createdIn ?? 0n,
      )
    }
    expect(oldestTrustedBlock(42431)).toBe(MODERATO_FACTORY_CREATED_IN)
  })

  it('are what a service on a trusted factory reads, and a service on its own factory reads that one', () => {
    expect(factoriesToRead(42431, MODERATO_FACTORY)).toEqual(
      MODERATO_FACTORIES.map((f) => f.address),
    )
    expect(factoriesToRead(42431, STRANGER)).toEqual([STRANGER])
    expect(factoriesToRead(1, MODERATO_FACTORY)).toEqual([MODERATO_FACTORY])
  })

  it('include the factory with the guarded changes, created after the others', () => {
    expect(trustedFactory(42431, '0x1fc36829ce3f907ac103512a7dec87fa3af67a97')).toEqual({
      address: '0x1fC36829ce3f907ac103512a7DeC87fA3aF67a97',
      createdIn: 46_037_634n,
    })
    expect(MODERATO_FACTORIES.at(-1)?.address).toBe('0x1fC36829ce3f907ac103512a7DeC87fA3aF67a97')
  })

  it("can't be changed by anything else running in the process", () => {
    expect(() =>
      (MODERATO_FACTORIES as TrustedFactory[]).push(MODERATO_FACTORIES[0] as never),
    ).toThrow(TypeError)
    expect(() => {
      ;(MODERATO_FACTORIES[0] as { address: Address }).address = STRANGER
    }).toThrow(TypeError)
    expect(trustedFactory(42431, STRANGER)).toBeNull()
  })

  it('give a reader over all of them, and one lock reader each, on a chain the SDK trusts', () => {
    const client = fakeChain({
      factory: MODERATO_FACTORY,
      account: STRANGER,
      lock: LOCK,
      lockBlock: LOCK_BLOCK,
      latest: LOCK_BLOCK,
    }).client
    expect(trustedChainReader(client, 42431)).not.toBeNull()
    expect(trustedChainReader(client, 1)).toBeNull()
    expect(trustedLockReaders(client, 42431).map((r) => r.factory)).toEqual(
      MODERATO_FACTORIES.map((f) => f.address),
    )
    expect(trustedLockReaders(client, 1)).toEqual([])
  })

  it('find a factory by address in any case, and only on its own chain', () => {
    expect(trustedFactory(42431, MODERATO_FACTORY.toLowerCase() as Address)).toEqual(
      MODERATO_FACTORIES[0],
    )
    expect(trustedFactory(42431, STRANGER)).toBeNull()
    expect(trustedFactory(1, MODERATO_FACTORY)).toBeNull()
  })
})

describe('loading the sandbox deployment', () => {
  it('takes settings that name a trusted factory', async () => {
    const loaded = await loadSandboxDeployment(
      'https://try.testnet.avow.finance',
      publishing(deployment),
    )
    expect(loaded.factory.toLowerCase()).toBe(MODERATO_FACTORY.toLowerCase())
  })

  it('refuses settings that name any other factory, and says which it trusts', async () => {
    await expect(
      loadSandboxDeployment(
        'https://try.testnet.avow.finance',
        publishing({ ...deployment, factory: STRANGER }),
      ),
    ).rejects.toThrow(`the SDK trusts only ${MODERATO_FACTORY}`)
  })
})

describe('how often the deployment file is read', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  /** A screen that counts its reads and answers each with what `answers` gives. */
  function screen(answers: () => Response = () => Response.json(toWire(deployment))) {
    const seen = { reads: 0 }
    const send: typeof fetch = async () => {
      seen.reads += 1
      return answers()
    }
    return { seen, send }
  }

  it('is once for every call of a process, reads at the same moment among them', async () => {
    const { seen, send } = screen()
    const both = await Promise.all([
      loadSandboxDeployment(undefined, send),
      loadSandboxDeployment(undefined, send),
    ])
    expect(both[0]).toEqual(both[1])
    await loadSandboxDeployment(undefined, send)
    expect(seen.reads).toBe(1)
    // Another screen, or another way of reaching it, is read for itself.
    await loadSandboxDeployment('https://other.example.test', send)
    expect(seen.reads).toBe(2)
    const other = screen()
    await loadSandboxDeployment(undefined, other.send)
    expect(other.seen.reads).toBe(1)
  })

  it('is again once the read is old, so a server that runs for days finds a new deployment', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let settings: unknown = deployment
    const { seen, send } = screen(() => Response.json(toWire(settings)))
    await loadSandboxDeployment(undefined, send)
    const newer = (MODERATO_FACTORIES[2] as TrustedFactory).address
    settings = { ...deployment, factory: newer }
    vi.setSystemTime(Date.now() + DEPLOYMENT_FILE_LASTS_MS - 1)
    expect(getAddress((await loadSandboxDeployment(undefined, send)).factory)).toBe(
      getAddress(deployment.factory),
    )
    vi.setSystemTime(Date.now() + 1)
    expect(getAddress((await loadSandboxDeployment(undefined, send)).factory)).toBe(
      getAddress(newer),
    )
    expect(seen.reads).toBe(2)
  })

  it('is again after a read that failed or that the screen answered with an error', async () => {
    const answers = [
      () => {
        throw new TypeError('fetch failed')
      },
      () => new Response('down', { status: 503 }),
      () => Response.json(toWire(deployment)),
    ]
    const { seen, send } = screen(() => (answers.shift() as () => Response)())
    await expect(loadSandboxDeployment(undefined, send)).rejects.toThrow("didn't answer")
    await expect(loadSandboxDeployment(undefined, send)).rejects.toThrow("doesn't describe")
    expect((await loadSandboxDeployment(undefined, send)).chainId).toBe(42431)
    expect(seen.reads).toBe(3)
  })

  it.each<[string, () => Response]>([
    ['a sign-in page', () => new Response('<html>Sign in to the wifi</html>', { status: 200 })],
    [
      'a body cut short',
      () => new Response(JSON.stringify(toWire(deployment)).slice(0, 40), { status: 200 }),
    ],
    [
      "a factory the SDK doesn't trust",
      () => Response.json(toWire({ ...deployment, factory: STRANGER })),
    ],
  ])('is again after %s, though it came with a 200', async (_what, bad) => {
    const answers = [bad, () => Response.json(toWire(deployment))]
    const { seen, send } = screen(() => (answers.shift() as () => Response)())
    await expect(loadSandboxDeployment(undefined, send)).rejects.toThrow()
    expect((await loadSandboxDeployment(undefined, send)).chainId).toBe(42431)
    expect(seen.reads).toBe(2)
  })

  it('is again when the clock was set back, and that read is then shared', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { seen, send } = screen()
    await loadSandboxDeployment(undefined, send)
    vi.setSystemTime(Date.now() - 3_600_000)
    await loadSandboxDeployment(undefined, send)
    await loadSandboxDeployment(undefined, send)
    expect(seen.reads).toBe(2)
  })

  it('never makes a caller content with an older read wait on a newer one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    let slow = false
    const send: typeof fetch = () =>
      slow ? new Promise(() => {}) : Promise.resolve(Response.json(toWire(deployment)))
    await loadSandboxDeployment(undefined, send)
    vi.setSystemTime(Date.now() + 6_000)
    slow = true
    // The sellers' list is read again and never answers, and the deployment is known all the same.
    void sandboxTestSellers({ fetch: send })
    expect((await loadSandboxDeployment(undefined, send)).chainId).toBe(42431)
  })

  it("is again within seconds for the test sellers' offers, whose prices can change", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { seen, send } = screen()
    await sandboxTestSellers({ fetch: send })
    await sandboxTestSellers({ fetch: send })
    expect(seen.reads).toBe(1)
    vi.setSystemTime(Date.now() + 5_000)
    await sandboxTestSellers({ fetch: send })
    expect(seen.reads).toBe(2)
  })
})

describe('where the scan for live keys starts', () => {
  it('is the oldest trusted factory, so a key authorized for a lock from an earlier factory is found', async () => {
    const oldKey: Address = getAddress('0x00000000000000000000000000000000000000a1')
    const chain = fakeChain({
      factory: MODERATO_FACTORY,
      account: STRANGER,
      lock: LOCK,
      lockBlock: LOCK_BLOCK,
      latest: LOCK_BLOCK + 10n,
      // A key from the account's earlier lock, authorized before this lock was created.
      keys: [{ key: oldKey, block: MODERATO_FACTORY_CREATED_IN + 5n }],
    })
    expect(oldestTrustedBlock(42431)).toBe(MODERATO_FACTORY_CREATED_IN)
    expect(await liveKeys(chain.client, STRANGER, oldestTrustedBlock(42431))).toContain(oldKey)
    // Starting at this lock's block would have missed it.
    expect(await liveKeys(chain.client, STRANGER, LOCK_BLOCK)).not.toContain(oldKey)
    expect(() => oldestTrustedBlock(1)).toThrow('trusts no factory on chain 1')
  })
})

describe('finding the block a lock was created in', () => {
  it("starts from the creation block of the lock's own factory", async () => {
    const chain = fakeChain({
      factory: MODERATO_FACTORY,
      account: STRANGER,
      lock: LOCK,
      lockBlock: MODERATO_FACTORY_CREATED_IN,
      latest: MODERATO_FACTORY_CREATED_IN + 10n,
    })
    expect(
      await lockCreatedIn({
        client: chain.client,
        factory: MODERATO_FACTORY,
        account: STRANGER,
        lock: LOCK,
      }),
    ).toBe(MODERATO_FACTORY_CREATED_IN)
    expect(chain.ranges.at(-1)?.[0]).toBe(MODERATO_FACTORY_CREATED_IN)
  })

  it("refuses a factory whose creation block the SDK doesn't know", async () => {
    await expect(
      lockCreatedIn({
        client: { getBlockNumber: async () => 0n } as never,
        factory: STRANGER,
        account: STRANGER,
        lock: STRANGER,
      }),
    ).rejects.toThrow("isn't one the SDK knows the creation block of")
  })
})
