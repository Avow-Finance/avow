import { dollars } from '@avow-finance/spec'
import { describe, expect, it } from 'vitest'
import { type BookedHead, bookedHeadFacts, bookedHeadLines } from './booked-report.js'

const TINDERBROOK = `sandbox-${'b2'.repeat(20)}`
const head: BookedHead = {
  reserved: dollars(192),
  seller: 'Tinderbrook Compute (test business)',
  acceptance: 'awaited',
  receipt: 'https://try.testnet.avow.finance/#receipt=x',
  stop: 'https://testnet.avow.finance/#agent-0x0000000000000000000000000000000000000a6e',
  authorized: {
    perCommitment: dollars(200),
    atOnce: dollars(200),
    suppliers: [TINDERBROOK],
    // Sat 16 Jan 2027, 9:00 am UTC.
    until: 1_800_090_000n,
  },
}
describe("the lines a booking's report opens with", () => {
  it('says where it stands, then the two links and what each is for', () => {
    expect(bookedHeadLines(head)).toEqual([
      '$192 reserved with Tinderbrook Compute (test business), awaiting supplier acceptance.',
      'Receipt: https://try.testnet.avow.finance/#receipt=x Anyone with the link can open it. It leaves out the price, though the charge limits it shows can reveal it.',
      "Stop new commitments: https://testnet.avow.finance/#agent-0x0000000000000000000000000000000000000a6e Only your person can, with the business's passkey, and it undoes no booking.",
    ])
  })

  it('says booked only once the seller accepted', () => {
    const lead = (acceptance: BookedHead['acceptance']) =>
      bookedHeadLines({ ...head, acceptance })[0]
    expect(lead('accepted')).toMatch(/^Booked with /)
    expect(lead('awaited')).not.toMatch(/booked/i)
    expect(lead('missed')).not.toMatch(/booked/i)
  })

  it("leaves the mandate's limits to its facts", () => {
    expect(bookedHeadLines(head).join(' ')).not.toMatch(/at once|\$200|16 Jan/)
    expect(bookedHeadFacts(head).authorized).toEqual({
      perCommitment: 200,
      atOnce: 200,
      suppliers: [TINDERBROOK],
      until: 1_800_090_000,
    })
  })
})
