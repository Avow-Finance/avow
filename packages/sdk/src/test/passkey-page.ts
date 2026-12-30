import {
  type Approval,
  EXPIRING_NONCE_KEY,
  lockTerms,
  MESSAGE_VERSIONS,
  PASSKEY_FUNDING_KEY,
  passkeyReserveProblem,
  type Signed,
} from '@avow-finance/spec'
import { SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import { type Address, zeroAddress } from 'viem'
import { reserveCalls } from '../lock.js'
import { passkeyBookingCheck } from '../passkey-reserve.js'
import type { AskedChain, askingFolder } from './asked-order.js'
import { domain, TOKEN } from './sandbox-business.js'

const now = () => BigInt(Math.floor(Date.now() / 1000))

/**
 * The page a person approves a booking on and the part of Avow behind it, as far as the spec and the
 * SDK say what each does: Avow answers with its approval for the account's root key, the page holds
 * that to the booking it shows, the root key signs the reserve's two calls, and Avow checks the
 * transaction before it counts. The API and the console have code and tests of their own.
 */
export async function approveOnPage(
  w: Awaited<ReturnType<typeof askingFolder>>,
  chain: AskedChain,
) {
  const request = w.request()
  const { terms } = request.terms
  const seller = chain.profile as { account: Address; signingKey: Address; payee: Address }
  const supplier = {
    account: seller.account,
    signingKey: seller.signingKey,
    payee: seller.payee,
  }
  const message: Approval = {
    commitmentId: request.terms.commitmentId,
    token: TOKEN,
    ...lockTerms(terms, 6),
    supplier: supplier.account,
    supplierSigner: supplier.signingKey,
    payee: supplier.payee,
    termsHash: request.terms.termsHash,
    mandateHash: request.basis.mandate,
    capPerCommitment: w.item.mandate.message.capPerCommitment,
    capOpenReserves: w.item.mandate.message.capOpenReserves,
    fundingKey: PASSKEY_FUNDING_KEY,
    nonce: 7n,
    expiry: now() + 120n,
  }
  const reserve: Signed<Approval> = {
    type: 'Approval',
    schemaVersion: MESSAGE_VERSIONS.Approval,
    chainId: domain.chainId,
    lock: domain.verifyingContract,
    message,
    // The lock checks Avow's signature, and nothing here does.
    signature: `0x${'5a'.repeat(65)}`,
  }
  const goodUntil = now() + 40n
  const problem = passkeyReserveProblem(message, request.terms, {
    mandateHash: request.basis.mandate,
    supplier,
    token: { token: TOKEN, decimals: 6 },
    goodUntil,
  })
  if (problem !== null) throw new Error(problem)
  const tx = TxEnvelopeTempo.from({
    chainId: domain.chainId,
    calls: reserveCalls(reserve, domain),
    nonce: 0n,
    gas: 5_000_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    feeToken: TOKEN,
    nonceKey: EXPIRING_NONCE_KEY,
    validBefore: Number(goodUntil),
  } as never)
  const signature = await w.root.sign({ hash: TxEnvelopeTempo.getSignPayload(tx) })
  const checked = passkeyBookingCheck(
    {
      transaction: TxEnvelopeTempo.serialize(tx, {
        signature: SignatureEnvelope.deserialize(signature),
      }),
    },
    { reserve, account: w.root.address, domain, now: now() },
  )
  if (!checked.ok) throw new Error(checked.detail)
  if (message.fundingKey !== zeroAddress) throw new Error('an agent could fund it')
  w.passkeySends('executing', checked.transaction)
  return {
    transaction: checked.transaction,
    /** The transaction reaches the lock, and Avow reads the reserve there. */
    lands: () => w.passkeySends('active', checked.transaction),
  }
}
