import { describe, expect, it } from 'vitest'
import {
  isPlainText,
  markedUnplain,
  quotedText,
  shownJson,
  shownText,
  unplainMarks,
} from './text.js'

/** The invisible characters a format-character rule catches, and those beside it no rule did. */
const UNSEEN = [
  0x600, 0x605, 0x6dd, 0x70f, 0x8e2, 0x110bd, 0x13430, 0x1343f, 0x1bca0, 0x1bca3, 0x1d173, 0x1d17a,
  0x34f, 0xfe00, 0xfe0f, 0xe0100, 0xe01ef,
]

const hex = (c: number) => `U+${c.toString(16).toUpperCase().padStart(4, '0')}`

describe('characters that show nothing', () => {
  it('keeps text holding any format character, variation selector or grapheme joiner from being plain', () => {
    for (const c of UNSEEN) {
      const text = `North${String.fromCodePoint(c)}wind`
      expect(isPlainText(text, 120), hex(c)).toBe(false)
      expect(unplainMarks(text), hex(c)).toEqual([{ at: 6, codePoint: c, kind: 'unseen' }])
      expect(markedUnplain(text), hex(c)).toBe(`North[${hex(c)}]wind`)
    }
  })

  it('marks U+FE0F after anything but a pictograph, where it only hides', () => {
    expect(isPlainText('North\ufe0fwind', 120)).toBe(false)
    expect(isPlainText('\u2764\ufe0f', 120)).toBe(true)
    expect(isPlainText('\u2764\ufe0e', 120)).toBe(false)
  })

  it('still takes letters, digits, punctuation and emoji that show', () => {
    for (const text of [
      'Northwind Labs',
      'Société Générale',
      '北風 研究所',
      "O'Brien & Sons",
      'Zebra 🦓',
      'Love \u2764\ufe0f Labs',
    ]) {
      expect(isPlainText(text, 120), text).toBe(true)
    }
  })
})

describe("someone else's words in an answer a chat may render", () => {
  it('leaves an ordinary name as it was written', () => {
    for (const name of [
      'Acme (Japan)',
      'A_B Labs',
      'gpt_4_mini runs',
      'Smith & Co.',
      '北風 研究所（東京）',
      'Booking.com',
      'Node.js training, 24:7 [spot]',
      'AT&T, R&D and more',
      'Under <8 hours!',
      "O'Brien #1",
      'Love \u2764\ufe0f Labs',
    ]) {
      expect(shownText(name), name).toBe(name)
      expect(quotedText(name), name).toBe(`"${name}"`)
    }
  })

  it('writes JSON that reads back the same with nothing live in it', () => {
    const value = {
      name: '[a](b) *c* ~~d~~ `e` &quot; <b> //f.example/g _h_ i@j.example k\\l',
      count: 2,
    }
    const shown = shownJson(value)
    expect(JSON.parse(shown)).toEqual(value)
    expect(shown).not.toMatch(/\]\(|[*~`]|&quot;|<b|\/\/|@/)
    expect(shownJson({ name: 'Acme (Japan)' })).toBe('{"name":"Acme (Japan)"}')
  })

  it('leaves nothing live: no link, address, tag, code span or styling', () => {
    for (const [wrote, shown] of [
      ['[a](b)', '[a][U+0028]b)'],
      ['![a](b)', '[U+0021][a][U+0028]b)'],
      ['[a]: b', '[a][U+003A] b'],
      ['<b>a', '[U+003C]b>a'],
      ['`a', '[U+0060]a'],
      ['http://a.example', 'http:[U+002F]/a.example'],
      ['//a.example', '[U+002F]/a.example'],
      ['www.a.example', 'www[U+002E]a.example'],
      ['a.example/b', 'a[U+002E]example/b'],
      ['a@b.example', 'a[U+0040]b.example'],
      ['a@b_c.example', 'a[U+0040]b_c.example'],
      ['**a**', '[U+002A][U+002A]a[U+002A][U+002A]'],
      ['~~a~~', '[U+007E][U+007E]a[U+007E][U+007E]'],
      ['_a_', '[U+005F]a[U+005F]'],
      // One alone counts too, since its pair can stand in other words of the same answer.
      ['a*b', 'a[U+002A]b'],
      ['a~~b', 'a[U+007E][U+007E]b'],
      ['a _b', 'a [U+005F]b'],
      ['a&quot;b', 'a[U+0026]quot;b'],
      ['a&#34;b', 'a[U+0026]#34;b'],
      ['a&#x22;b', 'a[U+0026]#x22;b'],
      ['a\\b', 'a[U+005C]b'],
      // A marker's own bracket never becomes a link's words.
      ['`(a)', '[U+0060][U+0028]a)'],
      ['\u202e((a)', '[U+202E][U+0028][U+0028]a)'],
      ['a\nb', 'a[U+000A]b'],
    ] as const) {
      expect(shownText(wrote), wrote).toBe(shown)
      expect(shownText(wrote)).not.toContain('\\')
    }
  })
})
