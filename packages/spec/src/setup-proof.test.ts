import { Secp256k1 } from 'ox'
import { AuthorizationTempo, SignatureEnvelope, TxEnvelopeTempo } from 'ox/tempo'
import { type Address, type Hex, keccak256 } from 'viem'
import { Account, P256 } from 'viem/tempo'
import { describe, expect, it } from 'vitest'
import { digestCall } from './root-proof.js'
import {
  EXPIRING_NONCE_KEY,
  SETUP_PROOF_LONGEST,
  SETUP_PROOF_MARGIN,
  setupProofCheck,
  setupProofReplacementCheck,
  setupProofWindowProblem,
  transactionMakesOnly,
  transactionValidBefore,
} from './setup-proof.js'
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

/** A call standing in for the key's calls a setup page signs before its digest call. */
const keyCall = (data: Hex) => ({
  to: '0xaaaaaaaa00000000000000000000000000000000' as Address,
  data,
})

/** The one transaction a setup page signs: the key's calls stand in, then the digest call. */
async function transactionBy(
  signer: Signer,
  d: Hex = digest,
  o: {
    before?: { to: Address; data: Hex }[]
    validBefore?: number | null
    nonce?: bigint
    extra?: Record<string, unknown>
  } = {},
): Promise<Hex> {
  const tx = TxEnvelopeTempo.from({
    chainId: CHAIN_ID,
    calls: [...(o.before ?? []), digestCall({ account, digest: d, token: TOKEN })],
    nonce: o.nonce ?? 0n,
    gas: 5_000_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    feeToken: TOKEN,
    // A setup page signs on Tempo's expiring nonce lane, good for 25 seconds, unless a test says
    // otherwise.
    nonceKey: EXPIRING_NONCE_KEY,
    ...(o.validBefore === null ? {} : { validBefore: o.validBefore ?? 1_800_000_025 }),
    ...o.extra,
  } as never)
  const signature = await signer.sign({ hash: TxEnvelopeTempo.getSignPayload(tx) })
  return TxEnvelopeTempo.serialize(tx, { signature: SignatureEnvelope.deserialize(signature) })
}

const bySignature = async (signer: Signer) =>
  setupProofCheck({ kind: 'signature', signature: await signer.sign({ hash: digest }) }, c)

const reasonOf = (check: ReturnType<typeof setupProofCheck>) => (check.ok ? null : check.reason)

describe('a transaction read whole', () => {
  const said = digestCall({ account, digest, token: TOKEN })
  const [key, guard] = [keyCall('0x01'), keyCall('0x02')]
  const calls = [key, guard, said]
  const signed = (o: Parameters<typeof transactionBy>[2]) =>
    transactionBy(passkey({}, root), digest, o)

  it('makes exactly the calls it should, in order', async () => {
    const only = async (before: { to: Address; data: Hex }[]) =>
      transactionMakesOnly(await signed({ before }), calls, CHAIN_ID)
    expect(await only([key, guard])).toBe(true)
    // The guard left out, moved, changed, or something more beside it.
    expect(await only([key])).toBe(false)
    expect(await only([guard, key])).toBe(false)
    expect(await only([key, keyCall('0x03')])).toBe(false)
    expect(await only([key, guard, keyCall('0x04')])).toBe(false)
  })

  it('carries nothing beside them, such as a list of addresses', async () => {
    const accessList = [{ address: TOKEN, storageKeys: [] }]
    const more = await signed({ before: [key, guard], extra: { accessList } })
    expect(transactionMakesOnly(more, calls, CHAIN_ID)).toBe(false)
  })

  it('is for this chain', async () => {
    const transaction = await signed({ before: [key, guard] })
    expect(transactionMakesOnly(transaction, calls, CHAIN_ID + 1)).toBe(false)
  })
})

