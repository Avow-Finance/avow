#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Tells the repository's owner the same day a scheduled live run fails, since a red nightly that
 * nobody reads lets a broken testnet go unnoticed for days.
 *
 * `node scripts/live/alert.mjs hand-off <results.json>` runs in the live job. It writes the
 * runner's results, cut down to fit, as the job's `results` output, so the job that opens issues
 * never runs any test code and the job that runs test code holds no token that writes.
 *
 * `node scripts/live/alert.mjs` runs in the alert job, only for a scheduled run. When the live job
 * failed or was cancelled, it opens an issue labelled `LABEL`, naming the run, each failing test
 * and the first lines of its error, and assigns it to the owners `ownersOf` finds. When an open
 * issue with that label exists, it comments there instead, so a week of red nights is one issue.
 * When the live job passed, it closes that issue with a comment. Every call uses the workflow's
 * own token, which needs only `issues: write`.
 */

/** The label that marks the one open issue about failing nightly runs. */
export const LABEL = 'live-checks-failing'

/** The issue's title, which says what broke in words a person reads at a glance. */
export const TITLE = 'Nightly live checks against Moderato are failing'

/** How long the hand-off may be. A job's outputs share a limit, and an issue's body has one. */
export const OUTPUT_LIMIT = 40_000

/** How long a body or comment may be, under GitHub's limit of 65,536 characters. */
export const BODY_LIMIT = 60_000

/** How many people one issue may be assigned to, which is GitHub's own limit. */
const MOST_ASSIGNEES = 10

/**
 * The results cut down until they fit in `limit` characters as JSON: first to two lines of each
 * error, then to no lines, then to each file's outcome alone. Answers with the JSON, or null when
 * there were no results to hand off.
 */
export function compact(results, limit = OUTPUT_LIMIT) {
  if (!results || !Array.isArray(results.files)) return null
  const cut = (keep) => ({
    ...results,
    files: results.files.map((f) => ({
      ...f,
      failures:
        keep === null
          ? []
          : (f.failures ?? []).map((x) => ({ ...x, lines: x.lines.slice(0, keep) })),
    })),
  })
  for (const keep of [Number.POSITIVE_INFINITY, 2, 0, null]) {
    const json = JSON.stringify(cut(keep))
    if (json.length <= limit) return json
  }
  return JSON.stringify({ ...results, files: [] })
}

/**
 * The GitHub users a CODEOWNERS file names for the whole repository, from the last rule for `*`,
 * since a later rule wins. Teams and email addresses are left out, since an issue is assigned to
 * users only.
 */
