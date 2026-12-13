import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { unserved } from './served.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const WORKFLOWS = join(ROOT, '.github/workflows')
const read = (name) => readFileSync(join(WORKFLOWS, name), 'utf8')

/** The text of one job, from its key to the next job's key or the end of the file. */
function job(workflow, key) {
  const start = workflow.indexOf(`\n  ${key}:\n`)
  assert.notEqual(start, -1, `no job ${key}`)
  const rest = workflow.slice(start + 1)
  const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next + 1)
}

/** Lines that publish the docs site itself, as opposed to a preview of it. */
const livePublishes = (text) =>
  text
    .split('\n')
    .filter((line) => /fern-api@\S+ generate --docs/.test(line) && !/--preview/.test(line))

test('only the Docs workflow runs a Fern generate, and only its publish job puts the docs live', () => {
  for (const name of readdirSync(WORKFLOWS)) {
    const text = read(name)
    if (name === 'docs.yml') continue
    assert.doesNotMatch(text, /fern-api@\S+ generate/, name)
  }
  const docs = read('docs.yml')
  assert.equal(livePublishes(docs).length, 1)
  assert.equal(livePublishes(job(docs, 'publish')).length, 1)
  assert.equal(livePublishes(job(docs, 'preview')).length, 0)
})

test('a push to main publishes only a preview, and the live site moves for a release or by hand', () => {
  const docs = read('docs.yml')
  assert.match(
    job(docs, 'preview'),
    /\n {4}if: github\.event_name == 'push' && !inputs\.release_ref\n/,
  )
  assert.match(job(docs, 'preview'), /generate --docs --preview --id main\n/)
  assert.match(
    job(docs, 'publish'),
    /\n {4}if: inputs\.release_ref \|\| github\.event_name == 'workflow_dispatch'\n/,
  )
  assert.match(docs, /\n {2}workflow_call:\n {4}inputs:\n {6}release_ref:\n {8}description/)
  // Run by hand, it reads the latest release, and takes a docs fix only on top of it.
  const publish = job(docs, 'publish')
  assert.match(docs, /\n {2}workflow_dispatch:\n {4}inputs:\n {6}docs_fix:\n/)
  assert.match(publish, /gh release view --repo "\$GITHUB_REPOSITORY" --json tagName/)
  assert.match(publish, /echo "ref=\$\{DOCS_FIX:-\$tag\}"/)
  const fix = publish.slice(publish.indexOf('Check a docs fix changes only the docs'))
  assert.match(fix, /\n {8}if: inputs\.docs_fix\n/)
  assert.match(fix, /git merge-base --is-ancestor "refs\/tags\/\$TAG" HEAD/)
  assert.match(fix, /git diff --name-only "refs\/tags\/\$TAG" HEAD -- \. ':\(exclude\)fern'/)
  assert.ok(publish.indexOf('Check a docs fix') < publish.indexOf('served.mjs'))
})

test('the docs go live from the release commit, once npm serves its version', () => {
  const publish = job(read('docs.yml'), 'publish')
  const order = [
    'ref: ${{ steps.release.outputs.ref }}',
    'node tools/scripts/release/served.mjs release',
    'fern-api@5.190.0 check',
    'fern-api@5.190.0 generate --docs',
  ].map((step) => {
    const at = publish.indexOf(step)
    assert.notEqual(at, -1, step)
    return at
  })
  assert.deepEqual(
    order,
    [...order].sort((a, b) => a - b),
  )
  assert.equal(publish.match(/working-directory: release/g)?.length, 3)
})

test('the Release workflow publishes the docs after npm, from the commit it published', () => {
  const release = read('release.yml')
  const docs = job(release, 'docs')
  assert.match(docs, /\n {4}needs: publish\n/)
  assert.match(docs, /\n {4}uses: \.\/\.github\/workflows\/docs\.yml\n/)
  // A called workflow gets no secret unless the caller passes it, and the docs job needs
  // FERN_TOKEN, which it reaches empty without this.
  assert.match(docs, /\n {4}secrets: inherit\n/)
  assert.match(docs, /\n {6}release_ref: \$\{\{ github\.sha \}\}\n/)
  assert.match(
    job(release, 'desktop-extension'),
    /gh release create "\$version" --target "\$GITHUB_SHA"/,
  )
})

test('the docs take no secret but the Fern token, and pin every action', () => {
  const docs = read('docs.yml')
  assert.deepEqual([...new Set(docs.match(/secrets\.\w+/g))], ['secrets.FERN_TOKEN'])
  for (const uses of docs.matchAll(/uses: (\S+)/g)) assert.match(uses[1], /@[0-9a-f]{40}$/)
  assert.match(docs, /\npermissions:\n {2}contents: read\n/)
})

test('CI still checks the docs build on every pull request and push to main', () => {
  const docsBuild = job(read('ci.yml'), 'docs')
  assert.match(docsBuild, /\n {4}name: Docs build\n/)
  assert.match(docsBuild, /fern-api@5\.190\.0 check/)
})

test('the Fern version is the one fern.config.json pins, everywhere it runs', () => {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'fern/fern.config.json'), 'utf8'))
  for (const name of ['docs.yml', 'ci.yml']) {
    for (const used of read(name).matchAll(/fern-api@(\S+)/g)) assert.equal(used[1], version, name)
  }
})

const pkg = (name, version = '1.0.0') => ({ name, version })

test('the served check passes once npm serves every package', async () => {
  const a = pkg('a')
  const b = pkg('b')
  const asked = []
  const missing = await unserved([a, b], {
    served: (m) => {
      asked.push(m.name)
      return true
    },
    wait: 0,
  })
  assert.deepEqual(missing, [])
  assert.deepEqual(asked, ['a', 'b'])
})

test('the served check waits for npm, asking again only for what is missing', async () => {
  const a = pkg('a')
  const b = pkg('b')
  let calls = 0
  const asked = []
  const missing = await unserved([a, b], {
    served: (m) => {
      asked.push(m.name)
      calls++
      return m.name === 'a' || calls > 3
    },
    wait: 0,
  })
  assert.deepEqual(missing, [])
  assert.deepEqual(asked, ['a', 'b', 'b', 'b'])
})

test('the served check names what npm never served', async () => {
  const b = pkg('b', '0.16.4')
  let tries = 0
  const missing = await unserved([pkg('a'), b], {
    served: (m) => {
      if (m.name === 'b') tries++
      return m.name === 'a'
    },
    tries: 3,
    wait: 0,
  })
  assert.deepEqual(missing, [b])
  assert.equal(tries, 3)
})

test('the packages read from a named checkout are the ones this checkout publishes', async () => {
  const { publicPackages } = await import('./packages.mjs')
  const names = (list) => list.map((p) => p.manifest.name)
  assert.ok(publicPackages(ROOT).length > 0)
  assert.deepEqual(names(publicPackages(ROOT)), names(publicPackages()))
})
