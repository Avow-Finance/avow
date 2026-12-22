import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js'

/** The built server, as a client such as Claude Desktop starts it. */
const SERVER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'dist', 'node', 'mcp.js')

/** Sends every request the server's process makes to `origin`, so none of them leaves this machine. */
const standInFor = (origin: string) =>
  `data:text/javascript,${encodeURIComponent(`
    const real = globalThis.fetch
    globalThis.fetch = async (input, init) => {
      const asked = new Request(input, init)
      const url = new URL(asked.url)
      const body = ['GET', 'HEAD'].includes(asked.method) ? undefined : await asked.arrayBuffer()
      return real(${JSON.stringify(origin)} + url.pathname + url.search, {
        method: asked.method, headers: asked.headers, body, signal: asked.signal,
      })
    }
  `)}`

/**
 * The real MCP server in a process of its own, over stdio to the official client, with a home
 * folder and an agent folder made for the run and `answer` standing in for everything it fetches.
 */
export async function stdioServer(answer: typeof fetch) {
  const http = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) headers.set(name, String(value))
    const told = await answer(`http://avow.test${req.url}`, {
      method: req.method ?? 'GET',
      headers,
      ...(chunks.length > 0 ? { body: new Uint8Array(Buffer.concat(chunks)) } : {}),
    }).catch(() => new Response(null, { status: 500 }))
    res.writeHead(told.status, { 'content-type': 'application/json' })
    res.end(await told.text())
  })
  await new Promise<void>((listening) => http.listen(0, '127.0.0.1', listening))
  const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`
  const home = mkdtempSync(join(tmpdir(), 'avow-stdio-home-'))
  const client = new Client({ name: 'avow-test', version: '0.0.0' })
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', standInFor(origin), SERVER, '--dir', join(home, 'agent')],
    cwd: home,
    env: { ...getDefaultEnvironment(), HOME: home, AVOW_NO_BROWSER: '1' },
    stderr: 'pipe',
  })
  let logged = ''
  transport.stderr?.on('data', (chunk: Buffer) => {
    logged += chunk.toString()
  })
  await client.connect(transport)
  return {
    /** One tool call, given up after `timeout`, so an answer that never comes fails the test. */
    call: (name: string, args: Record<string, unknown> = {}, timeout = 15_000) =>
      client.callTool({ name, arguments: args }, undefined, { timeout }),
    /** What the server wrote to standard error. */
    logged: () => logged,
    async close() {
      await client.close()
      http.closeAllConnections()
      await new Promise((closed) => http.close(closed))
    },
  }
}
