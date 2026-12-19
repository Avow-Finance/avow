import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { onNpm, publicPackages } from './packages.mjs'

/**
 * Asks npm for every public package at the version the checkout holds, again and again while some
 * aren't served yet, since npm can take a while to serve a version it just took. On 13 Dec it took
 * 11 minutes to serve one package of 0.16.6, so it asks for up to 20 minutes, inside the docs
 * publish job's 30. Returns the packages still missing after the last try, so an empty list means
 * npm serves them all. The release's publish step asks the same way, with `installable`, before it
 * publishes a package that depends on another.
 */
export async function unserved(packages, { served = onNpm, tries = 40, wait = 30_000 } = {}) {
  let missing = packages
  for (let attempt = 1; ; attempt++) {
    // `served` may answer at once or as a promise, as `installable` does.
    const seen = await Promise.all(missing.map((manifest) => served(manifest)))
    missing = missing.filter((_, i) => !seen[i])
    if (missing.length === 0 || attempt >= tries) return missing
    await sleep(wait)
  }
}

// Run before the docs are published, against the commit they're built from, so the docs site never
// describes a version a developer can't install.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const repo = resolve(process.argv[2] ?? '.')
  const packages = publicPackages(repo).map((p) => p.manifest)
  if (packages.length === 0) throw new Error(`${repo} holds no public package`)
  const missing = await unserved(packages)
  if (missing.length > 0) {
    for (const m of missing) console.error(`npm doesn't serve ${m.name}@${m.version}`)
    process.exit(1)
  }
  for (const m of packages) console.log(`npm serves ${m.name}@${m.version}`)
}
