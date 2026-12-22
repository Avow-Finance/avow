/** What names a request, which its answer carries back. */
export type RequestId = string | number

/** One message as the server reads it, or an `invalid` one, which is answered as an error. */
export type RpcMessage =
  | { kind: 'request'; id: RequestId; method: string; params: Record<string, unknown> }
  /** A message that asks for no answer, and gets none. */
  | { kind: 'notification' }
  | { kind: 'invalid'; id: RequestId | null }

/** The error for a line that isn't JSON, and for one that is and holds no message. */
export const PARSE_ERROR = { code: -32700, message: 'Parse error' } as const
export const INVALID_REQUEST = { code: -32600, message: 'Invalid Request' } as const

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Reads one parsed message, so a method is always a string and an id one an answer can carry. */
export function readMessage(value: unknown): RpcMessage {
  if (!isRecord(value)) return { kind: 'invalid', id: null }
  const id = typeof value.id === 'string' || typeof value.id === 'number' ? value.id : null
  if (typeof value.method !== 'string') return { kind: 'invalid', id }
  if (value.id === undefined) return { kind: 'notification' }
  if (id === null) return { kind: 'invalid', id }
  const params = isRecord(value.params) ? value.params : {}
  return { kind: 'request', id, method: value.method, params }
}
