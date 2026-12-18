import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fileStore, memoryStore } from '../../packages/sdk/dist/node.js'
import {
  BUYER_BUSINESS,
  BY_HAND,
  ON_BUYER,
  OWN_BUSINESS,
  SHARED_BUSINESS,
  useSharedBusiness,
} from './shared-business.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * The most businesses one run may register. The sandbox lets one client register 20 businesses a
 * day and pays it 20 payouts' worth of test dollars at its defaults, and a run from one machine
 * counts as one client, so this leaves room for the nightly run and two more started by hand.
 */
const MOST_PER_RUN = 6

/** A business's item as the sandbox keeps it, which only its shape matters to here. */
const ITEM = JSON.stringify({ account: '0x0000000000000000000000000000000000000001', key: {} })

test('does nothing when no run named a business, so the file registers its own', async () => {
  const store = memoryStore()
  assert.equal(await useSharedBusiness(store, {}), false)
  assert.equal(await store.read('business'), null)
})

test("puts the run's business in the file's store, and only that item", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'avow-live-shared-')), '.avow')
  await fileStore(dir).write('business', ITEM)
  await fileStore(dir).write('agent', '{"held":"by the run"}')
  const store = memoryStore()
  assert.equal(await useSharedBusiness(store, { [SHARED_BUSINESS]: dir }), true)
  assert.equal(await store.read('business'), ITEM)
  // Each file gets an agent key of its own, so the run's agent stays where it is.
  assert.equal(await store.read('agent'), null)
})

test("fails a file at once when the run's business couldn't be made, registering nothing", async () => {
  const store = memoryStore()
  await assert.rejects(useSharedBusiness(store, { [SHARED_BUSINESS]: '' }), /couldn't be made/)
  const empty = join(mkdtempSync(join(tmpdir(), 'avow-live-shared-')), '.avow')
  await assert.rejects(
    useSharedBusiness(store, { [SHARED_BUSINESS]: empty }),
    /No sandbox business/,
  )
  assert.equal(await store.read('business'), null)
})

test("every live file that sets a business up takes the run's, unless it says why not", () => {
  const files = execFileSync('git', ['ls-files', '--', '*.live.test.ts'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean)
  const setsUp = files.filter((file) =>
    /prepareSandboxBusiness\(|sandbox\.business\(/.test(readFileSync(join(ROOT, file), 'utf8')),
  )
  assert.ok(setsUp.length > 0)
  for (const file of setsUp) {
    // A file with a business of its own may take the run's for another party, and every other
    // file has to take it.
    if (file in OWN_BUSINESS || file in BY_HAND) continue
    assert.ok(/await useSharedBusiness\(/.test(readFileSync(join(ROOT, file), 'utf8')), file)
  }
  // A file run by hand skips itself whenever the runner names its shared business.
  for (const [file, why] of Object.entries(BY_HAND)) {
    assert.ok(setsUp.includes(file), `${file} sets no business up`)
    assert.ok(why.trim().length > 0, file)
    assert.ok(
      /process\.env\[SHARED_BUSINESS\] === undefined/.test(readFileSync(join(ROOT, file), 'utf8')),
      `${file} doesn't skip itself under the runner`,
    )
  }
  for (const [file, why] of Object.entries(OWN_BUSINESS)) {
    assert.ok(setsUp.includes(file), `${file} sets no business up`)
    assert.ok(why.trim().length > 0, file)
  }
  // A file on the run's buyer takes that business by name, and never the shared one.
  for (const [file, why] of Object.entries(ON_BUYER)) {
    assert.ok(setsUp.includes(file), `${file} sets no business up`)
    assert.ok(why.trim().length > 0, file)
    assert.ok(!(file in OWN_BUSINESS) && !(file in BY_HAND), `${file} is listed twice`)
    const taken = [
      ...readFileSync(join(ROOT, file), 'utf8').matchAll(/await useSharedBusiness\(([^)]*)\)/g),
    ]
    assert.ok(taken.length > 0, file)
    for (const [, args] of taken) assert.ok(/,\s*BUYER_BUSINESS$/.test(args.trim()), file)
  }
  // The run's two businesses, and one for each file that needs its own.
  assert.ok(2 + Object.keys(OWN_BUSINESS).length <= MOST_PER_RUN)
})

test("puts the run's buyer in a file's store when the file names it, and only then", async () => {
  const shared = join(mkdtempSync(join(tmpdir(), 'avow-live-shared-')), '.avow')
  const buyer = join(mkdtempSync(join(tmpdir(), 'avow-live-buyer-')), '.avow')
  const BOUGHT = JSON.stringify({ account: '0x0000000000000000000000000000000000000002', key: {} })
  await fileStore(shared).write('business', ITEM)
  await fileStore(buyer).write('business', BOUGHT)
  const env = { [SHARED_BUSINESS]: shared, [BUYER_BUSINESS]: buyer }
  const store = memoryStore()
  assert.equal(await useSharedBusiness(store, env, BUYER_BUSINESS), true)
  assert.equal(await store.read('business'), BOUGHT)
  assert.equal(await useSharedBusiness(store, env), true)
  assert.equal(await store.read('business'), ITEM)
  // A run that made the shared business and not the buyer fails the buyer's files alone.
  await assert.rejects(
    useSharedBusiness(
      memoryStore(),
      { [SHARED_BUSINESS]: shared, [BUYER_BUSINESS]: '' },
      BUYER_BUSINESS,
    ),
    /buyer.*couldn't be made/,
  )
  // Outside the runner a file registers its own.
  assert.equal(await useSharedBusiness(memoryStore(), {}, BUYER_BUSINESS), false)
})
