import {
  agentProposalJson,
  dollars,
  encodeApiBody,
  isKeySignature,
  isTrialProposal,
  mandateHash,
  pairingCode,
  SANDBOX_PATHS,
  sandboxBusinessId,
  setupSigningKeyDigest,
  TRIAL_BUYER_REASONS,
  verifyApiRequest,
} from '@avow-finance/spec'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { Account } from 'viem/tempo'
import { describe, expect, it, vi } from 'vitest'
import { MODERATO_FACTORIES } from '../moderato.js'
import { accountSigner, signMandate } from '../sign.js'
import { deployment, domain, LOCK, supplier, TOKEN } from '../test/sandbox-business.js'
import { sandboxMandate } from './mandate.js'
import { loadAgentItem, memoryStore, saveAgentItem, write } from './store.js'

/**
 * The lock each factory makes for the business's account, and all of them are on chain. Every
 * factory answers the business's lock unless a test names another for a factory.
 */
const factoryLocks = new Map<string, `0x${string}`>()
/** The agent keys the account's keychain shows revoked. */
const revokedKeys = new Set<string>()
vi.mock('../moderato.js', async (original) => ({
  ...(await original<typeof import('../moderato.js')>()),
  moderatoClient: () => ({
    readContract: async ({
      address,
      functionName,
      args,
    }: {
      address: string
      functionName: string
      args: readonly string[]
    }) =>
      functionName === 'getKey'
        ? { isRevoked: revokedKeys.has(String(args[1]).toLowerCase()) }
        : (factoryLocks.get(address.toLowerCase()) ?? LOCK),
    getCode: async () => '0x6080',
  }),
}))

const { approvalLink, approvalRequestLink, connectToBusiness, stopLink } = await import(
  './connect.js'
)

// The business's account, whose address its sandbox id is made from.
const root = Account.fromSecp256k1(generatePrivateKey())
const BUSINESS = sandboxBusinessId(root.address)
const wire = (value: unknown) => JSON.parse(new TextDecoder().decode(encodeApiBody(value)))
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * The sandbox as an agent connecting to it sees it: the screen's config, Avow's API and the demo
 * supplier. The administrator approves on the ask after `approveAfter` asks, signing the mandate
 * for whatever key the agent asked with, as the console does.
 */
