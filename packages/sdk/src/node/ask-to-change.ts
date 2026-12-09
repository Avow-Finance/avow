import { readFileSync } from 'node:fs'
import { sandboxAgent } from '../sandbox/agent.js'
import { changeWords, type MandateChangeInput } from '../sandbox/requests.js'
import { readChangeInput } from './change-input.js'
import { fileStore } from './platform.js'

/** What `avow-sandbox ask-to-change` asks for, read from its arguments, or why it can't. */
export function readAskToChangeArgs(
  args: readonly string[],
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): { change: MandateChangeInput } | { error: string } {
  if (args[0] !== '--change' || args.length !== 2 || !args[1]) {
    return { error: 'ask-to-change takes --change <file>' }
  }
  let json: unknown
  try {
    json = JSON.parse(readFile(args[1]))
  } catch {
    return { error: `${args[1]} isn't a JSON file ask-to-change can read` }
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { error: `${args[1]} has to hold one JSON object` }
  }
  try {
    return { change: readChangeInput(json as Record<string, unknown>) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * `avow-sandbox ask-to-change --change <file>`. Asks the business's administrator, in one request,
 * for every change the file holds, in the shape the MCP server's `request_change` takes with kind
 * `change`, and prints the link to decide it. It only asks: nothing changes until the
 * administrator approves with their passkey.
 */
export async function askToChangeCommand(args: readonly string[]): Promise<void> {
  const read = readAskToChangeArgs(args)
  if ('error' in read) {
    console.error(read.error)
    process.exit(1)
  }
  const agent = await sandboxAgent({ store: fileStore(), session: null })
  const asked = await agent.askToChange(read.change).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
  const words = changeWords(asked.request)
  console.log(
    [
      `Asked your business to change this agent's mandate, request ${asked.request.id}.`,
      ...words.rows.map((r) =>
        'value' in r ? `  ${r.label}  ${r.value}` : `  ${r.label}  ${r.before} to ${r.after}`,
      ),
      '',
      'Send your person this link to decide it with their passkey. Nothing changes until they approve.',
      `  ${asked.link}`,
    ].join('\n'),
  )
}
