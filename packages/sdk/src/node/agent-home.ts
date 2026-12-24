import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { KEY_ITEMS, storeItemFile } from '../sandbox/store.js'

/**
 * Where an agent's records live. An agent is a name its person owns, kept in their home folder
 * under `.avow/agents/<name>`, and found by that name from any working folder. An agent made before
 * names existed lives in the `.avow` folder of the folder it was made in, and works as it always
 * did when a command runs there.
 *
 * Which agent a command acts on, in order: the agent `--agent <name>` or `AVOW_AGENT` names, then
 * the `.avow` folder of the working folder, never one above it. A command that acts where neither
 * chose an agent stops and says how to choose one, and only the commands that exist to make an
 * agent make one there. A name that names no agent kept in the home folder is refused, so a
 * mistyped name never makes a key.
 */

/** The variable that names a home agent. `--agent` sets it for the command and what it starts. */
export const AGENT_ENV = 'AVOW_AGENT'

/** The name `init` gives an agent when the person names none. */
export const DEFAULT_AGENT = 'agent'

/** The folder in a working folder where an agent made there keeps its records. */
export const SANDBOX_DIR = '.avow'

/** The rule for an agent's name, as a sentence. */
export const AGENT_NAME_RULE =
  "An agent's name is 1 to 40 lowercase letters, digits and hyphens, starting with a letter or digit"

/** An agent's name that passed `agentNameProblem`, so it is safe as one folder's name anywhere. */
export type AgentName = string & { readonly __agentName: true }

/** Names Windows keeps for devices, which no folder can take there. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/

/** Why a name can't name an agent, or null when it can. */
export function agentNameProblem(name: string): string | null {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) return `${AGENT_NAME_RULE}.`
  if (RESERVED.test(name)) return `${name} is a name Windows keeps for a device.`
  return null
}

/** The name as an agent's name, or null when `agentNameProblem` refuses it. */
export function agentNameOf(name: string): AgentName | null {
  return agentNameProblem(name) === null ? (name as AgentName) : null
}

/** The folder in the home folder that holds every named agent. */
export const agentsRoot = (home: string = homedir()): string => join(home, SANDBOX_DIR, 'agents')

/** The folder a named agent keeps its records in. */
export const homeAgentDir = (name: AgentName, home: string = homedir()): string =>
  join(agentsRoot(home), name)

/**
 * Where one agent lives. `state` is the folder its records are in, which holds what `.avow` holds:
 * a folder agent's `.avow`, or a named agent's folder in the home folder.
 */
export type AgentPlace =
  | { readonly kind: 'folder'; readonly folder: string; readonly state: string }
  | { readonly kind: 'home'; readonly name: AgentName; readonly state: string }

/** The agent kept in a working folder's `.avow`. */
export function folderAgent(folder: string): AgentPlace {
  const full = resolve(folder)
  return { kind: 'folder', folder: full, state: join(full, SANDBOX_DIR) }
}

/** A folder agent's working folder, or a place already read, as one place. */
export const placeOf = (where: AgentPlace | string): AgentPlace =>
  typeof where === 'string' ? folderAgent(where) : where

/** What a command says when a name names no agent, with the two commands that make one. */
export const noAgentWords = (name: string): string =>
  `There's no agent called ${name}. Run npx avow-sandbox init --name ${name} or npx avow-sandbox agent create ${name} to make it.`

/** Whether a path is a folder, following a link at the end of it to the folder it names. */
export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Whether a path is a named agent's own folder: a folder itself, never a link to one, so a link
 * placed under `.avow/agents` is never listed or used as an agent and its key never read there.
 */
