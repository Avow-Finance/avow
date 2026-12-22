/** The most words a sentence said aloud holds, so an answer stays under 40. */
export const SPOKEN_MOST = 39

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length

/**
 * An answer short enough to say aloud. `leads` say the same thing from the fullest to the barest, and
 * the first that fits beside every one of `must` is said. Each of `extras` follows while it fits. What's
 * left out is only ever detail the rows carry, since `must` holds what would mislead unsaid.
 */
export function spoken(
  leads: readonly string[],
  must: readonly string[] = [],
  extras: readonly string[] = [],
): string {
  const fits = (parts: readonly string[]) => wordsIn(parts.join(' ')) <= SPOKEN_MOST
  const lead = leads.find((l) => fits([l, ...must])) ?? leads.at(-1) ?? ''
  let said = [lead, ...must]
  for (const extra of extras) if (fits([...said, extra])) said = [...said, extra]
  return said.join(' ')
}
