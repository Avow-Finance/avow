import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { ALLOW, FilesUnlisted, findingsIn, pathFinding, scan } from './scan.mjs'

const SCRIPT = fileURLToPath(new URL('./scan.mjs', import.meta.url))

// Every key and token here is put together at run time, so no line of this file holds one whole
// and the scan passes over its own test.
const HEX = 'ab'.repeat(32)
const KEY = `0x${HEX}`
const PEM = ['-----BEGIN', 'EC PRIVATE', 'KEY-----'].join(' ')
const NPM = `npm_${'A1'.repeat(18)}`
const GITHUB = `ghp_${'b2'.repeat(18)}`
const ANTHROPIC = `${['sk', 'ant'].join('-')}-api03-${'c3'.repeat(20)}`
const OPENROUTER = `${['sk', 'or', 'v1'].join('-')}-${'d4'.repeat(32)}`
const AWS = `${'AKIA'}${'EXAMPLE1'.repeat(2)}`

/** A repository in a temporary folder, with the files a test gives it, each tracked by git. */
function repository(files) {
  const cwd = mkdtempSync(join(tmpdir(), 'avow-keys-'))
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  execFileSync('git', ['init', '-q'], { cwd, env })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), text)
  }
  execFileSync('git', ['add', '-A', '-f'], { cwd, env })
  return cwd
}

test('a wallet key set to a name ending in key, secret or seed is found, in every spelling', () => {
  for (const line of [
    `APPROVAL_KEY=${KEY}`,
    `export SETTLEMENT_KEY="${KEY}"`,
    `  "rootKey": "${KEY}",`,
    `const signingKey = '${KEY}'`,
    `agentKey: \`${KEY}\``,
    `AVOW_EVENTS_KEY=${HEX}`,
    `privateKey:${KEY}`,
    `client_secret = ${KEY}`,
    `walletSeed: "${KEY}"`,
  ]) {
    assert.deepEqual(findingsIn(line), [{ line: 1, kind: 'wallet-key' }], line)
  }
})

test('a hash under any other name passes, a name that starts with key among them', () => {
  for (const line of [
    `"keyAuthorizedIn": "${KEY}"`,
    `termsHash: '${KEY}'`,
    `commitmentId = ${KEY}`,
    `sent the step due for ${KEY} (buyer)`,
    `signingKey: '0x${'ab'.repeat(20)}'`,
    `const key = privateKeyToAccount(\`0x\${'11'.repeat(32)}\`)`,
    `rootKey: generatePrivateKey()`,
  ]) {
    assert.deepEqual(findingsIn(line), [], line)
  }
})

test('more than 32 bytes of hex is no key, so a longer value under a key name passes', () => {
  assert.deepEqual(findingsIn(`publicKey: '0x04${HEX}${HEX}'`), [])
})

test('a PEM private key and each service token are found by kind', () => {
  const text = [PEM, NPM, GITHUB, ANTHROPIC, OPENROUTER, AWS].join('\n')
  assert.deepEqual(findingsIn(text), [
    { line: 1, kind: 'pem-key' },
    { line: 2, kind: 'npm-token' },
    { line: 3, kind: 'github-token' },
    { line: 4, kind: 'anthropic-key' },
    { line: 5, kind: 'openrouter-key' },
    { line: 6, kind: 'aws-access-key' },
  ])
})

test('a line that says it has to hold one is left out, and the lines around it are not', () => {
  const text = [`VECTOR_KEY=${KEY} // ${ALLOW}, a published vector`, `ROOT_KEY=${KEY}`].join('\n')
  assert.deepEqual(findingsIn(text), [{ line: 2, kind: 'wallet-key' }])
})

test('a file that keeps keys is found by its path, and an example of settings passes', () => {
  assert.equal(pathFinding('.avow/agent.json'), 'key-folder')
  assert.equal(pathFinding('examples/buyer/.avow-buyer/setup.json'), 'key-folder')
  assert.equal(pathFinding('.env'), 'env-file')
  assert.equal(pathFinding('infra/.env.local'), 'env-file')
  assert.equal(pathFinding('state/keys.json'), 'keys-file')
  assert.equal(pathFinding('certs/server.pem'), 'key-file')
  assert.equal(pathFinding('home/.ssh/id_ed25519'), 'key-file')
  assert.equal(pathFinding('.env.example'), null)
  assert.equal(pathFinding('src/avow.ts'), null)
  assert.equal(pathFinding('docs/env-files.md'), null)
  assert.equal(pathFinding('id_ed25519.pub'), null)
})

test('a scan reads every tracked file and says where each finding is', () => {
  const cwd = repository({
    'src/settings.ts': `export const fallback = 1\nconst rootKey = '${KEY}'\n`,
    '.avow/agent.json': '{}\n',
    'README.md': 'Nothing here.\n',
  })
  assert.deepEqual(
    scan(cwd).sort((a, b) => a.file.localeCompare(b.file)),
    [
      { file: '.avow/agent.json', line: null, kind: 'key-folder' },
      { file: 'src/settings.ts', line: 2, kind: 'wallet-key' },
    ],
  )
})

test('a binary file is left out, so bytes that look like a token in it pass', () => {
  const cwd = repository({ 'image.bin': `\0${NPM}` })
  assert.deepEqual(scan(cwd), [])
})

test('a folder git does not track throws, so nothing passes unread', () => {
  assert.throws(() => scan(mkdtempSync(join(tmpdir(), 'avow-keys-'))), FilesUnlisted)
})

test('the command names where and what kind, and never prints the key it found', () => {
  const cwd = repository({ 'deploy.sh': `APPROVAL_KEY=${KEY}\n` })
  const ran = spawnSync(process.execPath, [SCRIPT, cwd], { encoding: 'utf8' })
  assert.equal(ran.status, 1)
  assert.match(ran.stderr, /deploy\.sh:1 \(wallet-key\)/)
  assert.ok(!`${ran.stdout}${ran.stderr}`.includes(HEX))
})

test('the command passes a clean repository and refuses a folder it cannot list', () => {
  const clean = spawnSync(process.execPath, [SCRIPT, repository({ 'a.ts': 'ok\n' })], {
    encoding: 'utf8',
  })
  assert.equal(clean.status, 0)
  const unlisted = spawnSync(
    process.execPath,
    [SCRIPT, mkdtempSync(join(tmpdir(), 'avow-keys-'))],
    { encoding: 'utf8' },
  )
  assert.equal(unlisted.status, 2)
})
