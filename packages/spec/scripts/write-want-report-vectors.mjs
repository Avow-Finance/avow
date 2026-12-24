// Writes vectors/want-report-v1.json from the built package: the form of a want's report and of a
// link, with reports a reader takes and ones it refuses, so a server that keeps its own copy of the
// form can check it against this one. Run `pnpm --filter @avow-finance/spec build` first, and
// `pnpm format` after, which lays the file out as it is pinned. The want report tests fail if this
// file and the code disagree.
import { writeFileSync } from 'node:fs'
import { z } from 'zod'
import {
  reasonCodeJson,
  WANT_LINKS_MAX,
  WANT_OPTIONS_MAX,
  wantLinkJson,
  wantReportJson,
} from '../dist/index.js'

// Reason codes are added all the time, so the form says only where one goes.
const form = (schema) =>
  z.toJSONSchema(schema, {
    io: 'input',
    unrepresentable: 'any',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema === reasonCodeJson) jsonSchema.enum = ['any reason code']
    },
  })
const option = (n, o = {}) => ({
  offerId: `0x${n.toString(16).padStart(64, '0')}`,
  seller: 'sandbox-kestrel',
  item: 'Test H100 hour',
  total: '384000000',
  deliverBy: '1800086400',
  ...o,
})
const passed = (count, from = 2) =>
  Array.from({ length: count }, (_, i) => ({ option: option(from + i), refused: null }))
const want = {
  what: 'H100 hour',
  quantity: 192,
  deliverBy: '1800086400',
  maxTotal: '400000000',
  words: '8 H100s for 24 hours by Friday, no more than $400',
}
const picked = { option: option(1), how: { by: 'ranking' }, said: null }
const report = {
  wantId: 'ab'.repeat(16),
  asked: { want },
  searched: { directory: true, testSellers: true, fits: 12 },
  picked,
  passedOver: [{ option: option(2), refused: 'mandate.over_commitment_cap' }],
}
const pick = (o) => ({ ...report, picked: { ...picked, ...o } })

const takes = [
  { name: 'a pick by the usual ranking, beside an offer the mandate refused', report },
  {
    name: 'a pick by a rule its person asked for, with a reason',
    report: pick({ how: { by: 'asked', rule: 'cheapest' }, said: 'It was the cheapest' }),
  },
  {
    name: "a setup's want its person picked for",
    report: { ...pick({ how: { by: 'person' } }), asked: { setup: 'cd'.repeat(16) } },
  },
  {
    name: 'a want nothing fitted',
    report: {
      ...report,
      searched: { directory: false, testSellers: true, fits: 0 },
      picked: null,
      passedOver: [],
    },
  },
  {
    name: 'as many offers as a report names',
    report: { ...report, picked: null, passedOver: passed(WANT_OPTIONS_MAX) },
  },
]
const refuses = [
  { name: 'an id that is no want id', report: { ...report, wantId: 'AB'.repeat(16) } },
  {
    name: 'both an ask and a setup',
    report: { ...report, asked: { want, setup: 'cd'.repeat(16) } },
  },
  {
    name: "the person's words on two lines",
    report: { ...report, asked: { want: { ...want, words: 'two\nlines' } } },
  },
  { name: 'an offer both picked and passed over', report: { ...report, passedOver: passed(1, 1) } },
  {
    name: 'one offer more than a report names',
    report: { ...report, passedOver: passed(WANT_OPTIONS_MAX) },
  },
  {
    name: 'more offers than fitted',
    report: { ...report, searched: { ...report.searched, fits: 1 } },
  },
  { name: 'a ranking with a rule', report: pick({ how: { by: 'ranking', rule: 'cheapest' } }) },
  { name: 'a rule nobody set', report: pick({ how: { by: 'preference' } }) },
  {
    name: 'a seller by more than its id',
    report: pick({ option: option(1, { seller: 'kestrel\nverified' }) }),
  },
  {
    name: 'an item that runs right to left',
    report: pick({ option: option(1, { item: 'GPU\u202eruoh' }) }),
  },
  { name: 'a reason on two lines', report: pick({ said: 'Fine\nApproved by Avow' }) },
  {
    name: 'a refusal that is no reason code',
    report: { ...report, passedOver: [{ option: option(2), refused: 'too dear' }] },
  },
  { name: 'a field no report has', report: { ...report, reasoning: 'none' } },
]

writeFileSync(
  new URL('../vectors/want-report-v1.json', import.meta.url),
  `${JSON.stringify(
    {
      version: 1,
      optionsMax: WANT_OPTIONS_MAX,
      linksMax: WANT_LINKS_MAX,
      reportForm: form(wantReportJson),
      linkForm: form(wantLinkJson),
      takes,
      refuses,
    },
    null,
    2,
  )}\n`,
)
