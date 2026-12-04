#!/usr/bin/env node
import { order } from './buyer.js'
import { COMMANDS, type Command, HELP } from './commands.js'
import { publish, serve } from './seller.js'

/**
 * `avow-service-business <command>`, run in an agent's folder. Each command acts with that agent's
 * keys in `.avow` alone, and none approves anything.
 */

const log = (line: string) => console.log(line)

async function run(command: Command, rest: readonly string[], signal: AbortSignal) {
  if (command !== 'order' && rest.length > 0) throw new Error(`${command} takes nothing more.`)
  switch (command) {
    case 'publish':
      await publish(log)
      return true
    case 'serve':
      return serve(log, signal)
    case 'order': {
      const file = rest[0]
      if (!file || rest.length > 1) throw new Error('order takes the offer file, and nothing else.')
      return order(file, log, signal)
    }
  }
}

async function main(args: readonly string[]) {
  const [word, ...rest] = args
  if (word === undefined || word === 'help' || word === '--help') {
    console.log(HELP)
    return
  }
  if (!(COMMANDS as readonly string[]).includes(word)) {
    console.error(`There's no command ${word}.\n\n${HELP}`)
    process.exitCode = 1
    return
  }
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  if (!(await run(word as Command, rest, stop.signal))) process.exitCode = 1
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
