import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dependenciesAmong, installable, publicPackages, publishedAt } from './packages.mjs'
import { publishAll, SETTLE, SETTLES } from './publish.mjs'

const pkg = (name, deps = []) => ({
  manifest: {
    name,
    version: '1.0.0',
    dependencies: Object.fromEntries(deps.map((d) => [d, '1.0.0'])),
  },
})

const RELEASE = [
  pkg('@avow-finance/spec'),
  pkg('@avow-finance/terminal'),
  pkg('@avow-finance/verifier', ['@avow-finance/spec']),
  pkg('@avow-finance/sdk', [
    '@avow-finance/spec',
    '@avow-finance/terminal',
    '@avow-finance/verifier',
    'zod',
  ]),
  pkg('avow-sandbox', ['@avow-finance/sdk']),
]

const START = 1_000_000_000

/**
 * A registry that serves each package for install only after `lag` asks since it was published,
 * with a clock only `sleep` moves, so a test reads when each package went out.
 */
function registry(lag) {
  const events = []
  const asks = new Map()
  const published = new Map()
  let now = START
  return {
    events,
    published,
    at: (name) => published.get(name) - START,
    advance: (ms) => {
      now += ms
    },
    o: {
      tries: 10,
      wait: 0,
      settle: SETTLE,
      settles: (m) => SETTLES.has(m.name),
      log: () => {},
      now: () => now,
      sleep: async (ms) => {
        events.push(`wait ${ms}`)
        now += ms
      },
      published: (m) => published.has(m.name),
      publishedAt: async (m) => published.get(m.name) ?? null,
      publish: (m) => {
        events.push(`publish ${m.name}`)
        published.set(m.name, now)
        asks.set(m.name, 0)
      },
      ready: async (m) => {
        if (!published.has(m.name)) return false
        const n = (asks.get(m.name) ?? 0) + 1
        asks.set(m.name, n)
        const ok = n > lag
        if (ok) events.push(`ready ${m.name}`)
        return ok
      },
    },
  }
}

test('the release orders dependencies first and avow-sandbox last', () => {
  const names = publicPackages().map((p) => p.manifest.name)
  assert.equal(names.at(-1), 'avow-sandbox')
  const manifests = publicPackages().map((p) => p.manifest)
  for (const [i, m] of manifests.entries()) {
    for (const dep of dependenciesAmong(m, manifests)) {
      assert.ok(names.indexOf(dep.name) < i, `${dep.name} comes before ${m.name}`)
    }
  }
})

test('publishes each package only once npm serves what it depends on for install', async () => {
  const { events, o } = registry(2)
  await publishAll(RELEASE, o)
  const published = events.filter((e) => e.startsWith('publish ')).map((e) => e.slice(8))
  assert.deepEqual(
    published,
    RELEASE.map((p) => p.manifest.name),
  )
  const manifests = RELEASE.map((p) => p.manifest)
  for (const { manifest } of RELEASE) {
    const at = events.indexOf(`publish ${manifest.name}`)
    for (const dep of dependenciesAmong(manifest, manifests)) {
      const ready = events.indexOf(`ready ${dep.name}`)
      assert.ok(ready !== -1 && ready < at, `${dep.name} installs before ${manifest.name} goes out`)
    }
  }
  // avow-sandbox goes out last, once the SDK installs and every edge has had time to serve it.
  assert.deepEqual(events.slice(-3), [
    'ready @avow-finance/sdk',
    `wait ${SETTLE}`,
    'publish avow-sandbox',
  ])
})

test('only avow-sandbox waits out the settle, after the SDK this run published was seen', async () => {
  const r = registry(0)
  await publishAll(RELEASE, r.o)
  // Every other package goes out as soon as its dependencies install.
  for (const p of RELEASE.slice(0, 4)) assert.equal(r.at(p.manifest.name), 0, p.manifest.name)
  // avow-sandbox waits the document's max-age once, so every edge serves the SDK by then.
  assert.equal(r.at('avow-sandbox'), SETTLE)
  assert.deepEqual(
    r.events.filter((e) => e.startsWith('wait ')),
    [`wait ${SETTLE}`],
  )
  assert.equal(SETTLE, 300_000)
  assert.deepEqual([...SETTLES], ['avow-sandbox'])
})