export function ownersIn(codeowners) {
  let owners = []
  for (const raw of String(codeowners ?? '').split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    if (line === '') continue
    const [pattern, ...names] = line.split(/\s+/)
    if (pattern !== '*') continue
    owners = names
      .filter((n) => /^@[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(n))
      .map((n) => n.slice(1))
  }
  return owners
}

/**
 * A small client for the repository's REST API with the workflow's token. Each call answers with
 * the status and the parsed body, and never throws for a status, so the caller decides.
 */
export function gitHub({
  token,
  repository,
  fetch = globalThis.fetch,
  api = 'https://api.github.com',
}) {
  return async (method, path, body) => {
    const res = await fetch(`${api}/repos/${repository}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    let data = null
    try {
      data = text === '' ? null : JSON.parse(text)
    } catch {}
    return { status: res.status, data }
  }
}

/**
 * Who an alert is assigned to. The users CODEOWNERS names for `*` come first. Without them, it's
 * the repository's administrators among the people an issue can be assigned to. Each is checked as
 * assignable, so an issue is never refused for a name that can't take it.
 */
export async function ownersOf(github, codeowners) {
  let names = ownersIn(codeowners)
  if (names.length === 0) {
    const listed = await github('GET', '/assignees?per_page=100')
    const logins = listed.status === 200 ? listed.data.map((u) => u.login) : []
    names = []
    for (const login of logins) {
      const p = await github('GET', `/collaborators/${encodeURIComponent(login)}/permission`)
      if (p.status === 200 && p.data?.permission === 'admin') names.push(login)
    }
  }
  const owners = []
  for (const login of names.slice(0, MOST_ASSIGNEES)) {
    const ok = await github('GET', `/assignees/${encodeURIComponent(login)}`)
    if (ok.status === 204) owners.push(login)
  }
  return owners
}

/** A test's name as an inline code span, which neither mentions anyone nor links an issue. */
const named = (text) => `\`${String(text).replace(/[`\n\r]/g, "'")}\``

/** Lines in a fenced block, with a fence longer than any run of tildes inside it. */
function fenced(lines) {
  const longest = Math.max(
    0,
    ...lines.map((l) => (l.match(/~+/g) ?? []).reduce((m, r) => Math.max(m, r.length), 0)),
  )
  const fence = '~'.repeat(Math.max(3, longest + 1))
  return [fence, ...lines, fence].join('\n')
}

/** What one run's failure says, the run first, then each file that didn't pass and its tests. */
export function failureReport({ run, outcome, results }) {
  const parts = [
    `The scheduled run of Live Tempo checks [${run.id}](${run.url}) on commit \`${run.sha.slice(0, 12)}\` ended as **${outcome}**.`,
  ]
  if (!results) {
    parts.push(
      'It stopped before the runner wrote any results, so something before the live files failed, such as the install or the build. The run log says where.',
    )
    return parts.join('\n\n')
  }
  if (results.stoppedBy)
    parts.push(`${results.stoppedBy} stopped the run before every file had run.`)
  if (results.business === false) {
    parts.push(
      "A sandbox business the run's files share couldn't be registered, so every file that needs it failed.",
    )
  }
  const red = results.files.filter((f) => f.outcome !== 'passed')
  const passed = results.files.length - red.length
  parts.push(`${passed} of ${results.files.length} files passed.`)
  for (const f of red) {
    const lines = [`### ${f.outcome} ${named(f.file)} (${f.seconds}s)`]
    if (f.failures.length === 0)
      lines.push('No failing test was reported for this file. The run log has its output.')
    for (const x of f.failures) {
      lines.push(`- ${named(x.name)}`)
      if (x.lines.length > 0) lines.push(fenced(x.lines))
    }
    parts.push(lines.join('\n\n'))
  }
  const text = parts.join('\n\n')
  return text.length <= BODY_LIMIT
    ? text
    : `${text.slice(0, BODY_LIMIT - 60)}\n\nThe rest is cut. The run log has all of it.`
}

/** The open issue carrying the label, or null when there is none. Pull requests are left out. */
async function openAlert(github) {
  const found = await github(
    'GET',
    `/issues?state=open&labels=${encodeURIComponent(LABEL)}&per_page=100`,
  )
  if (found.status !== 200) throw new Error(`Listing open issues answered ${found.status}.`)
  return found.data.find((i) => !i.pull_request) ?? null
}

/** Makes the label when the repository has none by that name yet. */
async function ensureLabel(github) {
  const got = await github('GET', `/labels/${encodeURIComponent(LABEL)}`)
  if (got.status === 200) return
  const made = await github('POST', '/labels', {
    name: LABEL,
    color: 'b60205',
    description: 'A scheduled run of the live checks against Moderato failed',
  })
  // 422 means another run made it first.
  if (made.status !== 201 && made.status !== 422)
    throw new Error(`Making the label answered ${made.status}.`)
}

/**
 * Opens, comments on or closes the alert for one scheduled run, and answers with what it did:
 * `opened`, `commented`, `closed` or `nothing`.
 */
export async function alert({ github, outcome, results, run, codeowners, log = console.log }) {
  if (outcome === 'success') {
    const issue = await openAlert(github)
    if (!issue) return 'nothing'
    await github('POST', `/issues/${issue.number}/comments`, {
      body: `The scheduled run [${run.id}](${run.url}) on commit \`${run.sha.slice(0, 12)}\` passed every live check, so this is closed. A later failure opens a new issue.`,
    })
    const closed = await github('PATCH', `/issues/${issue.number}`, {
      state: 'closed',
      state_reason: 'completed',
    })
    if (closed.status !== 200)
      throw new Error(`Closing issue ${issue.number} answered ${closed.status}.`)
    log(`Closed issue ${issue.number}.`)
    return 'closed'
  }
  if (outcome !== 'failure' && outcome !== 'cancelled') return 'nothing'
  const report = failureReport({ run, outcome, results })
  const issue = await openAlert(github)
  if (issue) {
    const said = await github('POST', `/issues/${issue.number}/comments`, {
      body: `Another scheduled run failed.\n\n${report}`,
    })
    if (said.status !== 201)
      throw new Error(`Commenting on issue ${issue.number} answered ${said.status}.`)
    log(`Commented on issue ${issue.number}.`)
    return 'commented'
  }
  await ensureLabel(github)
  const owners = await ownersOf(github, codeowners)
  const who =
    owners.length > 0
      ? `Assigned to ${owners.map((o) => `@${o}`).join(', ')}, from CODEOWNERS or the repository's administrators.`
      : "No owner could be found in CODEOWNERS or among the repository's administrators, so nobody is assigned."
  const body = `${report}\n\n${who} Something an agent does on testnet may be broken until this closes, and the next scheduled run that passes closes it.`
  let made = await github('POST', '/issues', {
    title: TITLE,
    body,
    labels: [LABEL],
    assignees: owners,
  })
  // An assignment GitHub refuses still leaves an issue worth opening.
  if (made.status === 422 && owners.length > 0) {
    made = await github('POST', '/issues', { title: TITLE, body, labels: [LABEL] })
  }
  if (made.status !== 201) throw new Error(`Opening the issue answered ${made.status}.`)
  log(`Opened issue ${made.data.number}.`)
  return 'opened'
}

/** The first CODEOWNERS file GitHub would read, or an empty string when the repository has none. */
function readCodeowners(root) {
  for (const path of ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']) {
    if (existsSync(join(root, path))) return readFileSync(join(root, path), 'utf8')
  }
  return ''
}

async function main(args, env) {
  if (args[0] === 'hand-off') {
    let results = null
    try {
      results = JSON.parse(readFileSync(args[1], 'utf8'))
    } catch {
      // No file means the run stopped before the runner wrote one, which the alert says.
    }
    const json = compact(results)
    if (json !== null && env.GITHUB_OUTPUT)
      writeFileSync(env.GITHUB_OUTPUT, `results=${json}\n`, { flag: 'a' })
    return 0
  }
  if (env.GITHUB_EVENT_NAME !== 'schedule') {
    console.log('Only a scheduled run opens or closes an alert.')
    return 0
  }
  let results = null
  try {
    results = env.LIVE_RESULTS ? JSON.parse(env.LIVE_RESULTS) : null
  } catch {}
  const run = {
    id: env.GITHUB_RUN_ID,
    sha: env.GITHUB_SHA ?? '',
    url: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  }
  const github = gitHub({ token: env.GITHUB_TOKEN, repository: env.GITHUB_REPOSITORY })
  await alert({
    github,
    outcome: env.LIVE_OUTCOME,
    results,
    run,
    codeowners: readCodeowners(process.cwd()),
  })
  return 0
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2), process.env)
}
