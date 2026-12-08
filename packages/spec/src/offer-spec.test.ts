import { encodeAbiParameters, keccak256 } from 'viem'
import { describe, expect, it } from 'vitest'
import { canonicalJson } from './canonical.js'
import { dollars } from './demo.js'
import {
  canonicalOfferSpec,
  OFFER_SPEC_ENTRIES_MAX,
  OFFER_SPEC_KEY_MAX,
  OFFER_SPEC_VALUE_MAX,
  type OfferSpec,
  offerSpecHash,
  offerSpecJson,
  offerSpecMatches,
  offerSpecProblem,
} from './offer-spec.js'
import {
  agreedVersion,
  offerVersionFields,
  offerVersionId,
  parseServiceOfferVersion,
  type ServiceOfferVersion,
  serviceOfferProblem,
  serviceOfferTerms,
  serviceTermsMatchOffer,
} from './service.js'
import { ARBITER, demoGpuHours, NOW } from './test-helpers.js'
import { toWire } from './wire.js'

const spec: OfferSpec = { gpu: 'H100-80GB', region: 'us-east', tier: 'dedicated', sla: '99.9%' }
const shuffled: OfferSpec = { sla: '99.9%', tier: 'dedicated', region: 'us-east', gpu: 'H100-80GB' }
const plain = demoGpuHours('biz_supplier', dollars(40))
const negotiable: ServiceOfferVersion = {
  ...plain,
  negotiation: { open: ['unitPrice'], leadTime: null },
}
const specified: ServiceOfferVersion = { ...plain, spec }
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(toWire(value)))
const idUnder = (label: string, v: ServiceOfferVersion) =>
  keccak256(
    encodeAbiParameters([{ type: 'string' }, { type: 'string' }], [label, canonicalJson(v)]),
  )

describe("a spec's canonical form", () => {
  it('sorts its keys, so the order it was written in changes neither its bytes nor its hash', () => {
    expect(canonicalOfferSpec(spec)).toBe(
      '{"gpu":"H100-80GB","region":"us-east","sla":"99.9%","tier":"dedicated"}',
    )
    expect(canonicalOfferSpec(shuffled)).toBe(canonicalOfferSpec(spec))
    expect(offerSpecHash(shuffled)).toBe(offerSpecHash(spec))
  })

  it('hashes one way, pinned so a change to the encoding cannot pass unseen', () => {
    expect(offerSpecHash(spec)).toBe(
      keccak256(
        encodeAbiParameters(
          [{ type: 'string' }, { type: 'string' }],
          ['avow:offer-spec/1', canonicalOfferSpec(spec)],
        ),
      ),
    )
    expect(offerSpecHash(spec)).toBe(
      '0x210e7e1636252e6e224d5a5462c373250c24541efea013da014527f067189568',
    )
  })

  it('hashes differently for any other value, key or entry', () => {
    const others: OfferSpec[] = [
      { ...spec, sla: '99.90%' },
      { ...spec, gpu: 'h100-80gb' },
      { ...spec, zone: 'a' },
      { gpu: 'H100-80GB', region: 'us-east', tier: 'dedicated' },
    ]
    for (const other of others) expect(offerSpecHash(other)).not.toBe(offerSpecHash(spec))
  })
})

