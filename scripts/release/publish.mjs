import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dependenciesAmong, installable, onNpm, publicPackages, tarballOf } from './packages.mjs'
import { unserved } from './served.mjs'

/**
 * Publishes each package npm doesn't have yet, in the order `publicPackages` gives, dependencies
 * first, so spec, terminal and verifier go out before the SDK and avow-sandbox goes out last. Before
 * each package it waits until npm serves every package it depends on for install, since a version
 * npm took can take minutes to install, and a package published before then installs with
 * ETARGET. A dependency npm still won't serve after the last try stops the run with nothing more
 * published, and a run again picks up where it stopped. npm signs each package with this
 * workflow's identity, which is what the provenance on the package page points to.
 */
export async function publishAll(packages, o) {
  const manifests = packages.map((p) => p.manifest)
  for (const { manifest } of packages) {
    const id = `${manifest.name}@${manifest.version}`
    const needs = dependenciesAmong(manifest, manifests)
    const missing = await unserved(needs, { served: o.ready, tries: o.tries, wait: o.wait })
    if (missing.length > 0) {
      const names = missing.map((m) => `${m.name}@${m.version}`).join(', ')
      throw new Error(`npm doesn't serve ${names} for install yet, so ${id} wasn't published`)
    }
    if (o.published(manifest)) {
      o.log(`${id} is already on npm`)
      continue
    }
    o.publish(manifest)
    o.log(`Published ${id}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = resolve(process.argv[2] ?? 'packed')
  await publishAll(publicPackages(), {
    published: onNpm,
    ready: installable,
    // Up to 20 minutes for each dependency, since npm took 11 to serve one package on 13 Dec.
    tries: 40,
    wait: 30_000,
    publish: (manifest) =>
      execFileSync('npm', ['publish', join(dir, tarballOf(manifest)), '--access', 'public'], {
        stdio: 'inherit',
      }),
    log: console.log,
  })
}
