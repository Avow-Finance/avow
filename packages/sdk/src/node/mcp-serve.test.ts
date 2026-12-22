import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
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

  it('exits only once a client that reads slowly has every answer whole', async () => {
    const input = new PassThrough()
    let taken = ''
    const output = new Writable({
      highWaterMark: 1,
      write(chunk: Buffer, _encoding, done) {
        setTimeout(() => {
          taken += chunk.toString()
          done()
        }, 30)
      },
    })
    const atExit = new Promise<string>((resolve) => {
      const dir = mkdtempSync(join(tmpdir(), 'avow-mcp-serve-'))
      serve(dir, { input, output, exit: () => resolve(taken) })
    })
    for (let id = 1; id <= 5; id += 1) {
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' })}\n`)
    }
    input.end()
    const answers = (await atExit).split('\n').filter(Boolean)
    expect(answers.map((line) => (JSON.parse(line) as { id: number }).id)).toEqual([1, 2, 3, 4, 5])
  })

  it('exits when the client closed the end it reads from', async () => {
    const input = new PassThrough()
    const output = new Writable({
      write(_chunk, _encoding, done) {
        done(new Error('EPIPE'))
      },
    })
    await new Promise<void>((exit) => {
      serve(mkdtempSync(join(tmpdir(), 'avow-mcp-serve-')), { input, output, exit })
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`)
      input.end()
    })
  })

  /** What the server writes back for `lines`, each a message parsed again, until it exits. */
  async function answersTo(...lines: unknown[]): Promise<unknown[]> {
    const input = new PassThrough()
    const output = new PassThrough()
    let written = ''
    output.on('data', (chunk: Buffer) => {
      written += chunk.toString()
    })
    const exited = new Promise<void>((resolve) => {
      serve(mkdtempSync(join(tmpdir(), 'avow-mcp-serve-')), { input, output, exit: resolve })
    })
    for (const line of lines) input.write(`${JSON.stringify(line)}\n`)
    input.end()
    await exited
    return written
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
  }
  /** A value no string can be made of. */
  const UNSAYABLE = { toString: null, valueOf: null }
  const ping = (id: unknown) => ({ jsonrpc: '2.0', id, method: 'ping' })
  const invalid = (id: unknown) => ({
    jsonrpc: '2.0',
    id,
    error: { code: -32600, message: 'Invalid Request' },
  })

  it('answers a request it fails on with an error, so the client never waits on nothing', async () => {
    const params = { uri: UNSAYABLE }
    expect(
      await answersTo({ jsonrpc: '2.0', id: 7, method: 'resources/read', params }),
    ).toMatchObject([
      { id: 7, error: { code: -32603, message: expect.stringContaining('resources/read') } },
    ])
  })

  it('answers a message that is no request with an error, a method no string can be made of among them', async () => {
    expect(await answersTo({ jsonrpc: '2.0', id: 7, method: UNSAYABLE })).toEqual([invalid(7)])
    for (const message of [null, 5, 'ping', {}, ping(null), ping(UNSAYABLE)]) {
      expect(await answersTo(message)).toEqual([invalid(null)])
    }
  })

  it('answers a batch as one array with an answer for each request, and a batch of notifications with nothing', async () => {
    const notice = { jsonrpc: '2.0', method: 'notifications/initialized' }
    const [answers, ...more] = await answersTo([ping(1), notice, null, ping('two')])
    expect(more).toEqual([])
    expect(answers).toHaveLength(3)
    expect(answers).toEqual(
      expect.arrayContaining([
        { jsonrpc: '2.0', id: 1, result: {} },
        invalid(null),
        { jsonrpc: '2.0', id: 'two', result: {} },
      ]),
    )
    expect(await answersTo([notice])).toEqual([])
    expect(await answersTo(notice)).toEqual([])
    expect(await answersTo([])).toEqual([invalid(null)])
  })
})
