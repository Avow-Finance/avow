/** A request id: 16 random bytes as 32 lower-case hex characters. */
export const APPROVAL_REQUEST_ID = /^[0-9a-f]{32}$/

/** Whether text is a request id, as `APPROVAL_REQUEST_ID` reads one. */
export const isApprovalRequestId = (text: string): boolean => APPROVAL_REQUEST_ID.test(text)
