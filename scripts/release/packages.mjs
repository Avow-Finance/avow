import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const REPO = new URL('../../', import.meta.url).pathname

/**
 * The packages a release publishes, which are those not marked private, ordered so each comes
 * after the packages it depends on. npm then never sees a package before what it needs. `repo` is
 * the checkout to read, this one unless a workflow names another, such as a release's commit.
 */
export function publicPackages(repo = REPO) {
  const packages = join(repo, 'packages')
  const all = readdirSync(packages, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => {
      const dir = join(packages, e.name)
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      return { dir, manifest }
    })
    .filter((p) => !p.manifest.private)
  const names = new Set(all.map((p) => p.manifest.name))
  const ordered = []
  const placed = new Set()
  const place = (p, path = []) => {
    if (placed.has(p.manifest.name)) return
    if (path.includes(p.manifest.name)) throw new Error(`${p.manifest.name} depends on itself`)
    for (const dep of Object.keys(p.manifest.dependencies ?? {})) {
      if (!names.has(dep)) continue
      const needed = all.find((q) => q.manifest.name === dep)
      if (needed) place(needed, [...path, p.manifest.name])
    }
    placed.add(p.manifest.name)
    ordered.push(p)
  }
  for (const p of all) place(p)
  return ordered
}

/** The file `pnpm pack` writes for a package, such as avow-finance-sdk-0.1.0.tgz. */
export const tarballOf = (manifest) =>
  `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`

/** Whether npm serves this exact version of the package, as `npm view` reads it now. */
export function onNpm(manifest) {
  const id = `${manifest.name}@${manifest.version}`
  const seen = spawnSync('npm', ['view', id, 'version'], { encoding: 'utf8' })
  return seen.status === 0 && seen.stdout.trim() === manifest.version
}

/** How long one ask of the registry may take, so a connection that hangs can't hold a release. */
const ASK_TIMEOUT = 15_000

/** A package's document on the registry, the abbreviated one install reads or the full one. */
async function registryDocument(name, accept, { fetchImpl = fetch, timeout = ASK_TIMEOUT } = {}) {
  const url = `https://registry.npmjs.org/${name.replace('/', '%2f')}`
  try {
    const res = await fetchImpl(url, {
      headers: { accept },
      signal: AbortSignal.timeout(timeout),
    })
    return res.ok ? await res.json() : null
  } catch {
    return null
  }
}

/**
 * Whether `npm install` can resolve this exact version now. Install reads the registry's
 * abbreviated document for a package, which can lag the full one `npm view` reads, so a version
 * `onNpm` sees can still fail to install with ETARGET for a few minutes. On 18 Dec avow-sandbox
 * 0.16.11 went out a second after @avow-finance/sdk 0.16.11, and `npx avow-sandbox@latest` failed
 * until npm served the SDK for install. An ask that fails or hangs answers false, and the caller
 * asks again.
 */
export async function installable(manifest, o) {
  const doc = await registryDocument(manifest.name, 'application/vnd.npm.install-v1+json', o)
  return Object.hasOwn(doc?.versions ?? {}, manifest.version)
}

/**
 * When npm made this exact version visible, in milliseconds, as the full document's `time` says
 * it, or null when the registry doesn't say. A
 * release run again reads it to tell a dependency that has been out for a while from one an
 * earlier run published a minute ago.
 */
export async function publishedAt(manifest, o) {
  const doc = await registryDocument(manifest.name, 'application/json', o)
  const at = Date.parse(doc?.time?.[manifest.version] ?? '')
  return Number.isNaN(at) ? null : at
}

/** The packages among `packages` that `manifest` depends on, as their manifests. */
export function dependenciesAmong(manifest, packages) {
  const byName = new Map(packages.map((m) => [m.name, m]))
  return Object.keys(manifest.dependencies ?? {})
    .map((name) => byName.get(name))
    .filter((m) => m !== undefined)
}
