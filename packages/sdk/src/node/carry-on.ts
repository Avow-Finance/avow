import { buyWith } from './want-first.js'
/**
 * How an agent learns its person approved and carries on with its task. A status tool can wait for
 * the approval to land, so the model hears it the moment it does, and the answer that says the
 * agent is connected tells the model to go on with the job it was given, within the mandate. None
 * of this approves anything or widens a limit: it only reads what the person already signed.
 */

/**
 * The longest a status call waits, in seconds. It stays under the time MCP clients commonly give
 * one tool call, so the client never gives up on a wait the server would have answered.
 */
export const STATUS_WAIT_MAX = 50

/** The input `status` and `setup_status` take. */
export const WAIT_INPUT = {
  type: 'object',
  properties: {
    wait_seconds: {
      type: 'integer',
      minimum: 0,
      maximum: STATUS_WAIT_MAX,
      description: `A whole number of seconds from 0 to ${STATUS_WAIT_MAX} to wait, answering as soon as your person approves and this agent holds its authority, or the request ends. ${STATUS_WAIT_MAX} is the most one call waits, so call again while it still waits. Leave it out to answer at once.`,
    },
  },
  additionalProperties: false,
} as const

/** The milliseconds a status call waits, read from its arguments, or why it can't. */
export function readWait(args: Record<string, unknown>): number {
  const given = args.wait_seconds ?? undefined
  if (given === undefined) return 0
  // Some clients send a number as text, such as "50", which reads as the number it spells.
  const v = typeof given === 'string' && /^\s*\d+\s*$/.test(given) ? Number(given) : given
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > STATUS_WAIT_MAX) {
    throw new RangeError(
      `wait_seconds is a whole number of seconds, from 0 to ${STATUS_WAIT_MAX}. For a longer wait, call with ${STATUS_WAIT_MAX} and again while it still waits.`,
    )
  }
  return v * 1000
}

/**
 * Waits until `done` settles or `until`, a time in milliseconds since 1970, whichever comes first,
 * and leaves no timer behind. A status call fixes `until` when it starts, so the reads it makes
 * before and after waiting come out of the same budget and the whole call stays under a client's.
 */
export async function waitFor(done: Promise<unknown>, until: number): Promise<void> {
  const ms = until - Date.now()
  if (ms <= 0) return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    done.then(
      () => {},
      () => {},
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms)
    }),
  ])
  clearTimeout(timer)
}

/** What a waiting answer tells the model to do once it has sent the link. */
export const waitSentence = (tool: 'status' | 'setup_status', opened = false) =>
  `This server keeps waiting in the background. ${opened ? 'Now' : "Once you've sent the link"}, call ${tool} with wait_seconds ${STATUS_WAIT_MAX}, again while it still waits, and carry on with your task as soon as it says this agent is connected.`

/** What the first answer after the approval landed leads with, so the model says it first. */
export const APPROVED = 'Approved.'

/**
 * An answer led by `APPROVED` and a line telling the model to say it to its person first,
 * for the first answer after the approval landed.
 */
export const approvedFirst = <T extends { text: string }>(answer: T): T => ({
  ...answer,
  text: `${APPROVED} Tell your person "${APPROVED}" first, then carry on. ${answer.text}`,
})

/** What the model hears once the agent holds its authority, with where a purchase goes. */
export const carryOn = (demoGpu = false): string =>
  `Your person approved, so carry on with the task they gave you now, without waiting to be asked again, and only within the limits they signed, which authority reads. ${buyWith(demoGpu)} If they gave you no task beyond connecting, tell them you're connected and ask what they want done. A booking the mandate hands to your person waits for their approval. A booking outside the limits needs a change your person approves, so ask with request_change, and never work around a refusal.`

/** The same, for a folder whose mandate doesn't name Avow's demo GPU supplier. */
export const CARRY_ON = carryOn()
