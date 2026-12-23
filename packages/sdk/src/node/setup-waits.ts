import { AvowApiError } from '../http.js'
import {
  readSetupStanding,
  type SetupStanding,
  savedSetup,
  setupMoved,
} from '../sandbox/setup-request.js'
import { momentWords } from '../sandbox/time-words.js'
import { personOffset } from '../sandbox/want-setup.js'
import { fileStore } from './platform.js'

/** Asks once in place of trying again for a minute, as a call on its way to a booking does. */
const askingOnce =
  (send: typeof fetch): typeof fetch =>
  async (input, init) => {
    const unanswered = (why: string) =>
      new AvowApiError(why, { status: 0, reason: null, requestId: '0x', definite: false })
    const answer = await send(input, init).catch((error: unknown) => {
      throw unanswered(String(error))
    })
    if (answer.status >= 500) throw unanswered(`Avow answered ${answer.status}`)
    return answer
  }

/**
 * What waits for the person before anything else, or null when nothing does: a setup this agent
 * started that they can still approve, that Avow is carrying out, or that the business they already
 * have hasn't approved. When Avow can't be read, it says the folder's setup may still wait.
 It signs that one read with
 * the agent's key, and prints and sends no key.
 */
export async function setupWaits(
  state: string,
  o: { fetch?: typeof fetch } = {},
): Promise<string | null> {
  const store = fileStore(state)
  const saved = await savedSetup(store)
  if (!saved?.requestId) return null
  const once = askingOnce(o.fetch ?? fetch)
  let standing: SetupStanding | null
  try {
    standing = await readSetupStanding({ store, fetch: once })
  } catch {
    return `This agent started a setup that may still wait for your approval, and Avow couldn't be reached to check. Ask your agent, "What's my Avow status?"`
  }
  if (!standing) return null
  const { request, link, pairingCode } = standing
  if (setupMoved(request)) {
    return `This agent waits for the business you already have to approve it. Open ${link} and check it shows pairing code ${pairingCode}. The link grants nothing by itself.`
  }
  switch (request.status.state) {
    case 'waiting':
      return `A setup from this agent already waits for you. Open ${link} and check it shows pairing code ${pairingCode}. It ends at ${momentWords(request.expiresAt, await personOffset(store))}. The link grants nothing by itself.`
    case 'executing':
      return `You approved this agent's setup, and Avow is finishing it. Ask your agent, "What's my Avow status?"`
    case 'active':
      return `You approved this agent's setup. Ask your agent, "What's my Avow status?"`
    default:
      return null
  }
}
