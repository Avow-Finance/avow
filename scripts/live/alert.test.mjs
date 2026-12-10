import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  alert,
  compact,
  failureReport,
  gitHub,
  LABEL,
  OUTPUT_LIMIT,
  ownersIn,
  ownersOf,
  TITLE,
} from './alert.mjs'

const SCRIPT = fileURLToPath(new URL('./alert.mjs', import.meta.url))
const ROOT = resolve(dirname(SCRIPT), '../..')

const RUN = { id: '42', sha: 'abcdef0123456789', url: 'https://github.com/o/r/actions/runs/42' }

const RESULTS = {
  business: true,
  stoppedBy: null,
  files: [
    { file: 'a.live.test.ts', outcome: 'passed', seconds: 10, failures: [] },
    {
      file: 'b.live.test.ts',
      outcome: 'FAILED',
      seconds: 20,
      failures: [{ name: 'books $10 for @someone', lines: ['Error: over the cap', '~~~ inside'] }],
    },
    { file: 'c.live.test.ts', outcome: 'TIMED OUT', seconds: 1200, failures: [] },
  ],
}

/**
 * A repository's API held in memory, which answers the calls the alert makes and keeps each one.
 * `admins` and `others` are the people issues can be assigned to.
 */
function fakeRepo({
  issues = [],
  labels = [],
  admins = ['owner-one'],
  others = ['writer'],
  refuse = [],
} = {}) {
  const calls = []
  const comments = []
  let next = 100
  const github = async (method, path, body) => {
    calls.push({ method, path, body })
    const assignable = [...admins, ...others]
    if (method === 'GET' && path.startsWith('/issues?')) {
      const label = decodeURIComponent(path.match(/labels=([^&]+)/)[1])
      return {
        status: 200,
        data: issues.filter((i) => i.state === 'open' && i.labels.includes(label)),
      }
    }
    if (method === 'GET' && path.startsWith('/labels/')) {
      return labels.includes(decodeURIComponent(path.slice(8)))
        ? { status: 200, data: {} }
        : { status: 404, data: {} }
    }
    if (method === 'POST' && path === '/labels') {
      labels.push(body.name)
      return { status: 201, data: {} }
    }
    if (method === 'GET' && path.startsWith('/assignees?')) {
      return { status: 200, data: assignable.map((login) => ({ login })) }
    }
    if (method === 'GET' && path.startsWith('/assignees/')) {
      const login = decodeURIComponent(path.slice(11))
      return { status: assignable.includes(login) ? 204 : 404, data: null }
    }
    if (method === 'GET' && path.startsWith('/collaborators/')) {
      const login = decodeURIComponent(path.split('/')[2])
      return { status: 200, data: { permission: admins.includes(login) ? 'admin' : 'write' } }
    }
    if (method === 'POST' && path === '/issues') {
      if (body.assignees?.some((a) => refuse.includes(a))) return { status: 422, data: {} }
      const issue = { number: next++, state: 'open', labels: body.labels, ...body }
      issues.push(issue)
      return { status: 201, data: issue }
    }
    if (method === 'POST' && /^\/issues\/\d+\/comments$/.test(path)) {
      comments.push({ number: Number(path.split('/')[2]), body: body.body })
      return { status: 201, data: {} }
    }
    if (method === 'PATCH' && /^\/issues\/\d+$/.test(path)) {
      const issue = issues.find((i) => i.number === Number(path.split('/')[2]))
      Object.assign(issue, body)
      return { status: 200, data: issue }
    }
    return { status: 500, data: null }
  }
  return { github, calls, comments, issues, labels }
}

const quiet = () => {}

test('opens one labelled issue naming the run, the failing tests and their first error lines', async () => {
  const repo = fakeRepo()
  const did = await alert({
    github: repo.github,
    outcome: 'failure',
    results: RESULTS,
    run: RUN,
    codeowners: '',
    log: quiet,
  })
  assert.equal(did, 'opened')
  assert.equal(repo.issues.length, 1)
  const [issue] = repo.issues
  assert.equal(issue.title, TITLE)
  assert.deepEqual(issue.labels, [LABEL])
  assert.ok(repo.labels.includes(LABEL))
  assert.ok(issue.body.includes(RUN.url))
  assert.ok(issue.body.includes('abcdef012345'))
  assert.ok(issue.body.includes('1 of 3 files passed.'))
  assert.ok(issue.body.includes('### FAILED `b.live.test.ts` (20s)'))
  assert.ok(issue.body.includes('### TIMED OUT `c.live.test.ts` (1200s)'))
  assert.ok(issue.body.includes('Error: over the cap'))
  assert.ok(!issue.body.includes('a.live.test.ts'))
})