function sandbox(
  store: ReturnType<typeof memoryStore>,
  approveAfter = 1,
  bindAfter = 1,
  /** What the deployment's setup choices say, or none for one from before them. */
  choices: object | null = null,
) {
  const asks: { body: unknown; signer: string | null }[] = []
  // Asks made before the agent knew its business, with who signed them and under what.
  const openAsks: { body: unknown; signer: string; verifyingContract: string }[] = []
  const enrollments: unknown[] = []
  const status = (state: 'pending' | 'approved', agentKey: `0x${string}`, extra = {}) => ({
    businessId: BUSINESS,
    agentKey: agentKey.toLowerCase(),
    lock: LOCK.toLowerCase(),
    label: 'Research agent',
    pairingCode: pairingCode(agentKey),
    requestedAt: '1800000000',
    expiresAt: '1800003600',
    signingKey: null,
    state,
    ...extra,
  })
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const path = url.pathname
    if (path === '/config.json') return json(wire(deployment))
    if (path === SANDBOX_PATHS.setupChoices && choices) return json(choices)
    if (url.origin === new URL(supplier.url).origin && path === '/profile') {
      return json({
        businessId: supplier.id,
        account: privateKeyToAccount(generatePrivateKey()).address,
        payee: privateKeyToAccount(generatePrivateKey()).address,
        signingKey: privateKeyToAccount(generatePrivateKey()).address,
      })
    }
    if (!init?.body) return json({ error: { reason: 'supplier.unknown' } }, 404)
    const body = JSON.parse(new TextDecoder().decode(init.body as Uint8Array))
    if (path === SANDBOX_PATHS.openAgentRequests) {
      const checked = verifyApiRequest({
        audience: deployment.apiUrl,
        chainId: deployment.chainId,
        method: 'POST',
        path,
        body: init.body as Uint8Array,
        authorization: new Headers(init.headers).get('authorization'),
      })
      if (!checked.ok) return json({ error: { reason: checked.reason } }, 401)
      const { signer, lock } = checked.value.credentials
      openAsks.push({ body, signer, verifyingContract: lock })
      const state =
        openAsks.length <= bindAfter ? { state: 'open' } : { state: 'bound', businessId: BUSINESS }
      return json({
        agentKey: signer.toLowerCase(),
        label: 'Research agent',
        pairingCode: pairingCode(signer),
        requestedAt: '1800000000',
        expiresAt: '1800003600',
        signingKey: null,
        ...state,
      })
    }
    if (path === SANDBOX_PATHS.agentRequests) {
      // Avow holds the business at LOCK alone, and refuses an ask signed under any other lock.
      const under = verifyApiRequest({
        audience: deployment.apiUrl,
        chainId: deployment.chainId,
        method: 'POST',
        path,
        body: init.body as Uint8Array,
        authorization: new Headers(init.headers).get('authorization'),
      })
      const atLock = under.ok && under.value.credentials.lock.toLowerCase() === LOCK.toLowerCase()
      if ((body as { businessId: string }).businessId !== BUSINESS || !atLock) {
        return json({ error: { reason: 'business.unknown', message: 'No such business' } }, 404)
      }
      asks.push({ body, signer: new Headers(init?.headers).get('authorization') })
      const held = JSON.parse((await store.read('request')) ?? '{}') as { agentKey: `0x${string}` }
      const agentKey = Account.fromSecp256k1(held.agentKey, {
        access: root.address,
      }).accessKeyAddress
      if (asks.length <= approveAfter) return json(status('pending', agentKey))
      const message = sandboxMandate({
        businessId: BUSINESS,
        agentId: 'agt_research',
        account: root.address,
        agentKey,
        suppliers: [supplier.id],
        token: TOKEN,
        capPerCommitment: dollars(500),
        capOpenReserves: dollars(500),
        dailyLimit: dollars(1000),
        expiry: BigInt(Math.floor(Date.now() / 1000)) + 86_400n,
      })
      const mandate = await signMandate(message, domain, accountSigner(root.address, root))
      return json(
        status('approved', agentKey, {
          approval: wire({ mandate, keyAuthorizedIn: `0x${'ab'.repeat(32)}` }),
          supplierRegistration: null,
        }),
      )
    }
    if (path === '/v1/enrollments') {
      enrollments.push(body)
      const m = body.mandate.message
      return json({
        businessId: m.businessId,
        agentId: m.agentId,
        agentKey: m.agentKey,
        mandateHash: `0x${'cd'.repeat(32)}`,
      })
    }
    return json({ error: { reason: 'request.invalid' } }, 404)
  }) as typeof globalThis.fetch
  return { fetch, root, asks, openAsks, enrollments }
}

