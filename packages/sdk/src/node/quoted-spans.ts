/**
 * Text with the spans between double quotes kept apart, since a name another party wrote reaches
 * an answer in double quotes and every string in JSON sits between them. A backslash inside one
 * escapes the next character, as JSON writes a quote inside a string.
 */
export function quotedSpans(text: string): { text: string; quoted: boolean }[] {
  const parts: { text: string; quoted: boolean }[] = []
  let start = 0
  let i = 0
  while (i < text.length) {
    if (text[i] !== '"') {
      i++
      continue
    }
    if (i > start) parts.push({ text: text.slice(start, i), quoted: false })
    let end = i + 1
    while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1
    end = Math.min(end + 1, text.length)
    parts.push({ text: text.slice(i, end), quoted: true })
    start = end
    i = end
  }
  if (start < text.length) parts.push({ text: text.slice(start), quoted: false })
  return parts
}
