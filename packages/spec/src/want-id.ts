/** Whether text is a want's id, 16 bytes in lower-case hex. */
export const isWantId = (text: string): boolean => /^[0-9a-f]{32}$/.test(text)