test('a run again settles from when npm made a dependency visible, and from now when npm does not say', async () => {
  const sdk = '@avow-finance/sdk'
  const before = (name, ago) => {
    const r = registry(0)
    for (const p of RELEASE.slice(0, 4)) r.published.set(p.manifest.name, START - 3_600_000)
    r.published.set(name, START - ago)
    return r
  }
  // The SDK has been out for an hour, so avow-sandbox goes out at once.
  const old = before(sdk, 3_600_000)
  await publishAll(RELEASE, old.o)
  assert.deepEqual(old.events, [`ready ${sdk}`, 'publish avow-sandbox'])
  // An earlier run published the SDK a minute ago, so avow-sandbox waits out the other four.
  const fresh = before(sdk, 60_000)
  await publishAll(RELEASE, fresh.o)
  assert.deepEqual(fresh.events, [
    `ready ${sdk}`,
    `wait ${SETTLE - 60_000}`,
    'publish avow-sandbox',
  ])
  // npm doesn't say when it made the SDK visible, so the whole settle is waited.
  const unknown = before(sdk, 3_600_000)
  unknown.o.publishedAt = async () => null
  await publishAll(RELEASE, unknown.o)
  assert.deepEqual(unknown.events, [`ready ${sdk}`, `wait ${SETTLE}`, 'publish avow-sandbox'])
})

test('stops before a package whose dependency npm never serves, and a run again finishes', async () => {
  const stuck = registry(Number.POSITIVE_INFINITY)
  await assert.rejects(
    publishAll(RELEASE, stuck.o),
    /npm doesn't serve @avow-finance\/spec@1\.0\.0 for install yet, so @avow-finance\/verifier@1\.0\.0 wasn't published/,
  )
  assert.deepEqual(stuck.events, ['publish @avow-finance/spec', 'publish @avow-finance/terminal'])
  // npm catches up, and the next run publishes only what's left.
  stuck.o.ready = async () => true
  await publishAll(RELEASE, stuck.o)
  assert.deepEqual(
    stuck.events.slice(2).filter((e) => e.startsWith('publish ')),
    ['publish @avow-finance/verifier', 'publish @avow-finance/sdk', 'publish avow-sandbox'],
  )
})

test('reads install readiness from the abbreviated document npm install reads', async () => {
  const seen = []
  const answer =
    (body, ok = true) =>
    async (url, init) => {
      seen.push([url, init.headers.accept, init.signal instanceof AbortSignal])
      return { ok, json: async () => body }
    }
  const m = { name: '@avow-finance/sdk', version: '0.16.11' }
  const ask = (fetchImpl) => installable(m, { fetchImpl })
  assert.equal(await ask(answer({ versions: { '0.16.11': {} } })), true)
  assert.equal(await ask(answer({ versions: { '0.16.10': {} } })), false)
  assert.equal(await ask(answer({}, false)), false)
  assert.equal(
    await ask(async () => {
      throw new Error('offline')
    }),
    false,
  )
  // Every ask carries a signal that ends it, so a connection that hangs can't hold the release.
  assert.deepEqual(seen[0], [
    'https://registry.npmjs.org/@avow-finance%2fsdk',
    'application/vnd.npm.install-v1+json',
    true,
  ])
})

test('an ask of the registry that hangs ends at its timeout and reads as not served', async () => {
  const hangs = (_url, init) =>
    new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    })
  const m = { name: 'avow-sandbox', version: '0.16.11' }
  const started = Date.now()
  // A timeout's own timer doesn't keep Node running, as a real connection would, so this does.
  const running = setInterval(() => {}, 1_000)
  assert.equal(await installable(m, { fetchImpl: hangs, timeout: 20 }), false)
  assert.equal(await publishedAt(m, { fetchImpl: hangs, timeout: 20 }), null)
  clearInterval(running)
  assert.ok(Date.now() - started < 5_000)
})

test('reads when npm made a version visible from the full document', async () => {
  const seen = []
  const fetchImpl = async (url, init) => {
    seen.push([url, init.headers.accept])
    return { ok: true, json: async () => ({ time: { '0.16.11': '2026-12-18T12:57:40.000Z' } }) }
  }
  const at = await publishedAt({ name: '@avow-finance/sdk', version: '0.16.11' }, { fetchImpl })
  assert.equal(at, Date.parse('2026-12-18T12:57:40.000Z'))
  assert.deepEqual(seen, [['https://registry.npmjs.org/@avow-finance%2fsdk', 'application/json']])
  assert.equal(
    await publishedAt({ name: '@avow-finance/sdk', version: '0.16.12' }, { fetchImpl }),
    null,
  )
})
