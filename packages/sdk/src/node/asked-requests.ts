import { isApprovalRequestId } from '@avow-finance/spec'
import { inTurn, readJson, type SandboxStore, write } from '../sandbox/store.js'

/**
 * The approval requests this folder's MCP tools asked for, by id, newest last. A request is Avow's
 * to hold, so this keeps only ids, which grant nothing, and only so many, since `request_status`
 * reads each one it names from Avow before it says anything about it.
 */
export const ASKED_KEPT = 20

/** The ids kept, newest last. A file that doesn't read keeps none, so no tool stops on it. */
export async function askedRequests(store: SandboxStore): Promise<string[]> {
  try {
    const text = await store.read('asked-requests')
    if (text === null) return []
    const { ids } = readJson(text, 'asked-requests')
    return Array.isArray(ids)
      ? ids.filter((id): id is string => typeof id === 'string' && isApprovalRequestId(id))
      : []
  } catch {
    return []
  }
}

/**
 * Keeps a request's id, and answers whether the folder held it before, so a page opens only for a
 * request the call just made. `inTurn` holds changes in one line within this process only, so two
 * processes serving one folder at once can each write over the other and drop an id. The worst
 * that comes of it is a page opening once more for a request, or `request_status` with no id
 * not finding one it would have read, and no request or approval is touched.
 */
export function keepAsked(store: SandboxStore, id: string): Promise<boolean> {
  return inTurn(store, async () => {
    const kept = await askedRequests(store)
    if (kept.includes(id)) return false
    await write(store, 'asked-requests', { ids: [...kept, id].slice(-ASKED_KEPT) })
    return true
  })
}