describe('the proposal a connect request carries', () => {
  const own = {
    buyer: {
      suppliers: [supplier.id],
      categories: ['service' as const],
      capPerCommitment: dollars(10),
      capOpenReserves: dollars(30),
      pricePeriodLimit: null,
      expiry: 1_900_000_000n,
    },
    seller: null,
    reasons: {
      buyer: {
        suppliers: 'The task orders evals from this supplier',
        categories: 'It orders services only',
        capPerCommitment: 'One eval costs about $8',
        capOpenReserves: 'Three evals at most run at once',
        expiry: 'The project ends in a few months',
      },
      seller: null,
    },
  }

  it("carries the agent's own proposal in every ask, open and named, as the spec reads it", async () => {
    const store = memoryStore()
    const world = sandbox(store, 1, 1)
    await connectToBusiness({
      label: 'Research agent',
      store,
      fetch: world.fetch,
      pollEvery: 1,
      proposal: own,
    })
    const sent = wire(agentProposalJson.parse(wire(own)))
    for (const ask of world.openAsks)
      expect(ask.body).toEqual({ label: 'Research agent', proposal: sent })
    for (const ask of world.asks) {
      expect(ask.body).toEqual({ businessId: BUSINESS, label: 'Research agent', proposal: sent })
    }
  })

  it("carries Avow's trial proposal with try, naming the test businesses, and keeps it after a restart", async () => {
    const store = memoryStore()
    const world = sandbox(store, 1, 99)
    const stop = new AbortController()
    await expect(
      connectToBusiness({
        label: 'Research agent',
        store,
        fetch: world.fetch,
        pollEvery: 1,
        proposal: 'try',
        signal: stop.signal,
        onEvent: (e) => {
          if (e.type === 'waiting') stop.abort(new Error('Stopped waiting'))
        },
      }),
    ).rejects.toThrow('Stopped waiting')
    const first = world.openAsks[0]?.body as { proposal: unknown }
    const read = agentProposalJson.parse(first.proposal)
    // This sandbox lists no test sellers, so the trial names the demo GPU supplier alone.
    expect(read.buyer?.suppliers).toEqual([supplier.id])
    expect(read.reasons.buyer).toEqual(TRIAL_BUYER_REASONS)
    const now = BigInt(Math.floor(Date.now() / 1000))
    expect(isTrialProposal(read, { now, testBusinesses: [supplier.id] })).toBe(true)
    // Asked again with no proposal, the waiting request keeps the trial it asked with.
    const again = new AbortController()
    await expect(
      connectToBusiness({
        label: 'Research agent',
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: again.signal,
        onEvent: (e) => {
          if (e.type === 'waiting') again.abort(new Error('Stopped again'))
        },
      }),
    ).rejects.toThrow('Stopped again')
    expect(world.openAsks.at(-1)?.body).toEqual(world.openAsks[0]?.body)
  })

  it('asks again after a restart with the proposal it first asked with, and refuses a different one before sending', async () => {
    const store = memoryStore()
    const world = sandbox(store, 1, 99)
    const waitOnce = async (proposal?: typeof own | 'try') => {
      const stop = new AbortController()
      await expect(
        connectToBusiness({
          label: 'Research agent',
          store,
          fetch: world.fetch,
          pollEvery: 1,
          ...(proposal ? { proposal } : {}),
          signal: stop.signal,
          onEvent: (e) => {
            if (e.type === 'waiting') stop.abort(new Error('Stopped waiting'))
          },
        }),
      ).rejects.toThrow('Stopped waiting')
    }
    await waitOnce(own)
    const first = world.openAsks[0]?.body
    // Asked again with no proposal, the kept one goes out byte for byte.
    await waitOnce()
    expect(world.openAsks.at(-1)?.body).toEqual(first)
    // Asked again with the same proposal, nothing changes either.
    await waitOnce(own)
    expect(world.openAsks.at(-1)?.body).toEqual(first)
    const sent = world.openAsks.length
    const bigger = { ...own, buyer: { ...own.buyer, capOpenReserves: dollars(300) } }
    for (const other of [bigger, 'try' as const]) {
      await expect(
        connectToBusiness({
          label: 'Research agent',
          store,
          fetch: world.fetch,
          pollEvery: 1,
          proposal: other,
        }),
      ).rejects.toThrow(/already asked with another proposal/)
    }
    expect(world.openAsks).toHaveLength(sent)
  })

  it("refuses before sending a seller's mandate from an agent that doesn't sell, or a proposal the spec won't read", async () => {
    const seller = {
      ...own,
      reasons: { ...own.reasons, seller: { terms: 'It sells evals' } },
      seller: {} as never,
    }
    for (const proposal of [
      seller,
      {
        ...own,
        reasons: { ...own.reasons, buyer: { ...own.reasons.buyer, categories: undefined } },
      },
    ]) {
      const store = memoryStore()
      const world = sandbox(store)
      await expect(
        connectToBusiness({
          label: 'Research agent',
          store,
          fetch: world.fetch,
          pollEvery: 1,
          proposal,
        }),
      ).rejects.toThrow(RangeError)
      expect(world.openAsks).toHaveLength(0)
    }
  })
})