describe("a setup approval's passkey", () => {
  it("takes the account's passkey on the site, as a signature or as the transaction, and says which", async () => {
    expect(await bySignature(passkey({}, root))).toEqual({
      ok: true,
      transaction: null,
      kind: 'webauthn_signature',
      validBefore: null,
    })
    const transaction = await transactionBy(passkey({}, root))
    expect(setupProofCheck({ kind: 'transaction', transaction }, c)).toMatchObject({
      ok: true,
      kind: 'webauthn_transaction',
      validBefore: 1_800_000_025n,
    })
  })

  it('refuses a transaction that names no time it stops being good, since it could land at any time', async () => {
    const transaction = await transactionBy(passkey({}, root), digest, { validBefore: null })
    expect(reasonOf(setupProofCheck({ kind: 'transaction', transaction }, c))).toBe(
      'setup.proof_endless',
    )
  })

  it('says when a transaction stops being good, so its reader can refuse one about to lapse', async () => {
    const transaction = await transactionBy(passkey({}, root), digest, {
      validBefore: 1_800_000_025,
    })
    expect(setupProofCheck({ kind: 'transaction', transaction }, c)).toMatchObject({
      ok: true,
      validBefore: 1_800_000_025n,
    })
  })

  it('records a transaction only with more than the margin and at most a minute left', () => {
    const end = 1_800_000_025n
    expect(setupProofWindowProblem(end, end - SETUP_PROOF_MARGIN - 1n)).toBeNull()
    expect(setupProofWindowProblem(end, end - SETUP_PROOF_MARGIN)).toBe('setup.proof_lapsing')
    expect(setupProofWindowProblem(end, end + 1n)).toBe('setup.proof_lapsing')
    expect(setupProofWindowProblem(end, end - SETUP_PROOF_LONGEST)).toBeNull()
    expect(setupProofWindowProblem(end, end - SETUP_PROOF_LONGEST - 1n)).toBe('setup.proof_endless')
    // A signature's proof has no end, and nothing here holds it to one.
    expect(setupProofWindowProblem(null, end)).toBeNull()
  })

  it("refuses a transaction on any nonce lane but Tempo's expiring one, however soon it ends", async () => {
    for (const nonceKey of [0n, 7n, EXPIRING_NONCE_KEY - 1n]) {
      const transaction = await transactionBy(passkey({}, root), digest, { extra: { nonceKey } })
      expect(reasonOf(setupProofCheck({ kind: 'transaction', transaction }, c))).toBe(
        'setup.proof_endless',
      )
    }
  })

  it('reads when a transaction stops being good from its bytes', async () => {
    const transaction = await transactionBy(passkey({}, root), digest, {
      validBefore: 1_800_000_040,
    })
    expect(transactionValidBefore(transaction, CHAIN_ID)).toBe(1_800_000_040n)
    expect(() => transactionValidBefore(transaction, CHAIN_ID + 1)).toThrow()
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

describe('a fresh transaction for a setup whose transaction lapsed', () => {
  const calls = [keyCall('0x01'), keyCall('0x02')]
  const keptBy = (signer: Signer) =>
    transactionBy(signer, digest, { before: calls, validBefore: 1_800_000_025 })
  const freshBy = (signer: Signer, o: Parameters<typeof transactionBy>[2] = {}) =>
    transactionBy(signer, digest, { before: calls, validBefore: 1_800_000_100, nonce: 1n, ...o })
  const reasonOf = (check: ReturnType<typeof setupProofReplacementCheck>) =>
    check.ok ? null : check.reason

  it("takes the account's passkey signing the same calls again, and says when the fresh one lapses", async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    const fresh = await freshBy(signer)
    const check = setupProofReplacementCheck(kept, fresh, c)
    expect(check).toEqual({
      ok: true,
      transaction: keccak256(fresh),
      kind: 'webauthn_transaction',
      validBefore: 1_800_000_100n,
      keptValidBefore: 1_800_000_025n,
    })
  })

  it('refuses the kept transaction sent again as its own replacement', async () => {
    const kept = await keptBy(passkey({}, root))
    expect(reasonOf(setupProofReplacementCheck(kept, kept, c))).toBe('setup.approval_mismatch')
  })

  it('refuses a fresh transaction that adds, drops, changes or reorders a call', async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    for (const before of [
      [...calls, keyCall('0x03')],
      [calls[0] as { to: Address; data: Hex }],
      [keyCall('0x01'), keyCall('0x03')],
      [...calls].reverse(),
    ]) {
      const fresh = await freshBy(signer, { before })
      expect(reasonOf(setupProofReplacementCheck(kept, fresh, c))).toBe('setup.approval_mismatch')
    }
  })

  it('refuses a fresh transaction that carries another approval', async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    const fresh = await transactionBy(signer, id('another approval'), { before: calls, nonce: 1n })
    expect(reasonOf(setupProofReplacementCheck(kept, fresh, c))).toBe('message.signature_invalid')
  })

  it("refuses a fresh transaction another passkey or a bare key signed, with the passkey's reason", async () => {
    const kept = await keptBy(passkey({}, root))
    expect(reasonOf(setupProofReplacementCheck(kept, await freshBy(passkey()), c))).toBe(
      'passkey.credential_mismatch',
    )
    const p256 = Account.fromP256(root)
    expect(reasonOf(setupProofReplacementCheck(kept, await freshBy(p256), c))).toBe(
      'passkey.required',
    )
    const elsewhere = passkey({ origin: 'https://avow.example' }, root)
    expect(reasonOf(setupProofReplacementCheck(kept, await freshBy(elsewhere), c))).toBe(
      'passkey.origin_mismatch',
    )
  })

  it('refuses a fresh transaction with no end, though it passes every other check', async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    const fresh = await freshBy(signer, { validBefore: null, extra: { nonceKey: 7n } })
    expect(reasonOf(setupProofReplacementCheck(kept, fresh, c))).toBe('setup.proof_endless')
  })

  it('refuses a fresh transaction on another nonce lane, or carrying what the kept one left out', async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    const keptExpiring = await transactionBy(signer, digest, {
      before: calls,
      extra: { nonceKey: EXPIRING_NONCE_KEY },
    })
    const pk = Secp256k1.randomPrivateKey()
    const auth = AuthorizationTempo.from({
      address: '0xbbbbbbbb00000000000000000000000000000000',
      chainId: CHAIN_ID,
      nonce: 0n,
    })
    const sig = Secp256k1.sign({ payload: AuthorizationTempo.getSignPayload(auth), privateKey: pk })
    const delegated = AuthorizationTempo.from(auth, {
      signature: SignatureEnvelope.from(sig),
    } as never)
    const cases: [Hex, Hex][] = [
      [keptExpiring, await freshBy(signer, { extra: { nonceKey: 7n } })],
      [kept, await freshBy(signer, { extra: { authorizationList: [delegated] } })],
      [
        kept,
        await freshBy(signer, {
          extra: { accessList: [{ address: TOKEN, storageKeys: [id('slot')] }] },
        }),
      ],
      [
        kept,
        await freshBy(signer, {
          extra: { feeToken: '0x20c0000000000000000000000000000000000002' },
        }),
      ],
    ]
    for (const [was, fresh] of cases) {
      const check = setupProofReplacementCheck(was, fresh, c)
      expect(reasonOf(check), JSON.stringify(check.ok ? null : check.detail)).not.toBeNull()
    }
  })

  it('lets a fresh transaction set its own nonce, window and gas', async () => {
    const signer = passkey({}, root)
    const kept = await keptBy(signer)
    const fresh = await freshBy(signer, {
      nonce: 9n,
      validBefore: 1_800_000_200,
      extra: {
        validAfter: 1_800_000_090,
        gas: 4_000_000n,
        maxFeePerGas: 2n,
        maxPriorityFeePerGas: 2n,
      },
    })
    expect(setupProofReplacementCheck(kept, fresh, c).ok).toBe(true)
  })

  it("refuses when the kept transaction can't be read for this chain", async () => {
    const fresh = await freshBy(passkey({}, root))
    expect(reasonOf(setupProofReplacementCheck('0x76c0', fresh, c))).toBe('setup.approval_mismatch')
  })
})
