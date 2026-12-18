import { moderatoClient, trustedFactoryAddresses } from '@avow-finance/sdk'
import { decodeCommitmentReference, describeReason, formatUsd } from '@avow-finance/spec'
import { findCommitment, tempoChainReader } from '@avow-finance/verifier'
import { isAddress, isAddressEqual } from 'viem'

// node dist/check-before-you-deliver/main.js "<link>" <your payout address>
const [link, payee] = process.argv.slice(2)
if (!link || !payee || !isAddress(payee)) {
  throw new Error('Give the #verify= link the buyer shared, then your payout address.')
}

// The link carries where the reserve sits and the terms hash. Everything else is read from the lock.
const reference = decodeCommitmentReference(link.slice(link.indexOf('#verify=') + 8).trim())
if (!reference.ok) throw new Error(`The link doesn't read (${reference.reason}).`)

// Only a lock one of the factories this SDK trusts made counts, and Avow is never asked.
const factory = trustedFactoryAddresses(reference.value.chainId)
if (factory.length === 0) throw new Error('The link names a chain this SDK trusts no factory on.')
const chain = tempoChainReader(moderatoClient(), { factory, chainId: reference.value.chainId })
const found = await findCommitment(reference.value, chain)

if (!found.ok) {
  console.log(
    `The chain doesn't back this commitment (${found.reason}). ${describeReason(found.reason)}.`,
  )
  process.exit(1)
}
const { held, info } = found
const when = (unix: bigint) => new Date(Number(unix) * 1000).toISOString()
console.log(
  `It stands ${held.state}, in a lock Avow's factory made for business account ${info.account}.`,
)
console.log(`The lock holds ${formatUsd(held.held)} of a ${formatUsd(held.amount)} reserve.`)
console.log(
  `Free cancellation ends ${when(held.freeCancelBy)}, and the reserve releases ${when(held.releaseDate)}.`,
)
if (isAddressEqual(held.payee, payee)) {
  console.log(`It pays ${held.payee}, the address you gave.`)
} else {
  console.log(`It pays ${held.payee}, which isn't the address you gave, so it isn't to you.`)
  process.exitCode = 1
}
