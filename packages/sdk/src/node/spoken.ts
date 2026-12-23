/** The most words a sentence said aloud holds, so an answer stays under 40. */
export const SPOKEN_MOST = 39

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length

/**
 * An answer short enough to say aloud. `leads` say the same thing from the fullest to the barest, and
 * the first that fits beside every one of `must` is said. One of `must` given as a list is the same thing
 * said from the fullest to the barest too, and the first that leaves room for the barest lead stands.
 * Each of `extras` follows while it fits. What's left out is only ever detail the rows carry, since
 * `must` holds what would mislead unsaid.
 */
export function spoken(
  leads: readonly string[],
  musts: readonly (string | readonly string[])[] = [],
  extras: readonly string[] = [],
): string {
  const fits = (parts: readonly string[]) => wordsIn(parts.join(' ')) <= SPOKEN_MOST
  const barest = (m: string | readonly string[]) => (typeof m === 'string' ? m : (m.at(-1) ?? ''))
  const must = musts.map(barest)
  musts.forEach((m, i) => {
    if (typeof m === 'string') return
    const beside = [leads.at(-1) ?? '', ...must.filter((_, j) => j !== i)]
    must[i] = m.find((words) => fits([...beside, words])) ?? barest(m)
  })
  const lead = leads.find((l) => fits([l, ...must])) ?? leads.at(-1) ?? ''
  let said = [lead, ...must]
  for (const extra of extras) if (fits([...said, extra])) said = [...said, extra]
  return said.join(' ')
}