describe('connecting an agent to a business', () => {
  it('asks under the factory without a business, and once an approval binds it, connects there with the same key', async () => {
    const store = memoryStore()
    const world = sandbox(store, 1, 2)
    const events: { type: string; businessId?: string | null }[] = []
    const item = await connectToBusiness({
      label: 'Research agent',
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) =>
        events.push(
          'businessId' in e ? { type: e.type, businessId: e.businessId } : { type: e.type },
        ),
    })
    expect(events).toEqual([
      { type: 'asked', businessId: null },
      { type: 'waiting' },
      { type: 'waiting' },
      { type: 'bound', businessId: BUSINESS },
      { type: 'waiting' },
      { type: 'approved' },
      { type: 'enrolled' },
    ])
    // Each open ask was signed by the agent's own key, under the factory, and names no business.
    expect(world.openAsks).toHaveLength(3)
    const key = item.mandate.message.agentKey.toLowerCase()
    for (const ask of world.openAsks) {
      expect(ask.body).toEqual({ label: 'Research agent' })
      expect(ask.signer.toLowerCase()).toBe(key)
      expect(ask.verifyingContract.toLowerCase()).toBe(deployment.factory.toLowerCase())
    }
    // Then it asked the business it was bound to, with the same key, and enrolled there.
    expect(world.asks.length).toBeGreaterThan(0)
    for (const ask of world.asks) {
      expect(ask.body).toEqual({ businessId: BUSINESS, label: 'Research agent' })
    }
    expect(item.business).toMatchObject({ businessId: BUSINESS, account: world.root.address })
  })

  it('picks up an open request after a restart, with the same key and pairing code', async () => {
    const store = memoryStore()
    const world = sandbox(store, 1, 99)
    const stop = new AbortController()
    const codes: string[] = []
    const first = connectToBusiness({
      label: 'Research agent',
      store,
      fetch: world.fetch,
      pollEvery: 1,
      signal: stop.signal,
      onEvent: (e) => {
        if (e.type === 'asked') codes.push(e.pairingCode)
        if (e.type === 'waiting') stop.abort(new Error('Stopped waiting'))
      },
    })
    await expect(first).rejects.toThrow('Stopped waiting')
    const second = new AbortController()
    await expect(
      connectToBusiness({
        label: 'Research agent',
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: second.signal,
        onEvent: (e) => {
          if (e.type === 'asked') codes.push(e.pairingCode)
          if (e.type === 'waiting') second.abort(new Error('Stopped again'))
        },
      }),
    ).rejects.toThrow('Stopped again')
    expect(codes).toHaveLength(2)
    expect(codes[0]).toBe(codes[1])
    expect(new Set(world.openAsks.map((a) => a.signer)).size).toBe(1)
  })

  it('asks with a key of its own, waits for the approval, enrolls, and keeps what every call reads', async () => {
    const store = memoryStore()
    const world = sandbox(store, 2)
    const events: string[] = []
    const item = await connectToBusiness({
      businessId: BUSINESS,
      label: 'Research agent',
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => events.push(e.type),
    })
    expect(events).toEqual(['asked', 'waiting', 'waiting', 'approved', 'enrolled'])
    // Every ask names the business and the label, and is signed.
    expect(world.asks).toHaveLength(3)
    for (const ask of world.asks) {
      expect(ask.body).toEqual({ businessId: BUSINESS, label: 'Research agent' })
      expect(ask.signer).toMatch(/^Avow /)
    }
    expect(world.enrollments).toHaveLength(1)
    // The agent item is the one sandboxAgent and the MCP server read, with the agent's own key.
    const kept = await loadAgentItem(store)
    expect(kept?.business).toMatchObject({
      businessId: BUSINESS,
      account: world.root.address,
      lock: LOCK,
    })
    expect(kept?.mandate.message.agentId).toBe('agt_research')
    expect(kept?.mandateHash).toBe(`0x${'cd'.repeat(32)}`)
    expect(kept?.suppliers).toEqual([supplier])
    const agentAddress = Account.fromSecp256k1(item.agentKey, {
      access: world.root.address,
    }).accessKeyAddress
    expect(kept?.mandate.message.agentKey.toLowerCase()).toBe(agentAddress.toLowerCase())
    // No business key was ever on this machine.
    expect(await store.read('business')).toBeNull()
  })

  it('asks with the same key after a restart, so the pairing code stays the same', async () => {
    const store = memoryStore()
    const world = sandbox(store, 99)
    const codes: string[] = []
    const run = () => {
      const stop = new AbortController()
      return connectToBusiness({
        businessId: BUSINESS,
        label: 'Research agent',
        store,
        fetch: world.fetch,
        pollEvery: 1,
        signal: stop.signal,
        onEvent: (e) => {
          if (e.type === 'asked') codes.push(e.pairingCode)
          if (e.type === 'waiting') stop.abort(new Error('stopped'))
        },
      }).catch(() => null)
    }
    await run()
    await run()
    expect(codes).toHaveLength(2)
    expect(codes[0]).toBe(codes[1])
  })

  it('refuses an approval for another agent', async () => {
    const store = memoryStore()
    const world = sandbox(store, 0)
    const realFetch = world.fetch
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      // The request item swapped for another key after asking, as a mixed-up approval would be.
      if (new URL(String(input)).pathname === SANDBOX_PATHS.agentRequests) {
        await store.write(
          'request',
          JSON.stringify({ agentKey: generatePrivateKey(), businessId: BUSINESS }),
        )
      }
      return realFetch(input, init)
    }) as typeof globalThis.fetch
    await expect(
      connectToBusiness({
        businessId: BUSINESS,
        label: 'Research agent',
        store,
        fetch,
        pollEvery: 1,
      }),
    ).rejects.toThrow(/another agent/)
    expect(await loadAgentItem(store)).toBeNull()
  })

  it('stops waiting once the business declines, instead of asking forever', async () => {
    const store = memoryStore()
    const world = sandbox(store, 1_000)
    let asked = 0
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const answer = await world.fetch(input, init)
      if (new URL(String(input)).pathname !== SANDBOX_PATHS.agentRequests) return answer
      asked++
      if (asked < 3) return answer
      // Avow answers a declined key as lapsed.
      return json({ ...((await answer.json()) as object), state: 'expired' })
    }) as typeof globalThis.fetch
    await expect(
      connectToBusiness({
        businessId: BUSINESS,
        label: 'Research agent',
        store,
        fetch,
        pollEvery: 1,
      }),
    ).rejects.toThrow(/declined this agent's request/)
    expect(await loadAgentItem(store)).toBeNull()
  })

  it('refuses a name with a hidden or direction-changing character before asking anyone', async () => {
    for (const label of ['Agent \u202etcennoc ot sksa', 'Agent\u200bname', 'Agent "approved"']) {
      const store = memoryStore()
      const sent: string[] = []
      const fetch = (async (input: string | URL | Request) => {
        sent.push(String(input))
        return json({})
      }) as typeof globalThis.fetch
      await expect(
        connectToBusiness({ businessId: BUSINESS, label, store, fetch }),
      ).rejects.toThrow(/^The name can't be used, since it holds U\+[0-9A-F]{4} at code point \d+/)
      expect(sent).toEqual([])
      expect(await store.read('request')).toBeNull()
    }
  })

  it('resumes a request an earlier version saved under a name the rule now refuses, and no other', async () => {
    const store = memoryStore()
    const world = sandbox(store)
    const old = 'Agent \u202etcennoc'
    await write(store, 'request', {
      agentKey: generatePrivateKey(),
      businessId: BUSINESS,
      label: old,
    })
    const item = await connectToBusiness({
      businessId: BUSINESS,
      label: old,
      store,
      fetch: world.fetch,
      pollEvery: 1,
    })
    expect(item.business.businessId).toBe(BUSINESS)
    expect(world.asks[0]?.body).toMatchObject({ label: old })

    // A saved name even the rule it was first asked under refuses is checked as a new one.
    const broken = memoryStore()
    await write(broken, 'request', {
      agentKey: generatePrivateKey(),
      businessId: BUSINESS,
      label: 'bad\u0007name',
    })
    await expect(
      connectToBusiness({
        businessId: BUSINESS,
        label: 'bad\u0007name',
        store: broken,
        fetch: sandbox(broken).fetch,
      }),
    ).rejects.toThrow(/name can't be used, since it holds U\+0007/)

    // Asking without naming that business is another request, with a new key, so the rule holds.
    const other = memoryStore()
    await write(other, 'request', {
      agentKey: generatePrivateKey(),
      businessId: BUSINESS,
      label: old,
    })
    await expect(
      connectToBusiness({ label: old, store: other, fetch: sandbox(other).fetch }),
    ).rejects.toThrow(/name can't be used/)
  })

  it('asks under the trimmed name with each wide space made plain, and says so', async () => {
    const store = memoryStore()
    const world = sandbox(store)
    const heard: string[] = []
    await connectToBusiness({
      businessId: BUSINESS,
      label: '  リサーチ\u3000エージェント ',
      store,
      fetch: world.fetch,
      pollEvery: 1,
      onEvent: (e) => {
        if (e.type === 'asked') heard.push(e.label)
      },
    })
    expect(heard).toEqual(['リサーチ エージェント'])
    expect(world.asks[0]?.body).toMatchObject({ label: 'リサーチ エージェント' })
  })

  /** A folder holding an agent enrolled earlier, under `agentKey`. */
  async function heldAgent(
    store: ReturnType<typeof memoryStore>,
    world: ReturnType<typeof sandbox>,
    agentKey = privateKeyToAccount(generatePrivateKey()).address,
  ) {
    const message = sandboxMandate({
      businessId: BUSINESS,
      agentId: 'agt_old',
      account: world.root.address,
      agentKey,
      suppliers: [supplier.id],
      token: TOKEN,
      capPerCommitment: dollars(1),
      capOpenReserves: dollars(1),
      dailyLimit: dollars(1),
      expiry: 1_900_000_000n,
    })
    await saveAgentItem(store, {
      agentKey: generatePrivateKey(),
      business: { ...deployment, account: world.root.address, lock: LOCK, businessId: BUSINESS },
      mandate: await signMandate(message, domain, accountSigner(world.root.address, world.root)),
      mandateHash: mandateHash(message, domain),
      keyAuthorizedIn: `0x${'ab'.repeat(32)}`,
      suppliers: [supplier],
    })
  }

  it('says a folder whose key its business revoked is stopped for good, and asks nothing', async () => {
    const store = memoryStore()
    const world = sandbox(store)
    const agentKey = privateKeyToAccount(generatePrivateKey()).address
    await heldAgent(store, world, agentKey)
    revokedKeys.add(agentKey.toLowerCase())
    const refused = connectToBusiness({
      businessId: BUSINESS,
      label: 'x',
      store,
      fetch: world.fetch,
    })
    await expect(refused).rejects.toThrow(/revoked by its business, which stopped it for good/)
    await expect(refused).rejects.toThrow(/A stopped key never comes back/)
    await expect(refused).rejects.toMatchObject({ code: 'agent.revoked' })
    expect(world.asks).toEqual([])
    expect(world.openAsks).toEqual([])
    revokedKeys.delete(agentKey.toLowerCase())
  })

  it('refuses to run in a folder that already has an agent', async () => {
    const store = memoryStore()
    const world = sandbox(store)
    await heldAgent(store, world)
    await expect(
      connectToBusiness({ businessId: BUSINESS, label: 'x', store, fetch: world.fetch }),
    ).rejects.toThrow(/already has an agent/)
  })

  it('connects at the lock Avow holds the business at, when someone made it a lock at another factory too', async () => {
    // Anyone can create an account's lock at any factory. Here a stray lock from the oldest
    // trusted factory is on chain beside the business's own, which Avow registered.
    const stray = privateKeyToAccount(generatePrivateKey()).address
    factoryLocks.set(MODERATO_FACTORIES[0]?.address.toLowerCase() as string, stray)
    try {
      const store = memoryStore()
      const world = sandbox(store, 0)
      await connectToBusiness({ businessId: BUSINESS, label: 'x', store, fetch: world.fetch })
      const kept = (await loadAgentItem(store))?.business
      expect(kept?.lock).toBe(LOCK)
      expect(kept?.factory).toBe(MODERATO_FACTORIES[1]?.address)
    } finally {
      factoryLocks.clear()
    }
  })

  it('connects at the first lock when the stray lock is at the later factory', async () => {
    const stray = privateKeyToAccount(generatePrivateKey()).address
    factoryLocks.set(MODERATO_FACTORIES[1]?.address.toLowerCase() as string, stray)
    try {
      const store = memoryStore()
      const world = sandbox(store, 0)
      await connectToBusiness({ businessId: BUSINESS, label: 'x', store, fetch: world.fetch })
      const kept = (await loadAgentItem(store))?.business
      expect(kept?.lock).toBe(LOCK)
      expect(kept?.factory).toBe(MODERATO_FACTORIES[0]?.address)
    } finally {
      factoryLocks.clear()
    }
  })

  it('stops at a refusal that says anything other than that Avow holds no business at the lock', async () => {
    const store = memoryStore()
    const world = sandbox(store, 0)
    const refusing = (async (input: string | URL | Request, init?: RequestInit) =>
      new URL(String(input)).pathname === SANDBOX_PATHS.agentRequests
        ? json({ error: { reason: 'sandbox.limit_reached', message: 'Too many waiting' } }, 429)
        : world.fetch(input, init)) as typeof globalThis.fetch
    await expect(
      connectToBusiness({ businessId: BUSINESS, label: 'x', store, fetch: refusing }),
    ).rejects.toThrow('Too many waiting')
  })

  it('names the console when the business ID is unknown', async () => {
    const store = memoryStore()
    const world = sandbox(store)
    await expect(
      connectToBusiness({ businessId: 'sandbox-nobody', label: 'x', store, fetch: world.fetch }),
    ).rejects.toThrow(/no sandbox business sandbox-nobody/)
    // An id of the right form that Avow holds no business under is named the same way.
    const stranger = sandboxBusinessId(privateKeyToAccount(generatePrivateKey()).address)
    await expect(
      connectToBusiness({ businessId: stranger, label: 'x', store, fetch: world.fetch }),
    ).rejects.toThrow(`no sandbox business ${stranger}`)
  })
})

describe('the link that stops new commitments', () => {
  it("opens the console on the agent's page, named by its key and nothing else", () => {
    const key = privateKeyToAccount(generatePrivateKey()).address
    expect(stopLink(key)).toBe(`https://testnet.avow.finance/#agent-${key.toLowerCase()}`)
    expect(stopLink(key, 'http://127.0.0.1:5174/console')).toBe(
      `http://127.0.0.1:5174/#agent-${key.toLowerCase()}`,
    )
  })
})

describe('the approval link', () => {
  it("opens the console on this agent's request, named by its key and nothing else", () => {
    const key = privateKeyToAccount(generatePrivateKey()).address
    expect(approvalLink(key)).toBe(`https://testnet.avow.finance/#approve-${key.toLowerCase()}`)
  })

  it('opens the console a service names instead, such as a local one, with the same request', () => {
    const key = privateKeyToAccount(generatePrivateKey()).address
    expect(approvalLink(key, 'http://127.0.0.1:5174')).toBe(
      `http://127.0.0.1:5174/#approve-${key.toLowerCase()}`,
    )
    // A trailing slash or a path is left out, so the link never doubles its slash.
    for (const url of ['http://127.0.0.1:5174/', 'http://127.0.0.1:5174/console']) {
      expect(approvalLink(key, url)).toBe(`http://127.0.0.1:5174/#approve-${key.toLowerCase()}`)
    }
  })

  it('opens a request on its signing page, named by its id and nothing else', () => {
    const id = 'ab'.repeat(16)
    expect(approvalRequestLink(id)).toBe(`https://testnet.avow.finance/#sign-${id}`)
    expect(() => approvalRequestLink('../agents')).toThrow(RangeError)
  })
})

describe('an agent that only sells', () => {
  const selling = {
    buyer: null,
    seller: {
      currency: 'USD' as const,
      limits: [
        {
          category: 'service' as const,
          item: 'Test H100 hour',
          minUnitPrice: dollars(2),
          maxUnitsPerOrder: 8,
          maxUnitsPerDay: 20,
        },
      ],
      maxOrderValue: dollars(100),
      maxOutstanding: dollars(200),
      maxDeliveryHorizon: 86_400n,
      minLateCancellationBps: 0,
      minNoShowBps: 0,
      maxFreeCancelWindow: 0n,
      buyers: [],
      excludedBuyers: [],
      excludedCountries: [],
      requiresBusinessCheck: false,
      negotiable: [],
      approvalRule: { kind: 'never' as const },
      expiry: 1_900_000_000n,
    },
    reasons: { buyer: null, seller: { terms: 'It sells test hours' } },
  }

  /** What the agent asks with, read off its first ask, before anyone approves it. */
  async function firstAsk(choices: object | null, businessId?: string) {
    const store = memoryStore()
    const at = sandbox(store, 99, 99, choices)
    const stop = new AbortController()
    await expect(
      connectToBusiness({
        store,
        fetch: at.fetch,
        label: 'Shop agent',
        sell: true,
        proposal: selling,
        ...(businessId ? { businessId } : {}),
        signal: stop.signal,
        onEvent: (e) => e.type === 'waiting' && stop.abort(new Error('Enough')),
      }),
    ).rejects.toThrow('Enough')
    const kept = JSON.parse((await store.read('request')) ?? '{}')
    const body = (businessId ? at.asks : at.openAsks)[0]?.body as Record<string, unknown>
    return { body, agentKey: privateKeyToAccount(kept.agentKey).address }
  }

  it.each([
    ['whoever approves', undefined],
    ['a named business', BUSINESS],
  ])(
    'asks %s to sell and buy nothing, with its signing key proving itself',
    async (_, businessId) => {
      const { body, agentKey } = await firstAsk({ budget: true, sellerOnly: true }, businessId)
      expect(body.proposal).toMatchObject({ buyer: null, seller: { currency: 'USD' } })
      const signingKey = body.signingKey as `0x${string}`
      const digest = setupSigningKeyDigest(
        { agentKey, signingKey },
        { chainId: deployment.chainId, verifyingContract: deployment.factory },
      )
      expect(isKeySignature(digest, body.signingKeyProof as `0x${string}`, signingKey)).toBe(true)
    },
  )

  it('sends no proof to a deployment that takes no such agent, which would refuse it', async () => {
    for (const choices of [null, { budget: true }, { budget: true, sellerOnly: false }]) {
      const { body } = await firstAsk(choices)
      expect(body).not.toHaveProperty('signingKeyProof')
      expect(body.proposal).toMatchObject({ buyer: null })
    }
  })
})