describe("a spec's bounds", () => {
  it(`takes 1 to ${OFFER_SPEC_ENTRIES_MAX} entries`, () => {
    const many = Object.fromEntries(
      Array.from({ length: OFFER_SPEC_ENTRIES_MAX }, (_, i) => [`k${i}`, 'v']),
    )
    expect(offerSpecProblem(many)).toBeNull()
    expect(offerSpecProblem({ ...many, extra: 'v' })).toMatch(/at most 32/)
    expect(offerSpecProblem({})).toMatch(/at least one/)
  })

  it('takes keys from a safe set of characters, starting with a letter', () => {
    expect(offerSpecProblem({ ['a'.repeat(OFFER_SPEC_KEY_MAX)]: 'v' })).toBeNull()
    expect(offerSpecProblem({ 'gpu.model_v2-x': 'v' })).toBeNull()
    const keys = [
      'a'.repeat(OFFER_SPEC_KEY_MAX + 1),
      'GPU',
      '2gpu',
      '_gpu',
      '__proto__',
      'gpu model',
      'gpu:model',
      'gpü',
      '',
    ]
    for (const key of keys) expect(offerSpecProblem({ [key]: 'v' }), key).toMatch(/key/)
  })

  it('takes values of plain text on one line, of bounded length, and strings only', () => {
    expect(offerSpecProblem({ gpu: 'x'.repeat(OFFER_SPEC_VALUE_MAX) })).toBeNull()
    const values: unknown[] = [
      '',
      'x'.repeat(OFFER_SPEC_VALUE_MAX + 1),
      ' us-east',
      'us-east ',
      'two\nlines',
      'H100 "SXM"',
      'a‮b',
      '\ud800',
      99.9,
      true,
      null,
      ['us-east'],
      { region: 'us-east' },
    ]
    for (const value of values) {
      expect(offerSpecProblem({ gpu: value }), JSON.stringify(value)).toMatch(/value/)
    }
  })

  it('takes a value in composed form only, so text that reads the same has one spelling', () => {
    const composed = 'caf\u00e9'
    const decomposed = 'cafe\u0301'
    expect(offerSpecProblem({ venue: composed })).toBeNull()
    expect(offerSpecProblem({ venue: decomposed })).toMatch(/composed form/)
    expect(offerSpecJson.safeParse({ venue: decomposed }).success).toBe(false)
    expect(() => offerSpecHash({ venue: decomposed })).toThrow(RangeError)
  })

  it('holds only entries a reader of its JSON sees, so none is left out of its hash', () => {
    const hidden = { gpu: 'H100' }
    Object.defineProperty(hidden, 'region', { value: 'us-east', enumerable: false })
    const getter = Object.defineProperty({ gpu: 'H100' }, 'region', {
      get: () => 'us-east',
      enumerable: true,
    })
    const symbol = { gpu: 'H100', [Symbol('region')]: 'us-east' }
    for (const value of [hidden, getter, symbol]) {
      expect(offerSpecProblem(value)).toBe('A spec is a set of keys and values.')
    }
    expect(offerSpecProblem(Object.assign(Object.create(null), { gpu: 'H100' }))).toBeNull()
  })

  it('matches a hash only for a sound spec that hashes to it, and never throws', () => {
    const hash = offerSpecHash(spec)
    expect(offerSpecMatches(shuffled, hash)).toBe(true)
    expect(offerSpecMatches({ ...spec, sla: '99.90%' }, hash)).toBe(false)
    expect(offerSpecMatches(undefined, hash)).toBe(false)
    expect(offerSpecMatches(null, hash)).toBe(false)
    expect(offerSpecMatches({} as OfferSpec, hash)).toBe(false)
    expect(offerSpecMatches({ gpu: 1 } as unknown as OfferSpec, hash)).toBe(false)
  })

  it('is a plain object, and never throws', () => {
    for (const value of [null, undefined, 'spec', 7, ['gpu'], new Map([['gpu', 'H100']])]) {
      expect(offerSpecProblem(value)).not.toBeNull()
    }
    expect(() => canonicalOfferSpec({} as OfferSpec)).toThrow(RangeError)
  })

  it('reads from JSON only in its bounded form, refusing a key a copy would drop', () => {
    expect(offerSpecJson.safeParse(spec)).toEqual({ success: true, data: spec })
    expect(offerSpecJson.safeParse(JSON.parse('{"__proto__":"x","gpu":"a"}')).success).toBe(false)
    expect(offerSpecJson.safeParse({ gpu: 1 }).success).toBe(false)
    expect(offerSpecJson.safeParse({}).success).toBe(false)
  })
})

