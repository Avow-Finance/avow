import { fillTemplate, type Resolve } from './facts.js'
import { type Block, type DocPage, GUIDES, type Mark, type Problem, shownText } from './pages.js'

/** Holds each page to its own marks, with every figure read from the constant that holds it. */

/** Why a block doesn't state what a mark says it does, or null when it does. */
function statedProblem(
  block: Block,
  mark: Extract<Mark, { kind: 'says' }>,
  resolve: Resolve,
): string | null {
  const filled = fillTemplate(mark.template, resolve)
  if ('error' in filled) return `${filled.error}, in the mark "${mark.template}"`
  return filled.pattern.test(shownText(block))
    ? null
    : `The page has to say "${filled.said}" here, and doesn't`
}

/** What's wrong with the pages' marks: ones that don't read, and ones whose block says otherwise. */
export function markProblems(pages: readonly DocPage[], resolve: Resolve): Problem[] {
  const problems: Problem[] = []
  for (const page of pages) {
    problems.push(...page.problems)
    for (const block of page.blocks) {
      for (const mark of block.marks) {
        const wrong =
          mark.kind === 'says'
            ? statedProblem(block, mark, resolve)
            : mark.kind === 'given' &&
                !(block.kind === 'code' && /^(ts|typescript)$/.test(block.lang))
              ? 'A given mark puts a declaration before a block of TypeScript'
              : null
        if (wrong) problems.push({ page: page.path, line: mark.line, problem: wrong })
      }
    }
  }
  return problems
}

/** The guides that mark nothing, which nothing holds to the product yet beyond what every page gets. */
export const unmarkedGuides = (pages: readonly DocPage[]): string[] =>
  GUIDES.filter((guide) => {
    const page = pages.find((p) => p.path === guide)
    return !page?.blocks.some((b) => b.marks.some((m) => m.kind !== 'hypothetical'))
  })
