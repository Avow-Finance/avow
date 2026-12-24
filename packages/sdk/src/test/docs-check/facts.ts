import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as spec from '@avow-finance/spec'
import { formatUsd } from '@avow-finance/spec'
import { STATUS_WAIT_MAX } from '../../node/carry-on.js'
import { MCP_TOOLS } from '../../node/mcp.js'
import { OPENING_BPS as SELL_LOOP_OPENING_BPS } from '../../node/sell-loop.js'
import { TEST_BUYER_KEPT_FOR } from '../../node/sell-loop-buyer.js'
import { toolsIn } from '../../node/tool-sets.js'
import { LOOP_RESERVE } from '../../sandbox/loop.js'
import { MAILBOX_ORDER_SECONDS } from '../../sandbox/mailbox.js'
import { PURCHASE_WINDOW } from '../../sandbox/purchases.js'
import { SERVICE_ORDER_SECONDS } from '../../sandbox/services.js'
import { WANT_CHANGE_STEPS, WANT_CHECKS_MAX } from '../../sandbox/want.js'
import { OPENING_BPS as WANT_OPENING_BPS } from '../../sandbox/want-opening.js'

/**
 * What a `says` mark holds a page to. A mark's text is the page's own words with each figure
 * replaced by a hole, `<<name as format>>`, so the figure comes from where the product keeps it
 * and never from the page or the mark.
 *
 *   <<spec.THREAD_SECONDS as minutes>>       a constant `@avow-finance/spec` exports
 *   <<sdk.WANT_CHECKS_MAX as word>>          a constant of the SDK, from the list below
 *
 * A figure only testnet holds, such as a test seller's price, has no name here, so no mark holds a
 * page to one.
 */

/** A fact's value: a count, seconds, basis points or micros, as the constant holds it. */
export type FactValue = number | bigint

/** The SDK's own constants a page may state, by the name a mark gives them. */
const SDK_FACTS: Record<string, FactValue> = {
  WANT_CHECKS_MAX,
  WANT_CHANGE_STEPS,
  WANT_OPENING_BPS,
  SELL_LOOP_OPENING_BPS,
  TEST_BUYER_KEPT_FOR,
  LOOP_RESERVE,
  MAILBOX_ORDER_SECONDS,
  SERVICE_ORDER_SECONDS,
  PURCHASE_WINDOW,
  STATUS_WAIT_MAX,
  /** The tools a new folder's server lists. */
  BUYING_TOOLS: toolsIn(['buying']).length,
  MCP_TOOLS: MCP_TOOLS.length,
}

/** The oldest Node the command line runs on, as the SDK's own package names it. */
const nodeEngine = (): string => {
  const json = JSON.parse(
    readFileSync(join(import.meta.dirname, '../../../package.json'), 'utf8'),
  ) as { engines: { node: string } }
  const version = /^>=(\d+\.\d+)$/.exec(json.engines.node)?.[1]
  if (!version) throw new Error(`The SDK's engines.node, ${json.engines.node}, names no version`)
  return version
}

/** A constant a page states, by its name in a mark, or null when nothing has that name. */
export function constantNamed(name: string): FactValue | string | null {
  const [from, key, ...more] = name.split('.')
  if (key === undefined || more.length > 0) return null
  if (from === 'sdk' && key === 'NODE') return nodeEngine()
  const value =
    from === 'spec'
      ? (spec as Record<string, unknown>)[key]
      : from === 'sdk' && Object.hasOwn(SDK_FACTS, key)
        ? SDK_FACTS[key]
        : undefined
  return typeof value === 'number' || typeof value === 'bigint' ? value : null
}

const WORDS = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
  'twenty',
]

/** A value divided into a larger unit, which has to come out whole. */
function per(value: bigint, size: bigint, unit: string): bigint {
  if (value % size !== 0n) throw new RangeError(`${value} isn't a whole number of ${unit}`)
  return value / size
}

