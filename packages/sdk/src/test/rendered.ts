import { Marked } from 'marked'

/**
 * What a chat that renders Markdown makes of an answer: each tag it draws but a paragraph and a line
 * break, each address it links, and how many double quotes a person sees.
 */
export function rendered(text: string): { tags: string[]; links: string[]; quotes: number } {
  const html = new Marked({ gfm: true }).parse(text, { async: false })
  const tags = [...html.matchAll(/<([a-z][a-z\d]*)([^>]*)>/gi)].filter(
    (t) => t[1] !== 'p' && t[1] !== 'br',
  )
  return {
    tags: tags.map((t) => t[1] as string),
    links: tags.flatMap((t) => /href="([^"]*)"/.exec(t[2] as string)?.[1] ?? []),
    quotes:
      html.replace(/<[^>]*>/g, '').match(/"|&quot;|&#34;|&#x22;|&ldquo;|&rdquo;/g)?.length ?? 0,
  }
}
