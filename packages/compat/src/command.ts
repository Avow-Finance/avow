import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CompatArgs } from './args.js'
import { openAiCompatible } from './chat.js'
import type { ModelRunDeps } from './models.js'
import { resultsTable } from './report.js'
import { mcpToolbox, prepareWorld, serverEnv, systemPrompt, worldFolder } from './world.js'

/**
 * What the command runs each model with: a test business on Moderato, the MCP server started with
 * the environment `serverEnv` lets through, so the key never reaches it, and the endpoint the flags
 * name, which alone hears the key. `toolbox` starts the server, and a test hands in its own.
 */
export function commandDeps(o: {
  args: CompatArgs
  apiKey: string
  env: NodeJS.ProcessEnv
  out: string
  toolbox?: typeof mcpToolbox
}): ModelRunDeps {
  const start = o.toolbox ?? mcpToolbox
  const env = serverEnv(o.env, o.apiKey)
  return {
    trials: o.args.trials,
    folder: worldFolder,
    prepare: (dir) => prepareWorld(dir, () => {}),
    open: (dir) => start(dir, env),
    model: (id) => openAiCompatible({ baseUrl: o.args.baseUrl, apiKey: o.apiKey, model: id }),
    system: systemPrompt,
    save: (so) => {
      writeFileSync(join(o.out, 'results.json'), `${JSON.stringify(so, null, 2)}\n`)
      writeFileSync(join(o.out, 'results.md'), `${resultsTable(so)}\n`)
    },
    progress: (line) => console.log(line),
  }
}
