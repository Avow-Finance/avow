import { SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import type { Address, Hex } from 'viem'
import { Account, P256 } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { digestCall } from './root-proof.js'
import { setupProofCheck } from './setup-proof.js'
import { id, newKey } from './test-helpers.js'

const CHAIN_ID = 42431
const TOKEN: Address = '0x20c0000000000000000000000000000000000001'
const site = { origin: 'https://testnet.avow.finance', rpId: 'testnet.avow.finance' }
const digest = id('setup approval')

type Signer = { address: Address; sign: (a: { hash: Hex }) => Promise<Hex> }

/** A passkey the account was made from, signing on the site unless told otherwise. */
const passkey = (o: Record<string, unknown> = {}, key = P256.randomPrivateKey()) =>
  Account.fromHeadlessWebAuthn(key, { rpId: site.rpId, origin: site.origin, ...o })

const root = P256.randomPrivateKey()
const account = passkey({}, root).address
const c = { account, digest, chainId: CHAIN_ID, site }

/** The one transaction a setup page signs: the key's calls stand in, then the digest call. */
async function transactionBy(signer: Signer, d: Hex = digest): Promise<Hex> {
  const tx = TxEnvelopeTempo.from({
    chainId: CHAIN_ID,
    calls: [digestCall({ account, digest: d, token: TOKEN })],
    nonce: 0n,
    gas: 5_000_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    feeToken: TOKEN,
  })
  const signature = await signer.sign({ hash: TxEnvelopeTempo.getSignPayload(tx) })
  return TxEnvelopeTempo.serialize(tx, { signature: SignatureEnvelope.deserialize(signature) })
}

const bySignature = async (signer: Signer) =>
  setupProofCheck({ kind: 'signature', signature: await signer.sign({ hash: digest }) }, c)

const reasonOf = (check: ReturnType<typeof setupProofCheck>) => (check.ok ? null : check.reason)

describe("a setup approval's passkey", () => {
  it("takes the account's passkey on the site, as a signature or as the transaction, and says which", async () => {
    expect(await bySignature(passkey({}, root))).toEqual({
      ok: true,
      transaction: null,
      kind: 'webauthn_signature',
    })
    const transaction = await transactionBy(passkey({}, root))
    expect(setupProofCheck({ kind: 'transaction', transaction }, c)).toMatchObject({
      ok: true,
      kind: 'webauthn_transaction',
    })
  })

  it('refuses a bare secp256k1 or P-256 key, even one that is the account', async () => {
    const k1 = newKey()
    const bare = await k1.sign({ hash: digest })
    expect(
      reasonOf(
        setupProofCheck({ kind: 'signature', signature: bare }, { ...c, account: k1.address }),
      ),
    ).toBe('passkey.required')
    const p256 = Account.fromP256(P256.randomPrivateKey())
    const signature = await p256.sign({ hash: digest })
    expect(
      reasonOf(setupProofCheck({ kind: 'signature', signature }, { ...c, account: p256.address })),
    ).toBe('passkey.required')
    const transaction = await transactionBy(p256)
    expect(
      reasonOf(
        setupProofCheck({ kind: 'transaction', transaction }, { ...c, account: p256.address }),
      ),
    ).toBe('passkey.required')
  })

  it("refuses an answer that made a credential instead of signing, as either form's root signature", async () => {
    const creating = passkey({ extraClientData: { type: 'webauthn.create' } }, root)
    expect(reasonOf(await bySignature(creating))).toBe('passkey.type_invalid')
    const transaction = await transactionBy(creating)
    expect(reasonOf(setupProofCheck({ kind: 'transaction', transaction }, c))).toBe(
      'passkey.type_invalid',
    )
  })

  it("refuses another site's origin, or the site inside another's frame", async () => {
    expect(reasonOf(await bySignature(passkey({ origin: 'https://avow.example' }, root)))).toBe(
      'passkey.origin_mismatch',
    )
    expect(reasonOf(await bySignature(passkey({ crossOrigin: true }, root)))).toBe(
      'passkey.origin_mismatch',
    )
  })

  it('refuses a passkey made for another relying party', async () => {
    expect(reasonOf(await bySignature(passkey({ rpId: 'avow.example' }, root)))).toBe(
      'passkey.rp_id_mismatch',
    )
  })

  it('refuses a signature without the user verified, or without anyone present', async () => {
    // The flags: 0x01 the user was present, 0x04 the user was verified.
    expect(reasonOf(await bySignature(passkey({ flag: 0x01 }, root)))).toBe(
      'passkey.user_not_verified',
    )
    expect(reasonOf(await bySignature(passkey({ flag: 0x04 }, root)))).toBe(
      'passkey.user_not_present',
    )
  })

  it("refuses another passkey than the account's own, though it signed this very digest", async () => {
    expect(reasonOf(await bySignature(passkey()))).toBe('passkey.credential_mismatch')
  })

  it('refuses a passkey that signed another challenge, in a signature or in a transaction', async () => {
    const other = passkey({}, root)
    const signature = await other.sign({ hash: id('another digest') })
    expect(reasonOf(setupProofCheck({ kind: 'signature', signature }, c))).toBe(
      'passkey.challenge_mismatch',
    )
    // A transaction is signed over its own sign payload, so its digest call has to be this one.
    const transaction = await transactionBy(other, id('another digest'))
    expect(reasonOf(setupProofCheck({ kind: 'transaction', transaction }, c))).toBe(
      'message.signature_invalid',
    )
  })
})
