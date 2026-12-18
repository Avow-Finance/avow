import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dependenciesAmong, installable, publicPackages } from './packages.mjs'
import { publishAll } from './publish.mjs'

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

/** A registry that serves each package for install only after `lag` asks since it was published. */
function registry(lag) {
  const events = []
  const asks = new Map()
  const published = new Set()
  return {
    events,
    o: {
      tries: 10,
      wait: 0,
      log: () => {},
      published: (m) => published.has(m.name),
      publish: (m) => {
        events.push(`publish ${m.name}`)
        published.add(m.name)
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
  // avow-sandbox goes out last, once the SDK installs.
  assert.deepEqual(events.slice(-2), ['ready @avow-finance/sdk', 'publish avow-sandbox'])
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
  assert.deepEqual(stuck.events.slice(2), [
    'publish @avow-finance/verifier',
    'publish @avow-finance/sdk',
    'publish avow-sandbox',
  ])
})

test('reads install readiness from the abbreviated document npm install reads', async () => {
  const seen = []
  const answer =
    (body, ok = true) =>
    async (url, init) => {
      seen.push([url, init.headers.accept])
      return { ok, json: async () => body }
    }
  const m = { name: '@avow-finance/sdk', version: '0.16.11' }
  assert.equal(await installable(m, answer({ versions: { '0.16.11': {} } })), true)
  assert.equal(await installable(m, answer({ versions: { '0.16.10': {} } })), false)
  assert.equal(await installable(m, answer({}, false)), false)
  assert.equal(
    await installable(m, async () => {
      throw new Error('offline')
    }),
    false,
  )
  assert.deepEqual(seen[0], [
    'https://registry.npmjs.org/@avow-finance%2fsdk',
    'application/vnd.npm.install-v1+json',
  ])
})