/** The ways a mark writes a value. */
const FORMATS: Record<string, (value: bigint) => string> = {
  count: (v) => v.toLocaleString('en-US'),
  word: (v) => {
    const word = WORDS[Number(v)]
    if (word === undefined) throw new RangeError(`${v} has no word here, so write it as a count`)
    return word
  },
  /** Micros as dollars, such as `$52.80`. */
  usd: (v) => formatUsd(v),
  /** Whole dollars, such as `$10`. */
  dollars: (v) => `$${v.toLocaleString('en-US')}`,
  /** Basis points as a percentage, such as `20%`. */
  percent: (v) => `${v % 100n === 0n ? v / 100n : Number(v) / 100}%`,
}

/** Seconds as a larger unit, written with the format that follows, a count unless one is named. */
const UNITS: Record<string, bigint> = { minutes: 60n, hours: 3_600n, days: 86_400n }

/** One hole of a mark's text: the fact it names and how it's written. */
export interface Hole {
  name: string
  formats: string[]
}

export type Part = { text: string } | { hole: Hole }

/** A mark's text split into its words and its holes, or why a hole doesn't read. */
export function readTemplate(template: string): Part[] | { error: string } {
  const parts: Part[] = []
  let at = 0
  for (const m of template.matchAll(/<<(.*?)>>/g)) {
    if (m.index > at) parts.push({ text: template.slice(at, m.index) })
    at = m.index + m[0].length
    const read = /^\s*([A-Za-z][A-Za-z0-9_.]*)(?:\s+as\s+([a-z ]+?))?\s*$/.exec(m[1] as string)
    if (!read) return { error: `<<${m[1]}>> isn't a fact's name, with "as" and a format after it` }
    const formats = (read[2] ?? 'count').split(/\s+/)
    const last = formats.at(-1) as string
    const unknown = formats.find(
      (f, i) => !(Object.hasOwn(UNITS, f) && i === 0) && !(Object.hasOwn(FORMATS, f) && f === last),
    )
    if (unknown !== undefined) {
      return {
        error: `<<${m[1]}>> is written as ${unknown}, and the ways are ${Object.keys(UNITS).join(', ')}, then ${Object.keys(FORMATS).join(', ')}`,
      }
    }
    parts.push({ hole: { name: read[1] as string, formats } })
  }
  if (at < template.length) parts.push({ text: template.slice(at) })
  if (template.includes('<<', at) || template.includes('>>', at)) {
    return { error: 'A hole opens with << and closes with >>' }
  }
  return parts
}

/** A value as a hole writes it. */
export function writeFact(hole: Hole, value: FactValue | string): string {
  if (typeof value === 'string') return value
  let v = BigInt(value)
  const [first] = hole.formats
  if (first !== undefined && Object.hasOwn(UNITS, first)) v = per(v, UNITS[first] as bigint, first)
  const last = hole.formats.at(-1) as string
  return (Object.hasOwn(FORMATS, last) ? FORMATS[last] : FORMATS.count)?.(v) as string
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What reads a named constant: its value, or null when nothing has the name. */
export type Resolve = (name: string) => FactValue | string | null

/** A mark's text with every hole filled, as the page has to state it. */
export function fillTemplate(
  template: string,
  resolve: Resolve,
): { pattern: RegExp; said: string } | { error: string } {
  const parts = readTemplate(template)
  if ('error' in parts) return parts
  let said = ''
  for (const part of parts) {
    if ('text' in part) {
      said += part.text
      continue
    }
    const value = resolve(part.hole.name)
    if (value === null) return { error: `Nothing is named ${part.hole.name}` }
    try {
      said += writeFact(part.hole, value)
    } catch (error) {
      return { error: `${part.hole.name}: ${(error as Error).message}` }
    }
  }
  // A figure that runs on into more digits is another figure, so `$2.20` never passes for
  // `$2.205`, nor `$384` for `$384.50` or `$1,384`.
  const pattern = new RegExp(`(?<![0-9$]|[0-9][.,])${literal(said)}(?![0-9]|[.,][0-9])`)
  return { pattern, said }
}