export function isAgentFolder(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * The named agent kept in the home folder, or why not: a name that breaks the rule, or one that
 * names no agent made there yet, which only `init` and `agent create` make.
 */
export function existingHomeAgent(
  given: string,
  home: string = homedir(),
): { place: AgentPlace } | { error: string } {
  const name = agentNameOf(given)
  if (name === null) {
    return { error: `${JSON.stringify(given)} can't name an agent. ${agentNameProblem(given)}` }
  }
  const place = homeAgent(name, home)
  return isAgentFolder(place.state) ? { place } : { error: noAgentWords(name) }
}

/** The names of the agents kept in the home folder, sorted. */
export function homeAgentNames(home: string = homedir()): AgentName[] {
  let entries: string[]
  try {
    entries = readdirSync(agentsRoot(home))
  } catch {
    return []
  }
  return entries
    .filter((e) => isAgentFolder(join(agentsRoot(home), e)))
    .flatMap((e) => {
      const name = agentNameOf(e)
      return name === null ? [] : [name]
    })
    .sort()
}

/** The agent kept in the home folder under its name. */
export function homeAgent(
  name: AgentName,
  home: string = homedir(),
): Extract<AgentPlace, { kind: 'home' }> {
  return { kind: 'home', name, state: homeAgentDir(name, home) }
}

/**
 * The agent a command acts on: the one `AVOW_AGENT` names, else the working folder's. A name that
 * breaks the rule, or names no agent made yet, is refused here, before anything reads or writes.
 */
export function agentPlaceOf(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): AgentPlace {
  const named = env[AGENT_ENV]
  if (named === undefined || named === '') return folderAgent(cwd)
  const found = existingHomeAgent(named, home)
  if ('error' in found)
    throw new RangeError(`${AGENT_ENV} is ${JSON.stringify(named)}. ${found.error}`)
  return found.place
}

/**
 * What the home folder's `.avow` holds for itself, the named agents and the `.gitignore` every key
 * folder holds, which no agent made there owns and `agent adopt` never moves.
 */
export const HOME_STATE_OWN: ReadonlySet<string> = new Set(['agents', '.gitignore'])

/** A path with every link in it followed, or the path as given where it doesn't exist. */
function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** Whether a folder is the home folder, however a link on the way to either is written. */
export const isHomeFolder = (cwd: string, home: string = homedir()): boolean =>
  realPath(cwd) === realPath(home)

/** Whether a path is a file itself, never a link to one. */
function isOwnFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Whether the working folder keeps an agent in its own `.avow`. Only that folder is read, never a
 * folder above it. In the home folder `.avow` holds the named agents, so it counts as an agent
 * there only when it holds a file that keeps a key, as an agent made there before names does, and
 * a stray file such as `.DS_Store` never counts.
 */
export function folderHoldsAgent(cwd: string = process.cwd(), home: string = homedir()): boolean {
  const state = join(resolve(cwd), SANDBOX_DIR)
  if (!isFolder(state)) return false
  if (!isHomeFolder(cwd, home)) return true
  return KEY_ITEMS.some((item) => isOwnFile(join(state, storeItemFile(item))))
}

/**
 * The agent a command that acts uses, or null when nothing chose one: no `AVOW_AGENT` and no
 * agent kept in the working folder. A command never makes an agent it wasn't asked for, so null
 * stops it. A name that names no agent made yet is refused as `agentPlaceOf` refuses it.
 */
export function chosenAgentPlace(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
  home: string = homedir(),
): AgentPlace | null {
  const named = env[AGENT_ENV]
  if (named !== undefined && named !== '') return agentPlaceOf(env, cwd, home)
  return folderHoldsAgent(cwd, home) ? folderAgent(cwd) : null
}

/**
 * The named agent to offer first, or null with none: the one `init` makes for a client that starts
 * none, or else the first by name, since `init` keeps the agent a client has and then makes no other.
 */
export function mainAgent(home: string = homedir()): AgentName | null {
  const names = homeAgentNames(home)
  return names.find((name) => name === DEFAULT_AGENT) ?? names[0] ?? null
}

/** The three command lines `noAgentChosenLines` offers, each as the place it's said in runs it. */
export interface NoAgentChoices {
  /** Acts with a named agent, which exists. */
  readonly use: (name: AgentName) => string
  /** Makes the main agent and acts with it, or gives it to a client. */
  readonly makeMain: string
  /** Makes an agent for this project alone and acts with it. */
  readonly own: string
}

/**
 * The two lines a command says when nothing chose an agent: an agent the person has, or how to
 * make the main one when they have none by name, and a new agent just for this project.
 */
export function noAgentChosenLines(choices: NoAgentChoices, home: string = homedir()): string[] {
  const main = mainAgent(home)
  const names = homeAgentNames(home)
  const which = main === DEFAULT_AGENT ? 'main agent' : `agent named ${main}`
  const others = main === DEFAULT_AGENT || names.length < 2 ? '' : ` You have ${names.join(', ')}.`
  return [
    main === null
      ? `For your main agent, run ${choices.makeMain}.`
      : `For your ${which}, use ${choices.use(main)}.${others}`,
    `For an agent just for this project, run ${choices.own}.`,
  ]
}

/** How a person refers to the agent in a sentence. */
export function agentWords(place: AgentPlace): string {
  return place.kind === 'home'
    ? `your agent named ${place.name}, kept in ${place.state}`
    : `the agent in ${place.folder}`
}

/**
 * A command line of `npx avow-sandbox` as a sentence that runs it on this agent: with
 * `--agent <name>` for a named agent, which runs from any folder, and in its folder for a folder
 * agent, such as "npx avow-sandbox listen in /srv/seller".
 */
export function runOn(place: AgentPlace, command: string): string {
  const prefix = 'npx avow-sandbox '
  if (place.kind === 'folder') return `${command} in ${place.folder}`
  return command.startsWith(prefix)
    ? `${prefix}--agent ${place.name} ${command.slice(prefix.length)}`
    : command
}
