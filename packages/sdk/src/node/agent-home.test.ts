import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { agentFolderInstructions, inAgentFolder } from './agent-folder.js'
import {
  AGENT_ENV,
  agentNameOf,
  agentNameProblem,
  agentPlaceOf,
  agentsRoot,
  folderAgent,
  homeAgent,
  runOn,
} from './agent-home.js'

const home = '/home/dev'
const named = (name: string) => {
  const n = agentNameOf(name)
  if (n === null) throw new Error(name)
  return n
}

describe("an agent's name", () => {
  it('takes lowercase letters, digits and hyphens, starting with a letter or digit', () => {
    for (const ok of ['agent', 'buyer-2', '7', 'a'.repeat(40)]) {
      expect(agentNameProblem(ok), ok).toBeNull()
    }
  })

  it('refuses anything that could leave its folder or clash on another file system', () => {
    for (const bad of ['', 'Agent', '../x', 'a/b', 'a\\b', '-x', '.avow', 'a b', 'a'.repeat(41)]) {
      expect(agentNameOf(bad), bad).toBeNull()
    }
    expect(agentNameProblem('nul')).toContain('Windows')
    expect(agentNameProblem('com1')).toContain('Windows')
  })
})

describe('which agent a command acts on', () => {
  it("names a home agent kept in the home folder's .avow/agents", () => {
    expect(agentsRoot(home)).toBe(join(home, '.avow', 'agents'))
    expect(homeAgent(named('buyer'), home)).toEqual({
      kind: 'home',
      name: 'buyer',
      state: join(home, '.avow', 'agents', 'buyer'),
    })
  })

  it('takes the agent AVOW_AGENT names ahead of the working folder', () => {
    const made = mkdtempSync(join(tmpdir(), 'avow-home-'))
    mkdirSync(join(made, '.avow', 'agents', 'buyer'), { recursive: true })
    expect(agentPlaceOf({ [AGENT_ENV]: 'buyer' }, '/work/x', made)).toEqual(
      homeAgent(named('buyer'), made),
    )
  })

  it('refuses a name no agent was made under, naming the two commands that make one', () => {
    expect(() => agentPlaceOf({ [AGENT_ENV]: 'buyer' }, '/work/x', home)).toThrow(
      "There's no agent called buyer. Run npx avow-sandbox init --name buyer or npx avow-sandbox agent create buyer to make it.",
    )
  })

  it("takes the working folder's .avow when no agent is named, as before names", () => {
    expect(agentPlaceOf({}, '/work/x', home)).toEqual({
      kind: 'folder',
      folder: '/work/x',
      state: join('/work/x', '.avow'),
    })
    expect(agentPlaceOf({ [AGENT_ENV]: '' }, '/work/x', home).kind).toBe('folder')
  })

  it('refuses a name that breaks the rule before anything is read', () => {
    expect(() => agentPlaceOf({ [AGENT_ENV]: '../../etc' }, '/work/x', home)).toThrow(AGENT_ENV)
  })
})

describe('command lines for a named agent', () => {
  const place = homeAgent(named('buyer'), home)

  it('name the agent with --agent, from any folder, and never cd into one', () => {
    expect(inAgentFolder(place, 'Run npx avow-sandbox top-up.')).toBe(
      'Run npx avow-sandbox --agent buyer top-up.',
    )
    expect(inAgentFolder(place, 'Run avow-sandbox@0.17.0 want now')).toBe(
      'Run npx avow-sandbox@0.17.0 --agent buyer want now',
    )
    // Rewritten once only.
    const once = inAgentFolder(place, 'npx avow-sandbox listen')
    expect(inAgentFolder(place, once)).toBe(once)
  })

  it('leave init and agent alone, since they pick their agent themselves', () => {
    expect(inAgentFolder(place, 'npx avow-sandbox init --name seller')).toBe(
      'npx avow-sandbox init --name seller',
    )
    expect(inAgentFolder(folderAgent('/work/x'), 'npx avow-sandbox agent list')).toBe(
      'npx avow-sandbox agent list',
    )
  })

  it('tell the model which agent the server acts as and how to name it', () => {
    const words = agentFolderInstructions(place)
    expect(words).toContain(`the agent named buyer, kept in ${place.state}`)
    expect(words).toContain('npx avow-sandbox --agent buyer <command>')
    expect(agentFolderInstructions('/work/x')).toContain('npx avow-sandbox --dir /work/x <command>')
  })

  it('run a command on the agent in words', () => {
    expect(runOn(place, 'npx avow-sandbox listen')).toBe('npx avow-sandbox --agent buyer listen')
    expect(runOn(folderAgent('/srv/seller'), 'npx avow-sandbox listen')).toBe(
      'npx avow-sandbox listen in /srv/seller',
    )
  })
})
