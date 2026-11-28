import { describe, expect, it } from 'vitest'
import type { CompatArgs } from './args.js'
import { commandDeps } from './command.js'

const KEY = 'sk-or-v1-made-for-this-test'

const args: CompatArgs = {
  models: ['a/b'],
  baseUrl: 'https://openrouter.ai/api/v1',
  keyEnv: 'OPENROUTER_API_KEY',
  out: 'compat-results',
  trials: 1,
}

describe('the command', () => {
  it('starts the MCP server with the allowed variables only, and never the key under any name', async () => {
    const started: { dir: string; env: Record<string, string> }[] = []
    const deps = commandDeps({
      args,
      apiKey: KEY,
      env: {
        OPENROUTER_API_KEY: KEY,
        // The same key under another name, as a shell that set it twice holds it.
        OPENAI_API_KEY: KEY,
        ANTHROPIC_API_KEY: 'sk-ant-another-secret',
        GITHUB_TOKEN: 'ghs_another-secret',
        PATH: '/bin',
        Path: '/windows/bin',
        HTTPS_PROXY: 'http://proxy:8080',
        https_proxy: 'http://proxy:8080',
        NODE_EXTRA_CA_CERTS: '/ca.crt',
        // An allowed name that carries the key anywhere in its value is left out too.
        HTTP_PROXY: `http://user:${KEY}@proxy:8080`,
      },
      out: '/tmp/unused',
      toolbox: async (dir, env) => {
        started.push({ dir, env })
        throw new Error('not started in this test')
      },
    })
    await expect(deps.open('/srv/business')).rejects.toThrow('not started in this test')
    expect(started).toEqual([
      {
        dir: '/srv/business',
        env: {
          PATH: '/bin',
          Path: '/windows/bin',
          HTTPS_PROXY: 'http://proxy:8080',
          https_proxy: 'http://proxy:8080',
          NODE_EXTRA_CA_CERTS: '/ca.crt',
        },
      },
    ])
    expect(JSON.stringify(started)).not.toContain(KEY)
  })
})
