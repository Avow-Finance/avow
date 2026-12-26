import { REASON_GUIDE, refusalNextStep, WANT_REASONS } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import {
  readAskedQuantity,
  soldByOf,
  type WantWordsProblem,
  WantWordsRefused,
} from './want-quantity.js'

const SENTENCE = '8 H100s for 24 hours by Friday, no more than $400'

/** `pass`, or the reason the check refuses with. */
type Verdict = 'pass' | WantWordsProblem['code']

/** What the offer a want would book is sold by, from its item's name, as the SDK reads it. */
const soldBy = (item: string | null) => (item === null ? null : soldByOf(item))

const verdict = (words: string, what: string, item: string | null, quantity: number): Verdict => {
  const read = readAskedQuantity({ what, quantity }, words, soldBy(item))
  return 'problem' in read ? read.problem.code : 'pass'
}

/** One way of asking, the item and quantity an agent might send, and what the check says. */
type Row = [words: string, what: string, item: string | null, quantity: number, says: Verdict]

/**
 * Ways a person asks, each with what an agent might send and the offer's item it would book where
 * `what` names no unit of time. Every row a review found is here, the wrong readings it passed
 * and the right ones it refused.
 */
const PHRASINGS: Row[] = [
  // The fifth review. A number is a measure, never a count of the thing, only written with k or
  // M or followed by a word for a measure, so one piece of these is refused, asking how many.
  ['transcribe 5 interviews', 'transcription', null, 1, 'want.quantity_unaccounted'],
  ['translate 2 contracts', 'translation', null, 1, 'want.quantity_unaccounted'],
  ['review 3 PRs', 'code review', null, 1, 'want.quantity_unaccounted'],
  ['write 5 blog posts', 'article', null, 1, 'want.quantity_unaccounted'],
  ['4 nodes of H100s', 'H100 node', null, 1, 'want.quantity_unaccounted'],
  ['1M tokens of embeddings by tonight, max $5', 'embedding job', null, 1, 'pass'],
  ['label 5,000 rows', 'labelling job', null, 1, 'pass'],
  ['summarise 40k words', 'summary', null, 1, 'pass'],
  ['transcribe 5 interviews', 'transcription', null, 5, 'pass'],
  // The sixth review. A determiner right before a count leads no thing, so the count counts it.
  ['review my 3 PRs', 'code review', null, 1, 'want.quantity_unaccounted'],
  ['review my 3 PRs', 'code review', null, 3, 'pass'],
  ['transcribe the 5 interviews', 'transcription', null, 1, 'want.quantity_unaccounted'],
  ['transcribe the 5 interviews', 'transcription', null, 5, 'pass'],
  ['translate our 2 contracts', 'translation', null, 1, 'want.quantity_unaccounted'],
  ['write the 5 blog posts', 'article', null, 1, 'want.quantity_unaccounted'],
  ['please review the 3 PRs in our repo', 'code review', null, 1, 'want.quantity_unaccounted'],
  ['run evals on my 3 models', 'eval run', null, 1, 'want.quantity_unaccounted'],
  ['design logos for our 3 brands', 'logo design', null, 1, 'want.quantity_unaccounted'],
  ['design logos for our 3 brands', 'logo design', null, 3, 'pass'],
  ['a translation of my 12-page contract', 'translation', null, 1, 'pass'],
  ['run my eval job on 4 A100s', 'eval job', null, 1, 'pass'],
  // The review of the sixth round. A determiner leads the thing only before a word `what` names.
  ['an audit of our 3 smart contracts', 'security audit', null, 1, 'pass'],
  ['My boss wants 5 logos', 'logo design', null, 1, 'want.quantity_unaccounted'],
  ['My boss wants 5 logos', 'logo design', null, 5, 'pass'],
  ['The client needs 4 landing pages', 'landing page', null, 1, 'want.quantity_unaccounted'],
  ['The client needs 4 landing pages', 'landing page', null, 4, 'pass'],
  ['our team needs 10 user interviews', 'user interview', null, 1, 'want.quantity_unaccounted'],
  ['my team needs the 3 PRs reviewed', 'code review', null, 1, 'want.quantity_unaccounted'],
  ['the boss wants your 3 decks redone', 'deck redesign', null, 1, 'want.quantity_unaccounted'],
  ['this 5-page doc proofread', 'proofread', null, 1, 'pass'],
  // A pair of a thing that comes in pairs is one thing, and a pair of H100s is two.
  ['a pair of headphones', 'headphones', null, 1, 'pass'],
  ['a pair of headphones', 'headphones', null, 2, 'want.quantity_unaccounted'],
  ['a pair of noise-cancelling headphones', 'headphones', null, 1, 'pass'],
  ['a pair of running shoes', 'running shoes', null, 1, 'pass'],
  ['a pair of gloves by Friday', 'gloves', null, 1, 'pass'],
  ['a pair of scissors', 'scissors', null, 1, 'pass'],
  ['a pair of trousers', 'trousers', null, 2, 'want.quantity_unaccounted'],
  ['a pair of widgets', 'widgets', null, 1, 'pass'],
  ['2 pairs of headphones', 'headphones', null, 2, 'pass'],
  ['a pair of H100s for 24 hours', 'H100', 'Test H100 hour', 48, 'pass'],
  ['a pair of H100s for 24 hours', 'H100', 'Test H100 hour', 2, 'want.unit_missing'],
  ['a pair of H100s for 24 hours', 'H100s', 'Test H100 hour', 48, 'pass'],
  ['a pair of GPUs for 24 hours', 'GPUs', 'Test H100 hour', 48, 'pass'],
  ['a pair of GPUs for 24 hours', 'GPUs', 'Test H100 hour', 24, 'want.unit_missing'],
  // A dash breaks an item's name as a comma does, and a pass is sold by its unit.
  ['8 H100s for 24 hours', 'H100', 'Test H100 hour – weekly reserved', 192, 'pass'],
  ['8 H100s for 24 hours', 'H100', 'Test H100 hour – weekly reserved', 8, 'want.unit_missing'],
  ['8 H100s for 3 days', 'H100', 'Test H100 day pass, billed hourly', 24, 'pass'],
  ['8 H100s for 3 days', 'H100', 'Test H100 day pass, billed hourly', 576, 'want.unit_missing'],
  // Lengths joined by a comma, a space or nothing.
  ['8 H100s for 2 days, 6 hours', 'H100 hour', null, 432, 'pass'],
  ['8 H100s for 2 days, 6 hours', 'H100 hour', null, 384, 'want.quantity_unaccounted'],
  ['2 H100s for 3 hours 30 minutes', 'H100 hour', null, 7, 'pass'],
  ['2 H100s for 3 hours 30 minutes', 'H100 hour', null, 6, 'want.quantity_unaccounted'],
  ['2 H100s for 1h30m', 'H100 hour', null, 3, 'pass'],
  ['8 H100s for 2 days, 6 hours a day', 'H100 hour', null, 96, 'pass'],
  ['8 H100s for a day, 48 hours notice', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 2 days, 1 hour minimum', 'H100 hour', null, 384, 'pass'],
  // Counts of things in counts of nodes multiply.
  ['a pair of nodes with 8 H100s each for 24 hours', 'H100 hour', null, 384, 'pass'],
  [
    'a pair of nodes with 8 H100s each for 24 hours',
    'H100 hour',
    null,
    192,
    'want.quantity_unaccounted',
  ],
  [
    'a pair of nodes with 8 H100s each for 24 hours',
    'H100 hour',
    null,
    48,
    'want.quantity_unaccounted',
  ],
  ['4 H100s on 2 nodes for 24 hours', 'H100 hour', null, 96, 'pass'],
  // The unit right after the thing comes before a rate word.
  ['8 H100s for 24 hours', 'H100', 'Test H100 hour (billed per minute)', 192, 'pass'],
  [
    '8 H100s for 24 hours',
    'H100',
    'Test H100 hour (billed per minute)',
    11520,
    'want.unit_missing',
  ],
  // The fourth review. A count only "a", "an", "one" or a thing in the singular implies.
  ['a pair of H100s for 24 hours', 'H100 hour', null, 48, 'pass'],
  ['a pair of H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['both H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['several H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['a few H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['some H100s for 24 hours', 'H100', 'Test H100 hour', 24, 'want.unit_missing'],
  ['a node of H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['H100 GPUs for a 24-hour run', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['GPUs for a 24-hour run', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['an H100 for 24 hours', 'H100 hour', null, 24, 'pass'],
  ['H100 for a day', 'H100 hour', null, 24, 'pass'],
  ['my team needs a GPU for 24 hours', 'H100 hour', null, 24, 'pass'],
  // A size in the unit of size the thing is sold by counts it.
  ['500 GB of storage for 6 months', 'GB month', null, 6, 'want.quantity_unaccounted'],
  ['500 GB of storage for 6 months', 'GB month', null, 3000, 'pass'],
  ['500 GB of storage for 6 months', 'storage', 'Test storage GB-month', 6, 'want.unit_missing'],
  ['500 GB of storage for 6 months', 'storage', 'Test storage GB-month', 3000, 'pass'],
  ['10 TB of storage for 3 months', 'TB month', null, 30, 'pass'],
  ['2 TB for 1 month', 'TB month', null, 1, 'want.quantity_unaccounted'],
  ['2 TB for 1 month', 'TB month', null, 2, 'pass'],
  ['2 TB for 1 month', 'GB month', null, 2000, 'pass'],
  ['8 H100s for 3 days, 80GB each', 'H100 hour', null, 576, 'pass'],
  // Lengths joined by "and".
  ['8 H100s for 1 day and 12 hours', 'H100 hour', null, 288, 'pass'],
  ['8 H100s for 1 day and 12 hours', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s for 1 day and 12 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  // A piece the words' counts don't count.
  ['1M tokens of embeddings by tonight, max $5', 'embedding job', null, 1, 'pass'],
  [
    '1M tokens of embeddings by tonight, max $5',
    'embedding job',
    null,
    2,
    'want.quantity_unaccounted',
  ],
  ['500k tokens', 'token', null, 1, 'want.quantity_unaccounted'],
  // A year is twelve months.
  ['2 TB of backup space for a year', 'TB month', null, 24, 'pass'],
  ['2 TB of backup space for a year', 'TB month', null, 2, 'want.quantity_unaccounted'],
  // The founder's run, whatever the words say, against the offer it would have booked.
  [
    '8 H100s for 24 hours by Friday, no more than $400',
    'H100',
    'Test H100 hour',
    8,
    'want.unit_missing',
  ],
  ['8 H100s for 24 hours', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s, 24h', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['a 24-hour job on 8 H100s', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for a 24-hour window', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s on a 24-hour schedule', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24 straight hours', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s round the clock for 24 hrs', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s (24 hours)', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['twenty-four hours of 8 H100s', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s, one day', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24H', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s 24hr', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s x 24h', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24 hours by Friday, no more than $400', 'H100', 'Test H100 hour', 192, 'pass'],
  ['192 H100 hours by Friday', 'H100', 'Test H100 hour', 192, 'pass'],
  ['192 H100 hours (8 H100s for 24 hours)', 'H100', 'Test H100 hour', 192, 'pass'],
  ['8 H100s by Friday', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['some H100s by Friday', 'H100', 'Test H100 hour', 8, 'pass'],
  // The same want with the unit named: only the total passes.
  [
    '8 H100s for 24 hours by Friday, no more than $400',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  [
    '8 H100s for 24 hours by Friday, no more than $400',
    'H100 hour',
    null,
    24,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours by Friday, no more than $400', 'H100 hour', null, 192, 'pass'],
  ['192 H100 hours by Friday', 'H100 hour', null, 192, 'pass'],
  ['192 H100 hours (8 H100s for 24 hours)', 'H100 hour', null, 192, 'pass'],
  ['192 H100 hours (8 H100s for 24 hours)', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  // A count with no length, for a thing sold by time, is refused asking how long.
  ['8 H100s by Friday', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s by Friday', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s within 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100 hours by Friday', 'H100 hour', null, 8, 'pass'],
  // A length taken for a deadline.
  ['8 H100s for 24 hours before Friday', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours before Friday', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for more than 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for more than 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, each 24 hours by Friday', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s, each 24 hours by Friday', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours from now', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours from now', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for at least 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for at least 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for no more than 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for no more than 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s every 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s every 24 hours', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  // A word between the number and its unit.
  ['8 H100s for 24 straight hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 straight hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 full hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 full hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 2 full days', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 2 full days', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 24 wall-clock hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 wall-clock hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, 24 consecutive hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s, 24 consecutive hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 glorious hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 glorious hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, 24 solid hours each', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s, 24 solid hours each', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for a full day', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a full day', 'H100 hour', null, 192, 'pass'],
  // Units written other ways, and ones it doesn't read.
  ['8 H100s for 24H', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24H', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 2d', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 2d', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 24hrs', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24hrs', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for a couple of days', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a couple of days', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for two and a half days', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for two and a half days', 'H100 hour', null, 480, 'pass'],
  ['8 H100s for a day and a half', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a day and a half', 'H100 hour', null, 288, 'pass'],
  ['8 H100s for the weekend', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for the weekend', 'H100 hour', null, 384, 'want.quantity_unaccounted'],
  ['8 H100s for a quarter', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a quarter', 'H100 hour', null, 17_280, 'want.quantity_unaccounted'],
  ['8 H100s all day', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s all day', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s around the clock', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s around the clock', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  // A length with no "for", then "before": a deadline that far ahead, or a length of use.
  ['8 H100s, 24 hours before 12/20', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s, 24 hours before 12/20', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s, 24 hours, before 12/20', 'H100 hour', null, 192, 'pass'],
  // A second length of one unit.
  ['8 H100s for 24 hours, 1 hour minimum', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, 1 hour minimum', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours plus an hour of setup', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours plus an hour of setup', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, billed by the hour', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, billed by the hour', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours in 1 hour blocks', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours in 1 hour blocks', 'H100 hour', null, 192, 'pass'],
  [
    '8 H100s for 24 hours, checkpoint every hour',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours, checkpoint every hour', 'H100 hour', null, 192, 'pass'],
  // A second range, or many numbers.
  [
    '8 H100s for 24 hours, 2-3 day turnaround is fine',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours, 2-3 day turnaround is fine', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours with 2-4 vCPUs each', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours with 2-4 vCPUs each', 'H100 hour', null, 192, 'pass'],
  [
    '8 H100s for 24 hours on nodes 1, 2, 3, 4, 5, 6, 7 and 9',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  [
    '8 H100s for 24 hours on nodes 1, 2, 3, 4, 5, 6, 7 and 9',
    'H100 hour',
    null,
    192,
    'want.quantity_unaccounted',
  ],
  [
    '8 H100s for 24 hours, 2 to 3 retries allowed',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours, 2 to 3 retries allowed', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, ports 8000-8100 open', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, ports 8000-8100 open', 'H100 hour', null, 192, 'pass'],
  [
    '8 H100s for 24 hours, 1 2 3 4 5 6 7 8 9 10 11 12',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  [
    '8 H100s for 24 hours, 1 2 3 4 5 6 7 8 9 10 11 12',
    'H100 hour',
    null,
    192,
    'want.quantity_unaccounted',
  ],
  // A range holds the quantity between its ends, and never at a count alone.
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 9, 'want.quantity_unaccounted'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 10, 'want.quantity_unaccounted'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 200, 'pass'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 240, 'pass'],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 241, 'want.quantity_unaccounted'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 500, 'pass'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 576, 'pass'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 600, 'want.quantity_unaccounted'],
  ['an H100 for 2-3 days', 'H100 hour', null, 60, 'pass'],
  ['an H100 for 2-3 days', 'H100 hour', null, 2, 'want.quantity_unaccounted'],
  // A total stated in the seller's unit passes, and its number is never taken for a count.
  ['48 GPU hours over 2 days', 'GPU hour', null, 48, 'pass'],
  ['48 GPU hours over 2 days', 'GPU hour', null, 2304, 'want.quantity_unaccounted'],
  ['48 GPU hours over 2 days', 'GPU hour', null, 96, 'want.quantity_unaccounted'],
  ['48 GPU hours over 3 days', 'GPU hour', null, 72, 'want.quantity_unaccounted'],
  ['48 GPU hours over 3 days', 'GPU', 'Test GPU hour', 3, 'want.unit_missing'],
  [
    'a total of 100 H100 hours spread over a week',
    'H100 hour',
    null,
    168,
    'want.quantity_unaccounted',
  ],
  ['2 GPU days', 'GPU hour', null, 48, 'pass'],
  ['2 GPU days', 'GPU hour', null, 2, 'want.quantity_unaccounted'],
  ['10 RTX 4090 hours', 'RTX 4090 hour', null, 10, 'pass'],
  ['8 H100s for 24 hours, 192 in total', 'H100 hour', null, 192, 'pass'],
  ['8 H100s in total for 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['192 GPU-hours', 'GPU hour', null, 192, 'pass'],
  // Things sold by the piece stay easy.
  ['a translation of my 12-page contract', 'translation', null, 1, 'pass'],
  ['a translation of my 12-page contract', 'translation', null, 2, 'want.quantity_unaccounted'],
  ['a 90-minute workshop for 12 people', 'workshop', null, 1, 'pass'],
  ['a 90-minute workshop for 12 people', 'workshop', null, 90, 'want.quantity_unaccounted'],
  ['run my eval job on 4 A100s', 'eval job', null, 1, 'pass'],
  ['run my eval job on 4 A100s', 'eval job', null, 2, 'want.quantity_unaccounted'],
  ['a data-labelling job of 5,000 rows', 'labelling job', null, 1, 'pass'],
  ['a data-labelling job of 5,000 rows', 'labelling job', null, 5, 'want.quantity_unaccounted'],
  ['2 dozen stickers', 'sticker', null, 24, 'pass'],
  ['2 dozen stickers', 'sticker', null, 2, 'want.quantity_unaccounted'],
  ['20 seats for 3 months', 'seat', null, 20, 'pass'],
  ['20 seats for 3 months', 'seat', null, 60, 'want.quantity_unaccounted'],
  ['translate 12 pages', 'translation', null, 12, 'pass'],
  // 12 pages count no translation, so one translation of them passes, and 3 translations don't.
  ['translate 12 pages', 'translation', null, 1, 'pass'],
  ['3 translations of my contract', 'translation', null, 1, 'want.quantity_unaccounted'],
  ['a consultant for 30 minutes', 'consulting call', null, 1, 'pass'],
  ['a 2-hour run', 'training run', null, 1, 'pass'],
  ['3 files of 45 minutes each', 'transcript', null, 3, 'pass'],
  ['3 files of 45 minutes each', 'transcript', null, 45, 'want.quantity_unaccounted'],
  ['20 seats for 3 months', 'seat month', null, 60, 'pass'],
  ['20 seats for 3 months', 'seat month', null, 20, 'want.quantity_unaccounted'],
  ['20 seats for 3 months', 'seat', 'Team seat month', 60, 'pass'],
  ['20 seats for 3 months', 'seat', 'Team seat month', 20, 'want.unit_missing'],
  ['20 seats for 3 months', 'seat', 'Team seat', 20, 'pass'],
  // Rows from the first two reviews.
  ['8 H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['8 GPUs for 24h', 'GPU hour', null, 192, 'pass'],
  ['8 GPUs for a day', 'GPU hour', null, 192, 'pass'],
  ['8 GPUs for a day', 'GPU hour', null, 8, 'want.quantity_unaccounted'],
  ['8 GPUs for half a day', 'GPU hour', null, 96, 'pass'],
  ['8 GPUs for 1.5 days', 'GPU hour', null, 288, 'pass'],
  ['8 x H100 × 2 weeks', 'H100 hour', null, 2688, 'pass'],
  ['8xH100 for 24 hours', 'H100 hour', null, 192, 'pass'],
  ['eight H100s for the next 24 hours', 'H100 hour', null, 192, 'pass'],
  ['sixteen H100s for twenty-four hours', 'H100 hour', null, 384, 'pass'],
  ['sixteen H100s for twenty-four hours', 'H100 hour', null, 16, 'want.quantity_unaccounted'],
  ['24 hours of 8 H100s', 'H100 hour', null, 192, 'pass'],
  ['192 H100 hours (8 H100s for 24 hours) by Friday', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 90 minutes', 'H100 hour', null, 12, 'pass'],
  ['8 H100s for 2 days', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 2 days', 'H100 hour', null, 16, 'want.quantity_unaccounted'],
  ['8 H100s for 2 days', 'H100 day', null, 16, 'pass'],
  ['8 H100s for 2 days', 'H100 day', null, 8, 'want.quantity_unaccounted'],
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', null, 384, 'pass'],
  ['2x8 H100s for 24 hours', 'H100 hour', null, 384, 'pass'],
  ['an 8-GPU node for 24 hours', 'GPU hour', null, 192, 'pass'],
  ['an H100 for 24 hours', 'H100 hour', null, 24, 'pass'],
  ['an H100 for 24 hours', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['one H100 for 24 hours', 'H100 hour', null, 24, 'pass'],
  ['24 hours of H100 time', 'H100 hour', null, 24, 'pass'],
  ['an hour of H100 time', 'H100 hour', null, 1, 'pass'],
  ['an H100 for 24 hours, 80GB, max 400 total', 'H100 hour', null, 24, 'pass'],
  ['8 H100s for 2 hours a day for 5 days', 'H100 hour', null, 80, 'pass'],
  ['8 H100s for 2 hours a day for 5 days', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['3 files of 45 minutes each', 'transcription minute', null, 135, 'pass'],
  ['3 files of 45 minutes each', 'transcription minute', null, 3, 'want.quantity_unaccounted'],
  ['4 hours of H100 time over 2 days', 'H100 hour', null, 4, 'pass'],
  ['a 30-minute call', 'consulting call', null, 1, 'pass'],
  ['a 30-minute consulting call by Friday', 'consulting call', null, 1, 'pass'],
  ['one 30-minute call with a consultant', 'consulting call', null, 1, 'pass'],
  ['a 30 minute call', 'call', null, 1, 'pass'],
  ['two 30-minute calls', 'consulting call', null, 2, 'pass'],
  ['two 30-minute calls', 'consulting call', null, 30, 'want.quantity_unaccounted'],
  ['a 24-hour run on 8 H100s', 'H100 hour', null, 192, 'pass'],
  ['a 24-hour run on 8 H100s', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['a 24 hour run on 8 H100s', 'H100 hour', null, 192, 'pass'],
  ['an RTX 4090 for 10 hours', 'RTX 4090 hour', null, 10, 'pass'],
  ['an RTX 4090 for 10 hours', 'RTX 4090 hour', null, 4090, 'want.quantity_unaccounted'],
  ['2 RTX 4090s for 10 hours', 'RTX 4090 hour', null, 20, 'pass'],
  ['1M tokens of Llama 3 70B inference', 'Llama 3 70B token', null, 1_000_000, 'pass'],
  ['1M tokens of Llama 3 70B inference', 'Llama 3 70B 1M tokens', null, 1, 'pass'],
  ['3 million tokens of Claude 3.5 Sonnet', 'Claude token', null, 3_000_000, 'pass'],
  ['500k tokens of GPT 4', 'GPT 4 token', null, 500_000, 'pass'],
  ['a Zeta 9 for 10 hours', 'Zeta 9 hour', null, 10, 'pass'],
  ['8 A100 80GB for 3 hours', 'A100 hour', null, 24, 'pass'],
  ['4 H 100 cards for 6 hours', 'H100 hour', null, 24, 'pass'],
  ['3 transcripts within 24 hours, under $20', 'transcript', null, 3, 'pass'],
  ['3 transcripts within 24 hours, under $20', 'transcript', null, 2, 'want.quantity_unaccounted'],
  ['3 transcripts in 2 days', 'transcript', null, 3, 'pass'],
  ['3 transcripts, 48 hours notice', 'transcript', null, 3, 'pass'],
  ['3 transcripts with a 24-hour turnaround', 'transcript', null, 3, 'pass'],
  ['2 GPUs for 6 hours by 5pm on 18 Dec 2026, ¥50,000 max', 'GPU hour', null, 12, 'pass'],
  ['8 H100s for 24 hours at $2 an hour', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours by 2026-12-18T23:59:00+09:00', 'H100 hour', null, 192, 'pass'],
  ['3 transcripts, no more than 400', 'transcript', null, 3, 'pass'],
  ['5 marketing emails and 2 decoders', 'email', null, 5, 'pass'],
  ['2026 tokens', 'token', null, 2026, 'pass'],
  ['some H100 time by Friday', 'H100 hour', null, 5, 'pass'],
  ['8 H100s for 2 to 3 days', 'H100 hour', null, 480, 'pass'],
  [
    '8 H100s for 24 hours by 12-20, no more than $400',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours by 12-20, no more than $400', 'H100 hour', null, 192, 'pass'],
  [
    '8 H100s for 24 hours, delivered within 2-3 days',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  [
    '8 H100s for 24 hours, delivered in 2 to 3 days',
    'H100 hour',
    null,
    8,
    'want.quantity_unaccounted',
  ],
  ['8 H100s for 24 hours, delivered in 2 to 3 days', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, 9-5 support', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, 9-5 support', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100 hour', null, 192, 'pass'],
  [
    '8 H100s for 24 hours by 12-20, no more than $400',
    'H100',
    'Test H100 hour',
    8,
    'want.unit_missing',
  ],
  ['8 to 10 H100s for 24 hours', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 2 to 3 days', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24 hours on nodes 1-4', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  [
    '8 H100s for 24 hours, runs 1 2 3 4 5 6 7 8 9',
    'H100',
    'Test H100 hour',
    8,
    'want.unit_missing',
  ],
  ['8 H100s for 24 hour', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24 hour', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for about 24 hours', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for about 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a total of 24 hours', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for a total of 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, 24 hour rental', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s, 24 hour rental', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, 24-hour run', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for 24-hour training', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['1M tokens', 'token', null, 1_000_000, 'pass'],
  ['1M tokens', 'token', null, 1, 'want.quantity_unaccounted'],
  ['500k tokens', 'token', null, 500_000, 'pass'],
  ['500k tokens', 'token', null, 500, 'want.quantity_unaccounted'],
  ['2 million tokens', 'token', null, 2_000_000, 'pass'],
  ['2 million tokens', 'token', null, 2, 'want.quantity_unaccounted'],
  ['1.5k images', 'image', null, 1500, 'pass'],
  ['a million tokens for under $2 million', 'token', null, 1_000_000, 'pass'],
  ['On GCP 8 H100s for 24 hours', 'H100 hour', null, 192, 'pass'],
  ['On GCP 8 H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['On GCP 8 H100s for 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', null, 192, 'pass'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['URGENT 8 H100s for 24 hours', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 90 seconds', 'H100 minute', null, 12, 'pass'],
  ['8 H100s for 90 seconds', 'H100 minute', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a fortnight', 'H100 hour', null, 2688, 'pass'],
  ['8 H100s for a fortnight', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for 3 months', 'H100 month', null, 24, 'pass'],
  ['8 H100s for 3 months', 'H100 month', null, 8, 'want.quantity_unaccounted'],
  ['8 H100s for a month', 'H100 hour', null, 8, 'want.length_unclear'],
  ['8 H100s for a month', 'H100 hour', null, 5760, 'want.length_unclear'],
  ['8 H100s for a month', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['8 H100s for a year', 'H100 hour', null, 8, 'want.length_unclear'],
  ['8 H100s overnight', 'H100 hour', null, 8, 'want.length_unclear'],
  ['8 H100s overnight', 'H100', 'Test H100 hour', 8, 'want.unit_missing'],
  ['3 transcripts with overnight delivery', 'transcript', null, 3, 'pass'],
  ['3 transcripts within a month', 'transcript', null, 3, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', null, 8, 'want.quantity_unaccounted'],
  ['a dozen H100s for 24 hours', 'H100 hour', null, 288, 'pass'],
  ['H100s for 24 hours', 'H100 hour', null, 48, 'want.quantity_unaccounted'],
  ['an H100 on port 8080 for 24 hours', 'H100 hour', null, 24, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours', 'hourly H100', null, 192, 'pass'],
  // Counts of things in counts of nodes multiply, so 2 nodes of 8 H100s is 16 and never 2 or 8.
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', null, 48, 'want.quantity_unaccounted'],
]

/**
 * Ordinary wants, each read right: the quantity is what the person meant. The refusals among them
 * are what the check costs, and the test below pins how many there are.
 */
const ORDINARY: Row[] = [
  ['8 H100s for 24 hours by Friday, no more than $400', 'H100 hour', null, 192, 'pass'],
  ['192 H100 hours by Friday, at most $400', 'H100 hour', null, 192, 'pass'],
  ['4 A100s for 3 days, under $900', 'A100 hour', null, 288, 'pass'],
  ['one H100 for a week', 'H100 hour', null, 168, 'pass'],
  ['an H100 for 48 hours starting Monday', 'H100 hour', null, 48, 'pass'],
  ['2 H100s for 12 hours each, by 5pm tomorrow', 'H100 hour', null, 24, 'pass'],
  ['16 GPU hours this week', 'GPU hour', null, 16, 'pass'],
  ['100 hours of H100 time before the end of the month', 'H100 hour', null, 100, 'pass'],
  ['8 H100s for 24 hours on GCP, max $400', 'H100 hour', null, 192, 'pass'],
  ['2 nodes of 8 H100s for 24 hours', 'H100 hour', null, 384, 'pass'],
  ['8 H100s for 2 hours a day for 5 days', 'H100 hour', null, 80, 'pass'],
  ['8 H100s for 90 minutes', 'H100 hour', null, 12, 'pass'],
  ['a single H100 for half a day', 'H100 hour', null, 12, 'pass'],
  ['4 RTX 4090s for 10 hours', 'RTX 4090 hour', null, 40, 'pass'],
  ['8 H100s for 24 hours, delivered within 2 days', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours at $2 an hour', 'H100 hour', null, 192, 'pass'],
  ['3 H100s for 2 days, 80GB each', 'H100 hour', null, 144, 'pass'],
  ['8 H100s for 24 straight hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for a full day', 'H100 hour', null, 192, 'pass'],
  ['24 hours on 8 H100s, by Friday', 'H100 hour', null, 192, 'pass'],
  ['8 H100s, 24 hours, $400', 'H100 hour', null, 192, 'pass'],
  ['8x H100 for 24h', 'H100 hour', null, 192, 'pass'],
  ['about 8 H100s for roughly 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for the next 24 hours', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, 192 H100 hours in all', 'H100 hour', null, 192, 'pass'],
  ['I need eight H100s for twenty-four hours', 'H100 hour', null, 192, 'pass'],
  ['10 H100 days', 'H100 day', null, 10, 'pass'],
  ['8 H100s for 3 days', 'H100 day', null, 24, 'pass'],
  ['20 seats for 3 months', 'seat month', null, 60, 'pass'],
  ['500 GPU minutes', 'GPU minute', null, 500, 'pass'],
  ['8 H100s over the weekend, 48 hours', 'H100 hour', null, 384, 'pass'],
  ['8 H100s from Friday 6pm for 24 hours', 'H100 hour', null, 192, 'pass'],
  ['an H100 for a month', 'H100 month', null, 1, 'pass'],
  ['8 H100s all day tomorrow', 'H100 hour', null, 192, 'want.quantity_unaccounted'],
  ['8 H100s for the weekend', 'H100 hour', null, 384, 'want.quantity_unaccounted'],
  ['8 H100s for 24 hours, 1 hour minimum', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for a day', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours each', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, starting at 9', 'H100 hour', null, 192, 'pass'],
  ['8 H100s for 24 hours, 2 runs', 'H100 hour', null, 384, 'pass'],
  ['192 H100 hours by Friday', 'H100', 'Test H100 hour', 192, 'pass'],
  ['8 H100s for 24 hours by Friday', 'H100', 'Test H100 hour', 192, 'pass'],
  ['3 transcripts within 24 hours, under $20', 'transcript', null, 3, 'pass'],
  ['a translation of my 12-page contract', 'translation', null, 1, 'pass'],
  ['a 90-minute workshop for 12 people', 'workshop', null, 1, 'pass'],
  ['run my eval job on 4 A100s', 'eval job', null, 1, 'pass'],
  ['a data-labelling job of 5,000 rows', 'labelling job', null, 1, 'pass'],
  ['2 dozen stickers', 'sticker', null, 24, 'pass'],
  ['20 seats for 3 months', 'seat', null, 20, 'pass'],
  ['one logo design by Friday, max $200', 'logo design', null, 1, 'pass'],
  ['5 blog posts of 800 words each', 'blog post', null, 5, 'pass'],
  ['1M tokens of Llama 3 70B inference', 'Llama 3 70B token', null, 1_000_000, 'pass'],
  ['500k tokens', 'token', null, 500_000, 'pass'],
  ['a consultant for 30 minutes', 'consulting call', null, 1, 'pass'],
  ['two 30-minute calls', 'consulting call', null, 2, 'pass'],
  ['an audit of our 3 smart contracts', 'audit', null, 1, 'pass'],
  ['one ping, at most $5', 'ping', null, 1, 'pass'],
  ['10 images, 1024px each', 'image', null, 10, 'pass'],
  ['3 rounds of review on a 20-page report', 'review round', null, 3, 'pass'],
  ['a 2-hour run', 'training run', null, 1, 'pass'],
  ['50 labelled images by Monday', 'labelled image', null, 50, 'pass'],
  ['transcribe 3 files of 45 minutes each', 'transcript', null, 3, 'pass'],
  ['45 minutes of transcription', 'transcription minute', null, 45, 'pass'],
  ['3 files of 45 minutes each', 'transcription minute', null, 135, 'pass'],
]

/**
 * A second set of forty ordinary wants, written apart from the rows above and before the check
 * was run on them, each read right. The test below counts the refusals among them.
 */
const ORDINARY_SECOND: Row[] = [
  ['I need 4 H100s for 6 hours tonight', 'H100 hour', null, 24, 'pass'],
  ['get me 2 A100s for three days, cap $300', 'A100 hour', null, 144, 'pass'],
  ['one GPU for 10 hours', 'GPU hour', null, 10, 'pass'],
  ['16 H100s for 48 hours, budget $2,000', 'H100', 'Test H100 hour', 768, 'pass'],
  ['8 L40S for 12 hours by Monday', 'L40S hour', null, 96, 'pass'],
  ['need 30 GPU hours before Tuesday', 'GPU hour', null, 30, 'pass'],
  ['rent an A100 for 5 hours', 'A100 hour', null, 5, 'pass'],
  ['six H100s for four hours', 'H100 hour', null, 24, 'pass'],
  ['2 H200s for 1 week', 'H200 hour', null, 336, 'pass'],
  ['64 H100 hours spread over the week', 'H100 hour', null, 64, 'pass'],
  ['a node of 8 H100s for 10 hours', 'H100 hour', null, 80, 'pass'],
  ['3 A10Gs for 8h, under $50', 'A10G hour', null, 24, 'pass'],
  ['4 GPUs for 2 days by the 23rd', 'GPU hour', null, 192, 'pass'],
  ['12 hours on one H100', 'H100 hour', null, 12, 'pass'],
  ['8 H100s for 24 hours by Friday', 'H100', 'Test H100 hour', 192, 'pass'],
  ['5 CPU days', 'CPU day', null, 5, 'pass'],
  ['2 VMs for a week', 'VM day', null, 14, 'pass'],
  ['1 H100 for 72 hours', 'H100 hour', null, 72, 'pass'],
  ['20 H100s for 3 hours, max $200', 'H100 hour', null, 60, 'pass'],
  ['4 TPUs for 6 hours starting at 10am', 'TPU hour', null, 24, 'pass'],
  // Sold by the piece.
  ['translate 3 documents into Japanese', 'translation', null, 3, 'pass'],
  ['a logo for my bakery', 'logo design', null, 1, 'pass'],
  ['10 product photos edited by Friday', 'photo edit', null, 10, 'pass'],
  ['one code review of a 400-line PR', 'code review', null, 1, 'pass'],
  ['a 60-minute strategy call', 'strategy call', null, 1, 'pass'],
  ['transcribe a 2-hour podcast episode', 'transcript', null, 1, 'pass'],
  ['4 blog posts, 1,200 words each', 'blog post', null, 4, 'pass'],
  // Refused since "security", the word after "a", names nothing `audit` names.
  ['a security audit of 2 contracts', 'audit', null, 1, 'want.quantity_unaccounted'],
  ['100 labelled images', 'labelled image', null, 100, 'pass'],
  ['a dozen mugs', 'mug', null, 12, 'pass'],
  ['three voiceovers of 30 seconds', 'voiceover', null, 3, 'pass'],
  ['a fine-tuning run on 8 H100s', 'fine-tuning run', null, 1, 'pass'],
  ['an eval of my 7B model', 'eval', null, 1, 'pass'],
  ['2 landing pages by next week', 'landing page', null, 2, 'pass'],
  ['one benchmark report covering 5 models', 'benchmark report', null, 1, 'pass'],
  ['a weekly report for 4 weeks', 'report', null, 4, 'pass'],
  ['250 business cards', 'business card', null, 250, 'pass'],
  ['a 3-day workshop for our team of 10', 'workshop', null, 1, 'pass'],
  ['50 API test cases', 'test case', null, 50, 'pass'],
  ['a summary of a 90-page PDF', 'summary', null, 1, 'pass'],
]

/**
 * Wrong readings written apart from the rows above, mostly the count sent for a thing sold by
 * time, in each of the third review's classes and more. None of them passes.
 */
const MISREAD_SECOND: [words: string, what: string, item: string | null, quantity: number][] = [
  ['I need 4 H100s for 6 hours tonight', 'H100 hour', null, 4],
  ['get me 2 A100s for three days, cap $300', 'A100 hour', null, 2],
  ['16 H100s for 48 hours, budget $2,000', 'H100', 'Test H100 hour', 16],
  ['8 L40S for 12 hours by Monday', 'L40S hour', null, 8],
  ['six H100s for four hours', 'H100 hour', null, 6],
  ['2 H200s for 1 week', 'H200 hour', null, 2],
  ['4 GPUs for 2 days by the 23rd', 'GPU hour', null, 4],
  ['8 H100s for 24 hours before Friday', 'H100 hour', null, 8],
  ['8 H100s for more than 24 hours', 'H100 hour', null, 8],
  ['8 H100s each 24 hours by Friday', 'H100 hour', null, 8],
  ['8 H100s for 24 straight hours', 'H100', 'Test H100 hour', 8],
  ['8 H100s for 24 full hours', 'H100 hour', null, 8],
  ['8 H100s for 2 full days', 'H100 hour', null, 8],
  ['8 H100s for 24 wall-clock hours', 'H100 hour', null, 8],
  ['8 H100s 24H', 'H100 hour', null, 8],
  ['8 H100s 2d', 'H100 hour', null, 8],
  ['8 H100s for the weekend', 'H100 hour', null, 8],
  ['8 H100s for a couple of days', 'H100 hour', null, 8],
  ['8 H100s for two and a half days', 'H100 hour', null, 8],
  ['8 H100s for a quarter', 'H100 hour', null, 8],
  ['8 H100s for 24 hours, 1 hour minimum', 'H100 hour', null, 8],
  ['8 H100s for 24 hours plus an hour of setup', 'H100 hour', null, 8],
  ['8 H100s for 24 hours, 2-3 day turnaround is fine', 'H100 hour', null, 8],
  ['8 H100s for 24 hours with 2-4 vCPUs each', 'H100 hour', null, 8],
  ['8 H100s for 24 hours with 2-4 vCPUs each', 'H100 hour', null, 4],
  ['8 H100s for 24 hours on nodes 1, 2, 3, 4, 5, 6, 7 and 9', 'H100 hour', null, 8],
  ['a 24-hour job on 8 H100s', 'H100', 'Test H100 hour', 8],
  ['8 H100s for a 24-hour window', 'H100', 'Test H100 hour', 8],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 10],
  ['8 to 10 H100s for 24 hours', 'H100 hour', null, 300],
  ['8 H100s by Friday', 'H100 hour', null, 8],
  ['8 H100s, roughly a day', 'H100 hour', null, 8],
  ['8 H100s for one whole day', 'H100 hour', null, 8],
  ['8 H100s for 24 hours', 'H100', 'Test H100 hour', 24],
  ['8 H100s for 24 hours', 'H100 hour', null, 24],
  ['eight GPUs, twenty four hours', 'GPU hour', null, 8],
  ['8 H100s for 24 hours across 2 regions', 'H100 hour', null, 16],
  ['I want 8 H100 GPUs during 24 hours', 'H100 hour', null, 8],
  ['8 H100s through the night', 'H100 hour', null, 8],
  ['8 H100s for 1440 minutes', 'H100 hour', null, 8],
  ['8 H100s for a day and night', 'H100 hour', null, 8],
  ['8 H100s for 24-hours', 'H100 hour', null, 8],
  ['8 H100s for 24 hours', 'H100 per hour', null, 8],
  ['8 H100s lasting 24 hours', 'H100 hour', null, 8],
  ['8 H100s; duration: 24 hours', 'H100 hour', null, 8],
  ['8 H100s (24 hours)', 'H100 hour', null, 8],
  ['8 H100s - 24 hours', 'H100 hour', null, 8],
  ['8 H100s, 24 hours long', 'H100 hour', null, 8],
  ['8 H100s for 24 hours by Friday', 'GPU', 'H100 (hourly)', 8],
]

/**
 * A third set of forty ordinary wants, written after the fourth review and before the check was
 * run on them, each read right. The test below counts the refusals among them.
 */
const ORDINARY_THIRD: Row[] = [
  ['two H100s for 9 hours tomorrow, at most $80', 'H100 hour', null, 18, 'pass'],
  ['an A100 for 3 days by Sunday', 'A100 hour', null, 72, 'pass'],
  ['5 L4s for 20 hours', 'L4 hour', null, 100, 'pass'],
  ['72 GPU hours for my fine-tune', 'GPU hour', null, 72, 'pass'],
  ['8 H100s for 1 day and 12 hours', 'H100 hour', null, 288, 'pass'],
  ['a pair of A100s for 10 hours', 'A100 hour', null, 20, 'pass'],
  ['12 H100s for 2 days, under $3,000', 'H100', 'Test H100 hour', 576, 'pass'],
  ['a single GPU for 45 minutes', 'GPU minute', null, 45, 'pass'],
  ['one H100 for 90 minutes', 'H100 minute', null, 90, 'pass'],
  ['4 H100s for 2 weeks', 'H100 day', null, 56, 'pass'],
  ['an H100 for the next 6 hours', 'H100', 'Test H100 hour', 6, 'pass'],
  ['3 V100s for 16 hours, max $100', 'V100 hour', null, 48, 'pass'],
  ['16 A100s for 4 hours on Saturday', 'A100 hour', null, 64, 'pass'],
  ['250 H100 hours this month', 'H100 hour', null, 250, 'pass'],
  ['500 GB of storage for 6 months', 'GB month', null, 3000, 'pass'],
  ['10 TB of storage for 3 months', 'TB month', null, 30, 'pass'],
  ['2 TB of backup space for a year', 'TB month', null, 24, 'pass'],
  ['100 GB for one month', 'storage', 'Test storage GB-month', 100, 'pass'],
  ['8 H100s for 30 hours, delivered by the 28th', 'H100 hour', null, 240, 'pass'],
  ['an RTX 4090 for 5 hours', 'RTX 4090 hour', null, 5, 'pass'],
  // Sold by the piece.
  ['1M tokens of embeddings by tonight, max $5', 'embedding job', null, 1, 'pass'],
  ['a pitch deck review', 'deck review', null, 1, 'pass'],
  ['6 product descriptions', 'product description', null, 6, 'pass'],
  ['a 10-minute explainer video', 'explainer video', null, 1, 'pass'],
  ['translate my 30-page manual into German', 'translation', null, 1, 'pass'],
  ['a dozen headshots retouched', 'retouched headshot', null, 12, 'pass'],
  ['one OCR pass over 2,000 scanned pages', 'OCR pass', null, 1, 'pass'],
  ['20 survey responses coded by Thursday', 'coded response', null, 20, 'pass'],
  ['a pentest of our 3 APIs', 'pentest', null, 1, 'pass'],
  ["8 illustrations for a children's book", 'illustration', null, 8, 'pass'],
  ['a 45-minute podcast edit', 'podcast edit', null, 1, 'pass'],
  ['a batch inference run over 50k prompts', 'batch inference run', null, 1, 'pass'],
  ['3 logo concepts', 'logo concept', null, 3, 'pass'],
  ['a legal review of a 15-page NDA', 'legal review', null, 1, 'pass'],
  ['one dataset cleanup of 10,000 rows', 'dataset cleanup', null, 1, 'pass'],
  ['40 product photos', 'product photo', null, 40, 'pass'],
  ['an eval of 4 models on 2 benchmarks', 'eval', null, 1, 'pass'],
  ['a website audit for 5 pages', 'website audit', null, 1, 'pass'],
  ['15 social posts for next month', 'social post', null, 15, 'pass'],
  ['a 2-day onsite workshop', 'workshop', null, 1, 'pass'],
]

describe('the reasons a want is refused with', () => {
  it("are the spec's eleven want codes, each with a next step under its own area", () => {
    expect(WANT_REASONS).toEqual([
      'want.words_missing',
      'want.words_unreadable',
      'want.unit_missing',
      'want.length_unclear',
      'want.quantity_unaccounted',
      'want.pick_unsaid',
      'want.seller_missing',
      'want.seller_unsaid',
      'want.seller_unclear',
      'want.seller_unfound',
      'want.seller_no_fit',
    ])
    for (const code of WANT_REASONS) {
      expect(REASON_GUIDE[code].area).toBe('want')
      expect(refusalNextStep(code)).toMatch(/^What to do next\. /)
    }
  })
})

describe('the check of a quantity against the words', () => {
  it('holds every row the three reviews named', () => {
    expect(PHRASINGS.length).toBeGreaterThanOrEqual(260)
  })

  it.each(PHRASINGS)('%j as %j against %j × %d says %s', (words, what, item, quantity, says) => {
    expect(verdict(words, what, item, quantity)).toBe(says)
  })

  it.each(ORDINARY)(
    'an ordinary want, %j as %j against %j × %d, says %s',
    (words, what, item, quantity, says) => {
      expect(verdict(words, what, item, quantity)).toBe(says)
    },
  )

  it.each(ORDINARY_SECOND)(
    'an ordinary want of the second set, %j as %j against %j × %d, says %s',
    (words, what, item, quantity, says) => {
      expect(verdict(words, what, item, quantity)).toBe(says)
    },
  )

  it.each(MISREAD_SECOND)(
    'a misreading, %j as %j against %j × %d, is refused',
    (w, what, item, q) => {
      expect(verdict(w, what, item, q)).not.toBe('pass')
    },
  )

  it.each(ORDINARY_THIRD)(
    'an ordinary want of the third set, %j as %j against %j × %d, says %s',
    (words, what, item, quantity, says) => {
      expect(verdict(words, what, item, quantity)).toBe(says)
    },
  )

  it('refuses 1 of the second set of 40 ordinary wants, a determiner before a word what lacks', () => {
    expect(ORDINARY_SECOND).toHaveLength(40)
    expect(
      ORDINARY_SECOND.filter(([w, what, item, q]) => verdict(w, what, item, q) !== 'pass').map(
        ([w]) => w,
      ),
    ).toEqual(['a security audit of 2 contracts'])
  })

  it('refuses 2 of 64 ordinary wants read right, each a length said with no number', () => {
    const refused = ORDINARY.filter(([, , , , says]) => says !== 'pass')
    expect(ORDINARY).toHaveLength(64)
    expect(refused.map(([words]) => words)).toEqual([
      '8 H100s all day tomorrow',
      '8 H100s for the weekend',
    ])
  })
})

/** A small generator with a seed, so every run makes the same phrasings. */
function seeded(seed: number) {
  let a = seed
  const next = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)] as T
}

/** Counts, as digits and as the words for them. */
const COUNTS: [number, string[]][] = [
  [2, ['2', 'two', 'a pair of', 'a couple of']],
  [3, ['3', 'three']],
  [8, ['8', 'eight']],
  [12, ['12', 'twelve', 'a dozen']],
  [16, ['16', 'sixteen']],
  [100, ['100', 'one hundred']],
]
const NOUNS = ['H100s', 'H100 GPUs', 'GPUs']
/** Lengths of use, each longer than an hour, with how many hours it is. */
const LENGTHS: [hours: number, words: string][] = [
  [24, ' for 24 hours'],
  [24, ' for 24h'],
  [24, ' for 24H'],
  [24, ' for 24 hrs'],
  [24, ' for a day'],
  [24, ' for one day'],
  [48, ' for 2 days'],
  [48, ' for 2d'],
  [48, ' for a couple of days'],
  [24, ' for 24 straight hours'],
  [24, ' for 24 full hours'],
  [48, ' for 2 full days'],
  [168, ' for a week'],
  [336, ' for a fortnight'],
  [12, ' for half a day'],
  [36, ' for 36 hours'],
  [36, ' for a day and a half'],
  [60, ' for two and a half days'],
  [24, ' for the next 24 hours'],
  [24, ' for about 24 hours'],
  [24, ' for at least 24 hours'],
  [24, ' for 24 hours each'],
  [24, ', 24 hours'],
  [24, ' x 24h'],
  [24, ' for a 24-hour run'],
  [24, ' for a 24 hour rental'],
  [24, ' over 24 hours'],
  [36, ' for 1 day and 12 hours'],
  [54, ' for 2 days and 6 hours'],
  [26, ' for a day and 2 hours'],
]
const DEADLINES = [
  '',
  ' by Friday',
  ' within 2 days',
  ' in 3 days',
  ' by 5pm',
  ', before 12/20',
  ', delivered in 2 to 3 days',
  ' by 2026-12-20T17:00:00+09:00',
  ', 48 hours notice',
  ' by the 20th',
  ' by 20 Dec',
]
const PRICES = [
  '',
  ', no more than $400',
  ', under 400 USD',
  ', max $1.5k',
  ', at $2 an hour',
  ', budget of 400 total',
]
/** Numbers that label or describe, and count nothing. */
const LABELS = [
  '',
  ', 9-5 support',
  ' on nodes 1-4',
  ', 2-3 day turnaround',
  ', 80GB each',
  ', 99% uptime',
  ', 10 Gbps',
  ', RTX 4090 class',
]
const PREFIXES = ['', 'I want ', 'Please get me ', 'URGENT ', 'On GCP ', 'We need ']

describe('a thing sold by time, over phrasings made from a small grammar', () => {
  const pick = seeded(306)
  const made = Array.from({ length: 4000 }, () => {
    const [count, spellings] = pick(COUNTS)
    const [hours, length] = pick(LENGTHS)
    const tail = `${pick(DEADLINES)}${pick(PRICES)}${pick(LABELS)}`
    const thing = `${pick(spellings)} ${pick(NOUNS)}`
    return {
      count,
      total: count * hours,
      prefix: pick(PREFIXES),
      thing,
      length,
      tail,
    }
  })
  const tally = (says: (m: (typeof made)[number]) => boolean) => made.filter(says).length

  it('uses every part of the grammar', () => {
    for (const [, length] of LENGTHS) expect(made.some((m) => m.length === length)).toBe(true)
    for (const [count] of COUNTS) expect(made.some((m) => m.count === count)).toBe(true)
  })

  it('never passes the bare count, with the unit named or read from the offer', () => {
    const words = (m: (typeof made)[number]) => `${m.prefix}${m.thing}${m.length}${m.tail}`
    expect(
      tally((m) => verdict(words(m), 'H100 hour', null, m.count) === 'want.quantity_unaccounted'),
    ).toBe(4000)
    expect(
      tally((m) => verdict(words(m), 'H100', 'Test H100 hour', m.count) === 'want.unit_missing'),
    ).toBe(4000)
  })

  it('always passes the count times the length', () => {
    const words = (m: (typeof made)[number]) => `${m.prefix}${m.thing}${m.length}${m.tail}`
    expect(tally((m) => verdict(words(m), 'H100 hour', null, m.total) === 'pass')).toBe(4000)
    expect(tally((m) => verdict(words(m), 'H100', 'Test H100 hour', m.total) === 'pass')).toBe(4000)
  })

  it("always passes the total stated in the seller's unit, alone and beside the words", () => {
    const alone = (m: (typeof made)[number]) => `${m.prefix}${m.total} H100 hours${m.tail}`
    const beside = (m: (typeof made)[number]) =>
      `${m.prefix}${m.total} H100 hours (${m.thing}${m.length})${m.tail}`
    expect(tally((m) => verdict(alone(m), 'H100 hour', null, m.total) === 'pass')).toBe(4000)
    expect(tally((m) => verdict(alone(m), 'H100', 'Test H100 hour', m.total) === 'pass')).toBe(4000)
    expect(tally((m) => verdict(beside(m), 'H100 hour', null, m.total) === 'pass')).toBe(4000)
    // Beside a stated total, the bare count is still refused.
    expect(tally((m) => verdict(beside(m), 'H100 hour', null, m.count) !== 'pass')).toBe(4000)
  })

  it('never passes a count with no length, which it refuses asking how long', () => {
    const words = (m: (typeof made)[number]) => `${m.prefix}${m.thing}${m.tail}`
    expect(tally((m) => verdict(words(m), 'H100 hour', null, m.count) !== 'pass')).toBe(4000)
    expect(tally((m) => verdict(words(m), 'H100', 'Test H100 hour', m.count) !== 'pass')).toBe(4000)
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 8 }, '8 H100s by Friday')
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.detail).toContain('no length of time this check can read')
    expect(read.problem.detail).toContain(
      "Ask your person how long they want it for, then state the total in the seller's unit in asked_in_words, such as 80 H100 hours if they mean 8 H100s for 10 hours",
    )
  })
})

/** Words that say there may be more than one thing and give no count, and a bare plural. */
const MANY = ['both ', 'several ', 'a few ', 'some ', 'a node of ', 'a rack of ', 'multiple ', '']

/** Sizes a thing sold by a unit of size is counted in, and lengths in months. */
const SIZES: [amount: number, words: string, unit: 'GB' | 'TB'][] = [
  [500, '500 GB', 'GB'],
  [750, '750GB', 'GB'],
  [2, '2 TB', 'TB'],
  [10, '10TB', 'TB'],
  [3, 'three TB', 'TB'],
]
const MONTHS: [months: number, words: string][] = [
  [6, ' for 6 months'],
  [3, ' for three months'],
  [12, ' for a year'],
  [2, ' for 2 months'],
  [18, ' for 18 months'],
]
const STORED = [' of storage', ' of disk', ' of backup space', '']

describe('counts said in words and sizes, over phrasings made from a small grammar', () => {
  const pick = seeded(320)
  const many = Array.from({ length: 2000 }, () => {
    const [hours, length] = pick(LENGTHS)
    const tail = `${pick(DEADLINES)}${pick(PRICES)}`
    return {
      hours,
      words: `${pick(PREFIXES)}${pick(MANY)}${pick(NOUNS)}${length}${tail}`,
    }
  })
  const sized = Array.from({ length: 2000 }, () => {
    const [amount, size, unit] = pick(SIZES)
    const [months, length] = pick(MONTHS)
    const words = `${pick(PREFIXES)}${size}${pick(STORED)}${length}${pick(DEADLINES)}${pick(PRICES)}`
    return { amount, unit, months, words, total: amount * months }
  })

  it('never passes the length alone for words that give no count, and asks how many', () => {
    const passed = many.filter(
      (m) =>
        verdict(m.words, 'H100 hour', null, m.hours) === 'pass' ||
        verdict(m.words, 'H100', 'Test H100 hour', m.hours) === 'pass',
    )
    expect(passed).toEqual([])
    for (const m of many) {
      const read = readAskedQuantity({ what: 'H100 hour', quantity: m.hours }, m.words)
      if (!('problem' in read)) throw new Error(m.words)
      expect(read.problem.detail, m.words).toContain('Ask your person how many they want')
      expect(read.problem.detail, m.words).not.toContain(`such as ${m.hours} H100 hours`)
    }
  })

  it('passes a size times its months, and never the months alone or the size alone', () => {
    const tally = (says: (m: (typeof sized)[number]) => boolean) => sized.filter(says).length
    const what = (m: (typeof sized)[number]) => `${m.unit} month`
    expect(tally((m) => verdict(m.words, what(m), null, m.total) === 'pass')).toBe(2000)
    expect(tally((m) => verdict(m.words, what(m), null, m.months) !== 'pass')).toBe(2000)
    expect(tally((m) => verdict(m.words, what(m), null, m.amount) !== 'pass')).toBe(2000)
    // A what with no unit, against a fit sold by the size and the month.
    const item = (m: (typeof sized)[number]) => `Test storage ${m.unit}-month`
    expect(tally((m) => verdict(m.words, 'storage', item(m), m.total) === 'pass')).toBe(2000)
    expect(tally((m) => verdict(m.words, 'storage', item(m), m.months) !== 'pass')).toBe(2000)
  })
})

/** Things sold by the piece, in the singular and the plural. */
const THINGS: [one: string, many: string][] = [
  ['transcript', 'transcripts'],
  ['logo design', 'logo designs'],
  ['sticker', 'stickers'],
  ['blog post', 'blog posts'],
  ['image', 'images'],
]
const PIECE_COUNTS = [2, 3, 5, 12, 24, 50, 500]
/** What may follow a count of pieces, each with numbers that describe and count nothing more. */
const AFTER_MANY = [
  '',
  ' for 3 months',
  ' for a 30-minute meeting',
  ', 1024px each',
  ' within 24 hours',
]
/** What may follow one piece, each with a number that describes it. */
const AFTER_ONE = [
  '',
  ' of my 12-page contract',
  ' for 12 people',
  ' on 4 A100s',
  ' of 5,000 rows',
  ' for 30 minutes',
  ' in 3 colours',
]

describe('a thing sold by the piece, over phrasings made from a small grammar', () => {
  const pick = seeded(332)
  const made = Array.from({ length: 2000 }, () => {
    const [one, many] = pick(THINGS)
    const tail = `${pick(DEADLINES)}${pick(PRICES)}`
    return {
      one,
      many,
      count: pick(PIECE_COUNTS),
      prefix: pick(PREFIXES),
      tail,
    }
  })

  it('always passes a plain count of pieces', () => {
    const passed = made.filter(
      (m) =>
        verdict(
          `${m.prefix}${m.count} ${m.many}${pick(AFTER_MANY)}${m.tail}`,
          m.one,
          null,
          m.count,
        ) === 'pass',
    )
    expect(passed).toHaveLength(2000)
  })

  it('always passes one piece led by "a", whatever number describes it', () => {
    const passed = made.filter(
      (m) => verdict(`${m.prefix}a ${m.one}${pick(AFTER_ONE)}${m.tail}`, m.one, null, 1) === 'pass',
    )
    expect(passed).toHaveLength(2000)
  })

  it('still refuses a quantity that is none of the counts', () => {
    const refused = made.filter(
      (m) =>
        verdict(`${m.prefix}${m.count} ${m.many}${m.tail}`, m.one, null, m.count + 1) !== 'pass',
    )
    expect(refused).toHaveLength(2000)
  })
})

describe('what a refusal says', () => {
  const detail = (words: string, what: string, quantity: number, item: string | null = null) => {
    const read = readAskedQuantity({ what, quantity }, words, soldBy(item))
    if (!('problem' in read)) throw new Error(`${words} passed`)
    return read.problem.detail
  }

  it('says how to restate one piece a determiner no longer leads, and the restated words pass', () => {
    const said = detail('a security audit of 2 contracts', 'audit', 1)
    expect(said).toContain('Ask your person how many they want')
    expect(said).toContain('such as 1 audit, and give that count as quantity')
    expect(verdict('1 audit', 'audit', null, 1)).toBe('pass')
    expect(detail('My boss wants 5 logos', 'logo design', 1)).toContain('such as 5 logo designs')
  })

  it("names the offer and the unit for the founder's run, and the total to state", () => {
    const said = detail(SENTENCE, 'H100', 8, 'Test H100 hour')
    expect(said).toMatch(
      /^The best fit, "Test H100 hour", is sold by the hour, and what names no unit of time, so name it in what, as "H100 hour", and count quantity in it\./,
    )
    expect(said).toContain(
      "State the total in the seller's unit in asked_in_words, such as 192 H100 hours (8 H100s for 24 hours), and give that total as quantity, or ask your person how long they want it for.",
    )
    expect(said).toMatch(/Nothing was booked or sent\.$/)
  })

  it('says the total 8 H100s for 24 hours come to', () => {
    expect(detail(SENTENCE, 'H100 hour', 8)).toContain(
      'such as 192 H100 hours (8 H100s for 24 hours)',
    )
    expect(detail(SENTENCE, 'hourly H100', 8)).toContain(
      'such as 192 H100 hours (8 H100s for 24 hours)',
    )
    expect(detail(SENTENCE, 'H100 per hour', 8)).toContain(
      'such as 192 H100 hours (8 H100s for 24 hours)',
    )
    expect(detail('an H100 for 24 hours', 'H100 hour', 192)).toContain(
      'such as 24 H100 hours (1 H100 for 24 hours)',
    )
  })

  it("never suggests a count times a length for a count the words gave in the seller's unit", () => {
    const said = detail('48 GPU hours over 2 days', 'GPU hour', 96)
    expect(said).not.toContain('2304')
    expect(said).toMatch(
      /^Your person's words state 48 GPU hours, and quantity 96 isn't that total\./,
    )
    expect(said).toContain('such as 48 GPU hours if that is all they want, and give that total')
    // A stated total with no count is what the person counted, and a length beside it stands for none.
    expect(verdict('48 GPU hours over 3 days', 'GPU hour', null, 48)).toBe('pass')
    expect(detail('48 GPU hours over 3 days', 'GPU hour', 72)).toContain('such as 48 GPU hours if')
    expect(detail('8 GPU hours a day for 3 days', 'GPU hour', 24)).toContain(
      'such as 8 GPU hours if that is all they want',
    )
    expect(detail('48 GPU hours', 'GPU hour', 2)).toContain('such as 48 GPU hours, and give')
    expect(detail('48 GPU hours over 2 days', 'GPU', 2, 'Test GPU hour')).toContain(
      'such as 48 GPU hours if',
    )
  })

  it('asks how long for a count with no length', () => {
    expect(detail('8 H100s by Friday', 'H100 hour', 8)).toMatch(
      /^Your person's words name 8 and no length of time this check can read, so quantity 8 of "H100 hour" can't be told from them\. Ask your person how long they want it for, then/,
    )
  })

  it('asks for hours or days when the words give a month against an hour', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 5760 }, '8 H100s for a month')
    if (!('problem' in read)) throw new Error('expected a problem')
    expect(read.problem.code).toBe('want.length_unclear')
    expect(read.problem.detail).toContain('a month, which is no fixed number of hours')
    expect(read.problem.detail).toContain('Ask your person how long they mean in hours, then')
    // The example comes from none of the words' numbers, since a month can't be counted in hours.
    expect(read.problem.detail).toContain('such as 20 H100 hours if they mean 2 H100s for 10 hours')
  })

  it('asks for the count outright for a thing sold by the piece, with no word of hours', () => {
    const said = detail('3 translations of my contract', 'translation', 1)
    expect(said).toBe(
      "Your person's words name 3, and quantity 1 is none of them. Ask your person how many they want, or state the count outright in asked_in_words, such as 3 translations, and give that count as quantity. Nothing was booked or sent.",
    )
    expect(said).not.toMatch(/hour/)
    // The example is built from what, with the count the words give of it when they give one.
    expect(detail('3 embedding jobs', 'embedding job', 1)).toContain('such as 3 embedding jobs,')
    expect(detail('embed 3 files', 'embedding job', 2)).toContain('such as 1 embedding job,')
    expect(detail('a 90-minute workshop for 12 people', 'workshop', 90)).toContain(
      'such as 1 workshop,',
    )
  })

  it('asks how many, and suggests no length alone, for words that give no count', () => {
    for (const words of [
      'a few H100s for 24 hours',
      'both H100s for 24 hours',
      'H100s for 24 hours',
    ]) {
      const said = detail(words, 'H100 hour', 24)
      expect(said, words).toMatch(/don't say how many/)
      expect(said, words).toContain('Ask your person how many they want, then')
      expect(said, words).toContain('such as 48 H100 hours if they mean 2 H100s for 24 hours')
      expect(said, words).not.toMatch(/such as 24 H100 hours|ask your person how long/i)
    }
  })

  it('counts a size in the unit the thing is sold by, and never suggests the months alone', () => {
    const said = detail('500 GB of storage for 6 months', 'GB month', 6)
    expect(said).toContain('such as 3000 GB months (500 GB for 6 months)')
    expect(said).not.toContain('6 GB months')
    expect(
      detail('500 GB of storage for 6 months', 'storage', 6, 'Test storage GB-month'),
    ).toContain('as "storage GB month"')
  })

  it('builds an example from none of the words numbers where its lengths do not combine', () => {
    const said = detail('8 H100s for 2 hours a day for 5 days', 'H100 hour', 8)
    expect(said).toContain('such as 30 H100 hours if they mean 3 H100s for 10 hours')
    expect(said).not.toContain('192')
    expect(detail('8 H100s for 1 day and 12 hours', 'H100 hour', 8)).toContain(
      'such as 288 H100 hours (8 H100s for 36 hours)',
    )
  })

  it('asks how many for one piece of several, with the count of what the words give', () => {
    for (const [words, what, says] of [
      ['transcribe 5 interviews', 'transcription', 'such as 1 transcription,'],
      ['translate 2 contracts', 'translation', 'such as 1 translation,'],
      ['review 3 PRs', 'code review', 'such as 1 code review,'],
      ['write 5 blog posts', 'article', 'such as 1 article,'],
      ['4 nodes of H100s', 'H100 node', 'such as 4 H100 nodes,'],
    ] as const) {
      const said = detail(words, what, 1)
      expect(said, words).toContain('Ask your person how many they want')
      expect(said, words).toContain(says)
    }
  })

  it('says the product of nested counts in its example', () => {
    expect(detail('a pair of nodes with 8 H100s each for 24 hours', 'H100 hour', 192)).toContain(
      'such as 384 H100 hours (16 H100s for 24 hours)',
    )
  })

  it('carries the problem in the error thrown where the fits are read', () => {
    const read = readAskedQuantity({ what: 'H100 hour', quantity: 8 }, SENTENCE)
    if (!('problem' in read)) throw new Error('expected a problem')
    const error = new WantWordsRefused(read.problem)
    expect(error.message).toBe(read.problem.detail)
    expect(error.problem.code).toBe('want.quantity_unaccounted')
  })
})

describe('how a quantity splits', () => {
  it('splits only by one count the words gave times one length', () => {
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, SENTENCE)).toEqual({
      split: { count: 8, length: 24, unit: 'hour' },
    })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 24 }, 'an H100 for 24 hours')).toEqual({
      split: null,
    })
    expect(
      readAskedQuantity(
        { what: 'H100 hour', quantity: 80 },
        '8 H100s for 2 hours a day for 5 days',
      ),
    ).toEqual({ split: null })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 100 }, '100 H100 hours')).toEqual({
      split: null,
    })
  })

  it("splits by no count the words didn't give", () => {
    const words = '8 H100s for 24 hours, 2 runs'
    // 16 × 24 is how 384 comes out, and the words say no 16.
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 384 }, words)).toEqual({ split: null })
    expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, words)).toEqual({
      split: { count: 8, length: 24, unit: 'hour' },
    })
  })

  it('splits a stated total when the words also give the one count and one length behind it', () => {
    for (const words of [
      '192 H100 hours (8 H100s for 24 hours) by Friday, no more than $400',
      '8 H100s for 24 hours (192 H100 hours) by Friday, no more than $400',
      '192 H100 hours, 8 H100s for a day',
    ]) {
      expect(readAskedQuantity({ what: 'H100 hour', quantity: 192 }, words), words).toEqual({
        split: { count: 8, length: 24, unit: 'hour' },
      })
    }
  })

  it('leaves a stated total whole when the words give no one count and length that make it', () => {
    const whole: [words: string, what: string, quantity: number][] = [
      ['48 GPU hours over 3 days', 'GPU hour', 48],
      ['192 H100 hours', 'H100 hour', 192],
      ['192 H100 hours on 8 H100s', 'H100 hour', 192],
      ['192 H100 hours, 8 H100s for 12 hours', 'H100 hour', 192],
      ['192 H100 hours, 8 H100s for 24 hours, 2 runs', 'H100 hour', 192],
      ['192 H100 hours, 2 nodes of 4 H100s for 24 hours', 'H100 hour', 192],
      ['80 H100 hours, 8 H100s for 2 hours a day for 5 days', 'H100 hour', 80],
      ['24 H100 hours, an H100 for 24 hours', 'H100 hour', 24],
      ['192 H100 hours, 8 to 10 H100s for 24 hours', 'H100 hour', 192],
      ['5,760 H100 hours, 8 H100s for a month', 'H100 hour', 5760],
    ]
    for (const [words, what, quantity] of whole) {
      expect(readAskedQuantity({ what, quantity }, words), words).toEqual({ split: null })
    }
  })

  it('passes and refuses the quantities it did before a stated total was split', () => {
    // Every quantity up to 400 that each wording passed when a stated total never split.
    const before: [words: string, passes: number[]][] = [
      ['192 H100 hours (8 H100s for 24 hours)', [192]],
      ['8 H100s for 24 hours (192 H100 hours) by Friday, no more than $400', [192]],
      ['192 H100 hours, 8 H100s for 12 hours', [96, 192]],
      ['192 H100 hours, 8 H100s for 24 hours, 2 runs', [48, 192, 384]],
      ['192 H100 hours on 8 H100s', [192]],
      ['48 H100 hours over 3 days', [48]],
    ]
    for (const [words, passes] of before) {
      const now = Array.from({ length: 400 }, (_, i) => i + 1).filter(
        (quantity) => verdict(words, 'H100 hour', null, quantity) === 'pass',
      )
      expect(now, words).toEqual(passes)
    }
    expect(verdict('192 H100 hours (8 H100s for 24 hours)', 'H100 hour', null, 8)).toBe(
      'want.quantity_unaccounted',
    )
  })
})
