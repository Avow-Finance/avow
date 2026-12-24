import { readFileSync } from 'node:fs'
import { keccak256, toHex } from 'viem'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { reasonCodeJson } from './session-fields.js'
import { WANT_LINKS_MAX, WANT_OPTIONS_MAX, wantLinkJson, wantReportJson } from './want-report.js'

/**
 * The form of a want's report, with reports taken and refused, in `vectors/want-report-v1.json`.
 * `scripts/write-want-report-vectors.mjs` wrote them. Avow's API keeps a copy of the file and is
 * held to it by the same hash, so a change to the form needs new vectors in both places.
 */
describe('pinned want report vectors', () => {
  const bytes = readFileSync(new URL('../vectors/want-report-v1.json', import.meta.url))
  const file = JSON.parse(bytes.toString('utf8')) as {
    optionsMax: number
    linksMax: number
    reportForm: unknown
    linkForm: unknown
    takes: { name: string; report: unknown }[]
    refuses: { name: string; report: unknown }[]
  }
  // Through JSON, so a field left undefined reads as the file has it, which is not at all.
  const form = (schema: z.ZodType) =>
    JSON.parse(
      JSON.stringify(
        z.toJSONSchema(schema, {
          io: 'input',
          unrepresentable: 'any',
          // Reason codes are added all the time, so the file says only where one goes.
          override: ({ zodSchema, jsonSchema }) => {
            if (Object.is(zodSchema, reasonCodeJson)) jsonSchema.enum = ['any reason code']
          },
        }),
      ),
    )
  const takes = (report: unknown) => wantReportJson.safeParse(report).success

  it('stay byte for byte as version 1 has them', () => {
    expect(keccak256(toHex(bytes))).toBe(
      '0x7fbaac1bcee214895b9c572aa29760ae91b57159356c9e9e1c7aea2dc5c043df',
    )
  })

  it('hold the form this copy reads, field for field', () => {
    expect(form(wantReportJson)).toEqual(file.reportForm)
    expect(form(wantLinkJson)).toEqual(file.linkForm)
    expect([WANT_OPTIONS_MAX, WANT_LINKS_MAX]).toEqual([file.optionsMax, file.linksMax])
  })

  it('are taken and refused as the file says', () => {
    expect(file.takes.filter((v) => !takes(v.report)).map((v) => v.name)).toEqual([])
    expect(file.refuses.filter((v) => takes(v.report)).map((v) => v.name)).toEqual([])
    expect([file.takes.length, file.refuses.length]).toEqual([5, 13])
  })
})
