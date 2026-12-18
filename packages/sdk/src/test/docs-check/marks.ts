import { type DocCommand, pageCommands } from './commands.js'
import { fillTemplate, type Resolve } from './facts.js'
import { isLiveStep, type LiveStep } from './live-facts.js'
import { type Block, type DocPage, GUIDES, type Mark, type Problem, shownText } from './pages.js'

/**
 * Holds each page to its own marks. Ordinary CI and the live tier run the same check with a
 * different reader of the holes: CI knows the constants and holds a figure from testnet to its
 * shape alone, and the live tier knows both.
 */

type Stated = Extract<Mark, { kind: 'says' | 'prints' }>

/** Why a block doesn't state what a mark says it does, or null when it does. */
function statedProblem(block: Block, mark: Stated, resolve: Resolve): string | null {
  const filled = fillTemplate(mark.template, resolve)
  if ('error' in filled) return `${filled.error}, in the mark "${mark.template}"`
  if (filled.pattern.test(shownText(block))) return null
  return filled.exact
    ? `The page has to say "${filled.said}" here, and doesn't`
    : `The page has to say "${filled.said}" here, with a figure in each hole, and doesn't`
}

/** A step a page marks a command to run as, with the command and where the mark is. */
export interface MarkedRun {
  step: LiveStep
  command: DocCommand
  mark: Mark
}

/** What a page says a step's command prints, with where the mark is. */
export interface MarkedOutput {
  step: LiveStep
  page: string
  line: number
  template: string
}

export interface MarksRead {
  problems: Problem[]
  runs: MarkedRun[]
  outputs: MarkedOutput[]
}

/**
 * Every mark on the pages held to its block, with the commands the live tier runs and what the
 * pages say they print.
 */
export function readMarks(pages: readonly DocPage[], resolve: Resolve): MarksRead {
  const problems: Problem[] = []
  const runs: MarkedRun[] = []
  const outputs: MarkedOutput[] = []
  for (const page of pages) {
    problems.push(...page.problems)
    const commands = pageCommands(page)
    const at = (line: number, problem: string) => problems.push({ page: page.path, line, problem })
    for (const block of page.blocks) {
      for (const mark of block.marks) {
        if (mark.kind === 'says' || mark.kind === 'prints') {
          const wrong = statedProblem(block, mark, resolve)
          if (wrong) at(mark.line, wrong)
        }
        if (mark.kind !== 'run' && mark.kind !== 'prints') continue
        if (!isLiveStep(mark.step)) {
          at(mark.line, `The live tier runs no step named ${mark.step}`)
          continue
        }
        if (mark.kind === 'prints') {
          const { step, line, template } = mark
          outputs.push({ step, page: page.path, line, template })
          continue
        }
        const inBlock = commands.filter((c) => c.block === block)
        const [command] = inBlock
        if (inBlock.length !== 1 || !command) {
          at(
            mark.line,
            `A run mark describes one command line, and its block has ${inBlock.length}`,
          )
          continue
        }
        runs.push({ step: mark.step, command, mark })
      }
    }
  }
  // What a step prints is read from a run of it, so some page has to mark the command.
  for (const output of outputs) {
    if (!runs.some((run) => run.step === output.step)) {
      problems.push({
        page: output.page,
        line: output.line,
        problem: `This says what ${output.step} prints, and no page marks a command to run as ${output.step}`,
      })
    }
  }
  return { problems, runs, outputs }
}

/** Words with every run of white space as one space, as a page's own text is compared. */
const flat = (text: string) => text.replace(/\s+/g, ' ')

/**
 * Every `prints` mark whose words its step's command didn't print, on any run of it. A step that
 * didn't run has its problem on the command's own line already, so nothing is said of it here.
 */
export function outputProblems(
  outputs: readonly MarkedOutput[],
  printed: ReadonlyMap<LiveStep, readonly string[]>,
  resolve: Resolve,
): Problem[] {
  const problems: Problem[] = []
  for (const output of outputs) {
    const ran = printed.get(output.step) ?? []
    const filled = fillTemplate(output.template, resolve)
    // A mark that doesn't read is said where the page's own marks are held.
    if (ran.length === 0 || 'error' in filled) continue
    if (!ran.some((text) => filled.pattern.test(flat(text)))) {
      problems.push({
        page: output.page,
        line: output.line,
        problem: `The page says ${output.step} prints "${filled.said}", and on testnet it didn't`,
      })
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
