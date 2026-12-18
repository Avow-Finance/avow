import { vi } from 'vitest'

/**
 * Makes every wait a script takes end at once, and answers with a way to move the clock on by
 * seconds each time the script reads it, so a test of a wait takes no time. `restore` puts the
 * timers and the clock back.
 */
export function quickWaits(o: { secondsEachRead?: number } = {}): { restore(): void } {
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((done: () => void) => {
    queueMicrotask(done)
    return 0
  }) as never)
  const real = Date.now()
  let reads = 0
  const clock = vi
    .spyOn(Date, 'now')
    .mockImplementation(() => real + reads++ * (o.secondsEachRead ?? 0) * 1000)
  return {
    restore() {
      timers.mockRestore()
      clock.mockRestore()
    },
  }
}

/**
 * Runs one guide's script as `node main.js <args>` would, with what it prints kept and its exit
 * code read back. Each script is a module that runs top to bottom, so it's loaded afresh each time,
 * against whatever stand-in for the SDK the test file mocked.
 */
export async function runScript(
  load: () => Promise<unknown>,
  args: readonly string[] = [],
): Promise<{ lines: string[]; exitCode: number; threw: string | null }> {
  vi.resetModules()
  const lines: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    lines.push(String(line))
  })
  // A script that stops early exits the process, which here ends the script and nothing else.
  class Exit extends Error {}
  const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    process.exitCode = code ?? 0
    throw new Exit()
  }) as never)
  const argv = process.argv
  process.argv = ['node', 'main.js', ...args]
  process.exitCode = undefined
  let threw: string | null = null
  try {
    await load()
  } catch (error) {
    if (!(error instanceof Exit)) threw = error instanceof Error ? error.message : String(error)
  } finally {
    process.argv = argv
    log.mockRestore()
    exit.mockRestore()
  }
  const exitCode = threw === null ? Number(process.exitCode ?? 0) : 1
  process.exitCode = undefined
  return { lines, exitCode, threw }
}
