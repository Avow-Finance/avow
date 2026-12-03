import { SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import { type Address, encodeFunctionData, type Hex, keccak256 } from 'viem'
import type { PrivateKeyAccount } from 'viem/accounts'
import { Abis } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { keychainV2Hash, wrapKeychainV2 } from './keychain.js'
import { digestCall, rootProofCheck } from './root-proof.js'
import { id, newKey } from './test-helpers.js'

const CHAIN_ID = 42431
const TOKEN: Address = '0x20c0000000000000000000000000000000000001'
const root = newKey()
const access = newKey()
const digest = id('setup approval')
const c = { account: root.address, digest, chainId: CHAIN_ID }
const call = (o: Partial<typeof c> = {}) => digestCall({ ...c, ...o, token: TOKEN })

const authorizeLike = {
  to: '0xaaaaaaaa00000000000000000000000000000000' as Address,
  data: '0x12345678' as Hex,
}

/** A Tempo transaction with these calls, signed by the key, as the account or inside its keychain. */
async function signedTx(
  calls: { to: Address; data: Hex }[],
  o: {
    key?: PrivateKeyAccount
    asAccessKey?: boolean
    chainId?: number
    feePayer?: boolean
    feeToken?: Address | null
  } = {},
): Promise<Hex> {
  const tx = TxEnvelopeTempo.from({
    chainId: o.chainId ?? CHAIN_ID,
    calls,
    nonce: 0n,
    gas: 5_000_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    ...(o.feeToken === null ? {} : { feeToken: o.feeToken ?? TOKEN }),
    ...(o.feePayer ? { feePayerSignature: null } : {}),
  })
  const key = o.key ?? root
  if (o.asAccessKey) {
    const payload = TxEnvelopeTempo.getSignPayload(tx, { from: root.address })
    const inner = await key.sign({ hash: payload })
    const signature = SignatureEnvelope.deserialize(wrapKeychainV2(root.address, inner))
    return TxEnvelopeTempo.serialize(tx, { signature })
  }
  const signature = SignatureEnvelope.from(
    await key.sign({ hash: TxEnvelopeTempo.getSignPayload(tx) }),
  )
  return TxEnvelopeTempo.serialize(tx, { signature })
}

describe("a root key's proof", () => {
  it("takes the root key's own signature over the digest", async () => {
    const signature = await root.sign({ hash: digest })
    expect(rootProofCheck({ kind: 'signature', signature }, c)).toEqual({
      ok: true,
      transaction: null,
    })
  })

  it("refuses an access key's signature, inside the keychain or bare, and one over another digest", async () => {
    const enveloped = wrapKeychainV2(
      root.address,
      await access.sign({ hash: keychainV2Hash(digest, root.address) }),
    )
    expect(rootProofCheck({ kind: 'signature', signature: enveloped }, c).ok).toBe(false)
    const bare = await access.sign({ hash: digest })
    expect(rootProofCheck({ kind: 'signature', signature: bare }, c).ok).toBe(false)
    const other = await root.sign({ hash: id('another purpose') })
    expect(rootProofCheck({ kind: 'signature', signature: other }, c).ok).toBe(false)
  })

  it('takes a transaction the root key signed that carries the digest in its one digest call', async () => {
    const transaction = await signedTx([authorizeLike, call()])
    expect(rootProofCheck({ kind: 'transaction', transaction }, c)).toEqual({
      ok: true,
      transaction: keccak256(transaction),
    })
  })

  it("refuses a transaction an access key signed for the account, as the lock's root check does", async () => {
    const transaction = await signedTx([call()], { key: access, asAccessKey: true })
    expect(rootProofCheck({ kind: 'transaction', transaction }, c)).toMatchObject({ ok: false })
  })

  it('refuses a transaction another key signed, or one for another chain', async () => {
    const other = await signedTx([call({ account: access.address })], { key: access })
    expect(rootProofCheck({ kind: 'transaction', transaction: other }, c).ok).toBe(false)
    const elsewhere = await signedTx([call()], { chainId: CHAIN_ID + 1 })
    expect(rootProofCheck({ kind: 'transaction', transaction: elsewhere }, c).ok).toBe(false)
  })

  it('refuses a transaction whose digest is another, or that carries two digest calls', async () => {
    const another = await signedTx([call({ digest: id('another purpose') })])
    expect(rootProofCheck({ kind: 'transaction', transaction: another }, c).ok).toBe(false)
    const two = await signedTx([call(), call({ digest: id('second') })])
    expect(rootProofCheck({ kind: 'transaction', transaction: two }, c).ok).toBe(false)
    const none = await signedTx([authorizeLike])
    expect(rootProofCheck({ kind: 'transaction', transaction: none }, c).ok).toBe(false)
  })

  it('refuses a digest call that moves money or sends it anywhere but the account', async () => {
    const paying = {
      to: TOKEN,
      data: encodeFunctionData({
        abi: Abis.tip20,
        functionName: 'transferWithMemo',
        args: [root.address, 1n, digest],
      }),
    }
    expect(
      rootProofCheck({ kind: 'transaction', transaction: await signedTx([paying]) }, c).ok,
    ).toBe(false)
    const elsewhere = {
      to: TOKEN,
      data: encodeFunctionData({
        abi: Abis.tip20,
        functionName: 'transferWithMemo',
        args: [access.address, 0n, digest],
      }),
    }
    expect(
      rootProofCheck({ kind: 'transaction', transaction: await signedTx([elsewhere]) }, c).ok,
    ).toBe(false)
    // A digest call on another token than the one the transaction pays fees in is refused too.
    const otherToken = { ...call(), to: '0x20c0000000000000000000000000000000000002' as Address }
    expect(
      rootProofCheck({ kind: 'transaction', transaction: await signedTx([otherToken]) }, c).ok,
    ).toBe(false)
    const both = await signedTx([call(), otherToken])
    expect(rootProofCheck({ kind: 'transaction', transaction: both }, c).ok).toBe(false)
    const noFeeToken = await signedTx([call()], { feeToken: null })
    expect(rootProofCheck({ kind: 'transaction', transaction: noFeeToken }, c).ok).toBe(false)
  })

  it('refuses a transaction with a fee payer, and bytes that are no Tempo transaction', async () => {
    const sponsored = await signedTx([call()], { feePayer: true })
    expect(rootProofCheck({ kind: 'transaction', transaction: sponsored }, c).ok).toBe(false)
    expect(rootProofCheck({ kind: 'transaction', transaction: '0x02f8' }, c).ok).toBe(false)
    expect(rootProofCheck({ kind: 'transaction', transaction: '0x76ff' }, c).ok).toBe(false)
  })
})