test("assigns the repository's administrators when CODEOWNERS names nobody", async () => {
  const repo = fakeRepo({ admins: ['owner-one'], others: ['writer'] })
  await alert({
    github: repo.github,
    outcome: 'failure',
    results: RESULTS,
    run: RUN,
    codeowners: '',
    log: quiet,
  })
  assert.deepEqual(repo.issues[0].assignees, ['owner-one'])
  assert.ok(repo.issues[0].body.includes('Assigned to @owner-one'))
})

test('assigns the users CODEOWNERS names for the whole repository, when they can be assigned', async () => {
  const repo = fakeRepo({ admins: ['owner-one'], others: ['coder'] })
  const codeowners =
    '# owners\n* @someone-gone\n/docs @docs-person\n* @coder @org/team someone@example.com\n'
  assert.deepEqual(ownersIn(codeowners), ['coder'])
  assert.deepEqual(await ownersOf(repo.github, codeowners), ['coder'])
  assert.deepEqual(ownersIn('/docs @docs-person'), [])
})

test('still opens the issue, unassigned, when GitHub refuses the assignment or finds nobody', async () => {
  const refused = fakeRepo({ refuse: ['owner-one'] })
  assert.equal(
    await alert({
      github: refused.github,
      outcome: 'failure',
      results: RESULTS,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'opened',
  )
  assert.equal(refused.issues[0].assignees, undefined)
  const nobody = fakeRepo({ admins: [], others: ['writer'] })
  await alert({
    github: nobody.github,
    outcome: 'failure',
    results: RESULTS,
    run: RUN,
    codeowners: '',
    log: quiet,
  })
  assert.deepEqual(nobody.issues[0].assignees, [])
  assert.ok(nobody.issues[0].body.includes('nobody is assigned'))
})

test('comments on the open issue in place of opening another', async () => {
  const repo = fakeRepo({
    issues: [{ number: 7, state: 'open', labels: [LABEL] }],
    labels: [LABEL],
  })
  const did = await alert({
    github: repo.github,
    outcome: 'failure',
    results: RESULTS,
    run: RUN,
    codeowners: '',
    log: quiet,
  })
  assert.equal(did, 'commented')
  assert.equal(repo.issues.length, 1)
  assert.equal(repo.comments.length, 1)
  assert.equal(repo.comments[0].number, 7)
  assert.ok(repo.comments[0].body.includes('b.live.test.ts'))
})

test('closes the open issue with a comment when a scheduled run passes, and does nothing when none is open', async () => {
  const repo = fakeRepo({ issues: [{ number: 7, state: 'open', labels: [LABEL] }] })
  assert.equal(
    await alert({
      github: repo.github,
      outcome: 'success',
      results: RESULTS,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'closed',
  )
  assert.equal(repo.issues[0].state, 'closed')
  assert.equal(repo.issues[0].state_reason, 'completed')
  assert.ok(repo.comments[0].body.includes(RUN.url))
  const calm = fakeRepo()
  assert.equal(
    await alert({
      github: calm.github,
      outcome: 'success',
      results: RESULTS,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'nothing',
  )
  assert.deepEqual(
    calm.calls.filter((c) => c.method !== 'GET'),
    [],
  )
})

test('leaves an issue that is a pull request, or carries another label, alone', async () => {
  const repo = fakeRepo({
    issues: [
      { number: 3, state: 'open', labels: [LABEL], pull_request: {} },
      { number: 4, state: 'open', labels: ['bug'] },
    ],
  })
  assert.equal(
    await alert({
      github: repo.github,
      outcome: 'failure',
      results: RESULTS,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'opened',
  )
  assert.equal(repo.comments.length, 0)
})

test('alerts on a cancelled run and ignores a skipped one', async () => {
  const cancelled = fakeRepo()
  assert.equal(
    await alert({
      github: cancelled.github,
      outcome: 'cancelled',
      results: null,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'opened',
  )
  assert.ok(cancelled.issues[0].body.includes('before the runner wrote any results'))
  const skipped = fakeRepo()
  assert.equal(
    await alert({
      github: skipped.github,
      outcome: 'skipped',
      results: null,
      run: RUN,
      codeowners: '',
      log: quiet,
    }),
    'nothing',
  )
  assert.deepEqual(skipped.calls, [])
})

test("writes a test's name and error so neither mentions anyone nor closes its fence", () => {
  const text = failureReport({ run: RUN, outcome: 'failure', results: RESULTS })
  // The name sits in a code span and the lines in a fence longer than any tildes inside them.
  assert.ok(text.includes('- `books $10 for @someone`'))
  assert.ok(text.includes('~~~~\nError: over the cap\n~~~ inside\n~~~~'))
  const ticks = failureReport({
    run: RUN,
    outcome: 'failure',
    results: { ...RESULTS, files: [{ file: 'x`y', outcome: 'FAILED', seconds: 1, failures: [] }] },
  })
  assert.ok(ticks.includes("`x'y`"))
})

test('says why a run stopped short, and when its business could not be registered', () => {
  const text = failureReport({
    run: RUN,
    outcome: 'failure',
    results: { business: false, stoppedBy: 'SIGTERM', files: [] },
  })
  assert.ok(text.includes('SIGTERM stopped the run'))
  assert.ok(text.includes("business couldn't be registered"))
})

test('cuts the hand-off down to fit, dropping error lines before outcomes', () => {
  const long = {
    ...RESULTS,
    files: RESULTS.files.map((f) => ({
      ...f,
      failures: Array.from({ length: 10 }, (_, i) => ({
        name: `t${i}`,
        lines: Array(6).fill('x'.repeat(300)),
      })),
    })),
  }
  const json = compact(long, 20_000)
  assert.ok(json.length <= 20_000)
  const back = JSON.parse(json)
  assert.equal(back.files.length, 3)
  assert.ok(back.files[1].failures[0].lines.length <= 2)
  assert.equal(compact(RESULTS), JSON.stringify(RESULTS))
  assert.equal(compact(null), null)
  assert.ok(compact(long).length <= OUTPUT_LIMIT)
})

test('the hand-off writes one output line, and nothing when the runner wrote no results', () => {
  const dir = mkdtempSync(join(tmpdir(), 'avow-alert-'))
  const results = join(dir, 'results.json')
  const output = join(dir, 'output')
  writeFileSync(output, '')
  writeFileSync(results, JSON.stringify(RESULTS))
  const env = { ...process.env, GITHUB_OUTPUT: output }
  assert.equal(spawnSync(process.execPath, [SCRIPT, 'hand-off', results], { env }).status, 0)
  assert.equal(readFileSync(output, 'utf8'), `results=${JSON.stringify(RESULTS)}\n`)
  writeFileSync(output, '')
  assert.equal(
    spawnSync(process.execPath, [SCRIPT, 'hand-off', join(dir, 'missing.json')], { env }).status,
    0,
  )
  assert.equal(readFileSync(output, 'utf8'), '')
})

test('does nothing outside a scheduled run', () => {
  const env = {
    ...process.env,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    LIVE_OUTCOME: 'failure',
    GITHUB_TOKEN: '',
  }
  const ran = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' })
  assert.equal(ran.status, 0)
  assert.match(ran.stdout, /Only a scheduled run/)
})

test('calls the repository API with the token and answers with status and body', async () => {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ url, init })
    return { status: 201, text: async () => '{"number":5}' }
  }
  const github = gitHub({ token: 't', repository: 'o/r', fetch })
  assert.deepEqual(await github('POST', '/issues', { title: 'x' }), {
    status: 201,
    data: { number: 5 },
  })
  assert.equal(seen[0].url, 'https://api.github.com/repos/o/r/issues')
  assert.equal(seen[0].init.headers.authorization, 'Bearer t')
  assert.equal(seen[0].init.body, '{"title":"x"}')
})

test('the workflow alerts on scheduled runs only, with a token that writes issues and nothing else', () => {
  const workflow = readFileSync(join(ROOT, '.github/workflows/live-tempo.yml'), 'utf8')
  const alertJob = workflow.slice(workflow.indexOf('\n  alert:'))
  assert.match(alertJob, /needs: live/)
  assert.match(alertJob, /if: \$\{\{ always\(\) && github\.event_name == 'schedule' \}\}/)
  assert.match(alertJob, /permissions:\n {6}contents: read\n {6}issues: write\n/)
  assert.match(alertJob, /run: node scripts\/live\/alert\.mjs\n/)
  // The live job, which runs test code, never gets a token that writes.
  const liveJob = workflow.slice(workflow.indexOf('\n  live:'), workflow.indexOf('\n  alert:'))
  assert.doesNotMatch(liveJob, /issues: write/)
  assert.match(liveJob, /alert\.mjs hand-off/)
  for (const uses of workflow.matchAll(/uses: (\S+)/g)) assert.match(uses[1], /@[0-9a-f]{40}$/)
})
