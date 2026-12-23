/**
 * The tools for workers the agent starts. `delegate` hands a worker a narrower slice of the
 * agent's own authority, `slices` lists them with what each holds, and `end_slice` ends one for
 * good. None widens a limit: a slice only divides what the agent holds, and the administrator
 * changes or revokes any of them from the console.
 */
export const SLICE_TOOLS = ['delegate', 'slices', 'end_slice'] as const
export type SliceTool = (typeof SLICE_TOOLS)[number]

/** What every answer about a slice says about who holds a worker to it. */
export const HELD_BY =
  "A slice's limits are held by the SDK and Avow only, while the lock and the keychain hold your agent and every worker together to the mandate your person signed."

const dollarsField = (what: string) => ({
  type: 'number',
  exclusiveMinimum: 0,
  description: `${what}, in dollars. Left out, it's your own.`,
})

export const SLICE_TOOL_DEFS = [
  {
    name: 'delegate',
    title: 'Hand a worker a slice of your authority',
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    description: `Makes a key for a worker you start, keeps it in a folder of its own under this agent's on this machine, and hands it a slice of your own authority, signed with your key and taken by Avow. A slice can only be narrower than what you hold: each limit you leave out is your own, and one wider than yours is refused with nothing signed. The worker runs on this machine with sandboxWorkerOnThisMachine and the id this gives, and this server signs and funds its bookings with your key, only inside its slice, while it runs. A worker on another machine needs a mandate of its own from your person. ${HELD_BY}`,
    inputSchema: {
      type: 'object',
      properties: {
        label: {
          type: 'string',
          maxLength: 60,
          description: 'What the worker does, for you and your person',
        },
        perCommitment: dollarsField('The most one commitment may reserve'),
        atOnce: dollarsField('The most the worker may hold at once'),
        suppliers: {
          type: 'array',
          items: { type: 'string' },
          description:
            'The suppliers the worker may commit to, from your own. Left out, all of yours.',
        },
        days: {
          type: 'number',
          exclusiveMinimum: 0,
          description: 'How many days the slice lasts, never past your mandate',
        },
        inPeriod: dollarsField(
          'The most the worker may commit in any window of periodDays, counting each price',
        ),
        periodDays: {
          type: 'integer',
          exclusiveMinimum: 0,
          description:
            "The window inPeriod counts over, in whole days, never shorter than your own. Left out, it's your own, or 30 days when you have none.",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: 'slices',
    title: "List your workers' slices",
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    description: `Lists every worker you handed a slice, with its id, its limits and what it holds as Avow counts it. Avow counts a reserve as open until its approval lapsed unfunded or the lock shows it released, so what it shows can run high. ${HELD_BY}`,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'end_slice',
    title: "End a worker's slice",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    description:
      "Ends a worker's key, its slice and every slice it handed out below it, for good, signed with your key. Commitments it already made keep their terms. A worker that needs authority again starts over with a new key through delegate.",
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The worker id, from delegate or slices' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
] as const
