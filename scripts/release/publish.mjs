import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import {
  dependenciesAmong,
  installable,
  onNpm,
  publicPackages,
  publishedAt,
  tarballOf,
} from './packages.mjs'
import { unserved } from './served.mjs'

/**
 * How long the registry's edges may keep serving a package's document from before a publish, the
 * document's max-age. The check for a dependency sees only the edge nearest this run, so
 * avow-sandbox goes out this long after its dependencies were seen, by when every edge serves
 * them.
 */
export const SETTLE = 300_000

/**
 * The packages that wait out `SETTLE` before they go out. avow-sandbox is the one `npx` resolves
 * afresh every time, from whichever edge is nearest the person, so it's the one whose dependencies
 * every edge has to serve. The others go out as soon as this run sees theirs install, which keeps
 * a release from waiting three times over.
 */
export const SETTLES = new Set(['avow-sandbox'])

/**
 * Publishes each package npm doesn't have yet, in the order `publicPackages` gives, dependencies
 * first, so spec, terminal and verifier go out before the SDK and avow-sandbox goes out last. Before
 * each package it waits until npm serves every package it depends on for install, since a version
 * npm holds can take minutes to install, and a package published before then installs with
 * ETARGET. A package `settles` names then waits `settle` more, counted from when this run saw a
 * dependency it published itself, or from when npm made visible one an earlier run published. A
 * dependency npm still won't serve after the last try stops the run with nothing more published,
 * and a run again picks up where it stopped. npm signs each package with this workflow's identity,
 * which is what the provenance on the package page points to.
 */
export async function publishAll(packages, o) {
  const manifests = packages.map((p) => p.manifest)
  // When each package this run published was first seen to install.
  const seen = new Map()
  const mine = new Set()
  for (const { manifest } of packages) {
    const id = `${manifest.name}@${manifest.version}`
    if (await o.published(manifest)) {
      o.log(`${id} is already on npm`)
      continue
    }
    const needs = dependenciesAmong(manifest, manifests)
    const ready = async (dep) => {
      const ok = await o.ready(dep)
      if (ok && !seen.has(dep.name)) seen.set(dep.name, o.now())
      return ok
    }
    const missing = await unserved(needs, { served: ready, tries: o.tries, wait: o.wait })
    if (missing.length > 0) {
      const names = missing.map((m) => `${m.name}@${m.version}`).join(', ')
      throw new Error(`npm doesn't serve ${names} for install yet, so ${id} wasn't published`)
    }
    if (o.settles(manifest)) {
      let settledAt = 0
      for (const dep of needs) {
        // A dependency an earlier run published settles from when npm made it visible, and from
        // now when npm doesn't say when that was.
        const from = mine.has(dep.name)
          ? seen.get(dep.name)
          : ((await o.publishedAt(dep)) ?? o.now())
        settledAt = Math.max(settledAt, from + o.settle)
      }
      const left = settledAt - o.now()
      if (left > 0) {
        o.log(`Waiting ${Math.ceil(left / 1000)}s for npm to serve ${id}'s dependencies everywhere`)
        await o.sleep(left)
      }
    }
    o.publish(manifest)
    mine.add(manifest.name)
    o.log(`Published ${id}`)
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = resolve(process.argv[2] ?? 'packed')
  await publishAll(publicPackages(), {
    published: onNpm,
    ready: installable,
    publishedAt,
    // Up to 20 minutes for each dependency, since npm needed 11 to serve one package on 13 Dec.
    tries: 40,
    wait: 30_000,
    settle: SETTLE,
    settles: (manifest) => SETTLES.has(manifest.name),
    now: Date.now,
    sleep,
    publish: (manifest) =>
      execFileSync('npm', ['publish', join(dir, tarballOf(manifest)), '--access', 'public'], {
        stdio: 'inherit',
      }),
    log: console.log,
  })
}