describe('an offer version that carries a spec', () => {
  it('leaves the ids of versions without one exactly as they were', () => {
    // The ids these versions had before an offer could carry a spec.
    expect(offerVersionId(plain)).toBe(
      '0x5365058825d7b8a348bcca4826aa4650cad8b2a21794df6cc040f10293b33062',
    )
    expect(offerVersionId(negotiable)).toBe(
      '0x0997a510e1ae41b6b1308a54c08dd01cefb9bc097b838639d4c4e8c83ac7502e',
    )
    expect(offerVersionId(plain)).toBe(idUnder('avow:offer:service/1', plain))
    expect(offerVersionId(negotiable)).toBe(idUnder('avow:offer:service/2', negotiable))
    expect(offerVersionFields({ ...plain, spec: undefined })).toEqual(plain)
    expect('spec' in offerVersionFields(plain)).toBe(false)
  })

  it('hashes under service/3, with or without bargaining, and its canonical JSON tells them apart', () => {
    const both: ServiceOfferVersion = { ...negotiable, spec }
    expect(offerVersionId(specified)).toBe(idUnder('avow:offer:service/3', specified))
    expect(offerVersionId(both)).toBe(idUnder('avow:offer:service/3', both))
    const ids = new Set([plain, negotiable, specified, both].map(offerVersionId))
    expect(ids.size).toBe(4)
    expect(offerVersionId({ ...plain, spec: shuffled })).toBe(offerVersionId(specified))
    expect(offerVersionId({ ...plain, spec: { ...spec, sla: '99.90%' } })).not.toBe(
      offerVersionId(specified),
    )
  })

  it('refuses a spec out of bounds, in words for the supplier, and gives it no id', () => {
    expect(serviceOfferProblem(specified)).toBeNull()
    const bad = { ...plain, spec: { GPU: 'H100' } }
    expect(serviceOfferProblem(bad)).toMatch(/key/)
    expect(() => offerVersionId(bad)).toThrow(RangeError)
    expect(serviceOfferProblem({ ...plain, spec: {} })).toMatch(/at least one/)
  })

  it('reads back from JSON with the same id, and refuses an unknown field or a spec out of bounds', () => {
    const parsed = parseServiceOfferVersion(roundTrip(specified))
    expect(parsed).toEqual({ ok: true, value: specified })
    if (parsed.ok) expect(offerVersionId(parsed.value)).toBe(offerVersionId(specified))
    const reordered = parseServiceOfferVersion({ ...roundTrip(plain), spec: shuffled })
    expect(reordered.ok && offerVersionId(reordered.value)).toBe(offerVersionId(specified))
    expect(parseServiceOfferVersion({ ...roundTrip(specified), extra: 1 }).ok).toBe(false)
    expect(parseServiceOfferVersion({ ...roundTrip(plain), spec: { gpu: 80 } }).ok).toBe(false)
    expect(parseServiceOfferVersion({ ...roundTrip(plain), spec: null }).ok).toBe(false)
    expect(parseServiceOfferVersion({ ...roundTrip(plain), spec: {} }).ok).toBe(false)
  })

  it('keeps its spec in the version a negotiated booking is made on', () => {
    const agreed = agreedVersion(
      { ...negotiable, spec },
      { unitPrice: dollars(35), leadTime: 7200n },
    )
    expect(agreed.spec).toEqual(spec)
    expect(agreed.negotiation).toBeUndefined()
    expect(offerVersionId(agreed)).toBe(idUnder('avow:offer:service/3', agreed))
  })

  it('books terms that name its id, which match it and no version without the spec', () => {
    const settlement = { arbiter: ARBITER, day90SupplierShareBps: 5_000 }
    const terms = serviceOfferTerms(specified, 2, NOW, settlement)
    expect(terms.subject.offer).toBe(offerVersionId(specified))
    expect(serviceTermsMatchOffer(terms, specified)).toBe(true)
    expect(serviceTermsMatchOffer(terms, plain)).toBe(false)
  })
})
