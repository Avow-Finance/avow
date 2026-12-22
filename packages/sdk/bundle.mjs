// Writes the MCP server as one file, dist/server/mcp.js, with everything it imports inside it, once
// tsc has built the SDK. `avow-sandbox init` keeps a copy of it in the home folder, and the Claude
// Desktop extension carries it, so both run the same bytes and neither needs node_modules. It holds
// exactly what the server loads, and the SDK's graph test pins that none of it holds the business's
// key. The packages inside come from the lockfile, and their licences go beside the file.

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { serverHeader } from './dist/node/server-header.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const out = join(here, 'dist', 'server')
const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'))

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const { outputFiles, metafile } = await build({
  entryPoints: ['dist/node/mcp.js'],
  // The paths esbuild writes in comments start here, so every checkout builds the same bytes.
  absWorkingDir: here,
  outfile: 'dist/server/mcp.js',
  write: false,
  metafile: true,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  logLevel: 'warning',
  // A dependency that still uses require finds it in an ES module bundle through this.
  banner: {
    js: "import { createRequire as avowCreateRequire } from 'node:module'; const require = avowCreateRequire(import.meta.url);",
  },
})

// Node is always named to run it, so the shebang goes and the first line says what the file is.
const body = outputFiles[0].text.replace(/^#!.*\n/, '')
const sha256 = createHash('sha256').update(body).digest('hex')
writeFileSync(join(out, 'mcp.js'), `${serverHeader({ version, sha256 })}\n${body}`)

/** The folder of the package from npm that a bundled file belongs to, or null for Avow's own. */
const packageDir = (input) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1] ?? null

const packages = [...new Set(Object.keys(metafile.inputs).map(packageDir))]
  .filter((dir) => dir !== null)
  .map((dir) => {
    const at = join(here, dir)
    const { name, version, license } = JSON.parse(readFileSync(join(at, 'package.json'), 'utf8'))
    const file = readdirSync(at).find((f) => /^licen[cs]e/i.test(f))
    if (file === undefined) {
      throw new Error(`${name}@${version} carries no licence file, so the server can't carry it`)
    }
    return {
      id: `${name}@${version}`,
      text: `${name}@${version} (${license})\n\n${readFileSync(join(at, file), 'utf8').trim()}\n`,
    }
  })
const byId = new Map(packages.map((p) => [p.id, p.text]))
writeFileSync(
  join(out, 'THIRD-PARTY-LICENSES.txt'),
  `mcp.js beside this file holds code from these packages.\n\n${[...byId.keys()]
    .sort()
    .map((id) => byId.get(id))
    .join(`\n${'-'.repeat(80)}\n\n`)}`,
)
console.log(`Wrote the MCP server ${version} as one file, with ${byId.size} packages inside`)
