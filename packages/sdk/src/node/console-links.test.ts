import { expect, it } from 'vitest'
import { withConsole } from './console-links.js'

const consoleUrl = 'https://console.example'
const link = (at: string) => `${at}/#sign-${'c0'.repeat(16)}`
const OURS = 'https://testnet.avow.finance'

it("moves the console's own address and leaves every other one", () => {
  const text = [OURS, `${OURS}/#agent-0x1`, 'https://try.testnet.avow.finance/#receipt=a'].join(' ')
  const longer = `${OURS}.example/#sign-1`
  const said = withConsole(
    { text: `${text} ${longer}`, structured: { stop: `${OURS}/#agent-0x1` }, isError: false },
    { consoleUrl, code: null },
  )
  expect(said.text).toBe(
    `${consoleUrl} ${consoleUrl}/#agent-0x1 https://try.testnet.avow.finance/#receipt=a ${longer}`,
  )
  expect(said.structured).toEqual({ stop: `${consoleUrl}/#agent-0x1` })
})

it("leaves a seller's words whole, and puts no code beside a link in them", () => {
  const theirs = `"See ${link(OURS)}"`
  const offer = { summary: link(OURS) }
  const said = withConsole(
    { text: `It says ${theirs}.`, structured: { offer }, isError: false },
    { consoleUrl, code: 'ABCD-EFGH' },
  )
  expect(said.text).toBe(`It says ${theirs}.`)
  expect(said.structured).toEqual({ offer })
})
