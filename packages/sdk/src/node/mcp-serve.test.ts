import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { serve } from './mcp.js'
import { SANDBOX_DIR } from './platform.js'

describe('the MCP server over stdio', () => {
  it('answers every call in flight once its input closes, then exits, leaving .avow as it was', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-serve-'))
    const kept = join(dir, SANDBOX_DIR)
    mkdirSync(kept, { recursive: true })
    // Something the folder held before, which closing the server must leave alone.
    writeFileSync(join(kept, 'want.json'), '{"want":null}\n')
    const before = readdirSync(kept).map((f) => [f, readFileSync(join(kept, f), 'utf8')])

    const input = new PassThrough()
    const output = new PassThrough()
    const written: string[] = []
    output.on('data', (chunk: Buffer) =>
      written.push(...chunk.toString().split('\n').filter(Boolean)),
    )
    const exited = new Promise<number>((resolve) => {
      serve(dir, { input, output, exit: () => resolve(written.length) })
    })
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`)
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'setup_status', arguments: {} } })}\n`,
    )
    // The client goes away at once, with the tool call still in flight.
    input.end()

    const answersAtExit = await exited
    expect(answersAtExit).toBe(2)
    expect(written.map((line) => (JSON.parse(line) as { id: number }).id)).toEqual([1, 2])
    expect(readdirSync(kept).map((f) => [f, readFileSync(join(kept, f), 'utf8')])).toEqual(before)
  })
  it('answers a request it fails on with an error, so the client never waits on nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-serve-'))
    const input = new PassThrough()
    const output = new PassThrough()
    let written = ''
    output.on('data', (chunk: Buffer) => {
      written += chunk.toString()
    })
    const exited = new Promise<void>((resolve) => {
      serve(dir, { input, output, exit: resolve })
    })
    // A uri that no string can be made of, so reading the resource throws.
    const params = { uri: { toString: null, valueOf: null } }
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'resources/read', params })}\n`)
    input.end()
    await exited
    const answers = written.trimEnd().split('\n')
    expect(answers).toHaveLength(1)
    expect(JSON.parse(answers[0] ?? '')).toMatchObject({
      id: 7,
      error: { code: -32603, message: expect.stringContaining('resources/read') },
    })
  })
})
