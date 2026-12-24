import { isAbsolute } from 'node:path'
import { seal } from './sealed-file.js'
import { shellWord } from './shell-words.js'

/**
 * The script an MCP client runs on macOS and Linux to start Avow's server. A client's settings
 * would otherwise name one Node by its full path, which goes when nvm or Homebrew replaces that
 * version, and an app opened from the macOS Dock has a `PATH` that holds neither. The script finds a
 * Node that can run the server each time, downloads nothing and writes nothing.
 */

/** The oldest Node the server runs on, as `engines` in the package says it. */
export const MIN_NODE = { major: 22, minor: 12 } as const

/** Where Node lives when the system or a package manager installed it, as patterns for the shell. */
const SYSTEM_PLACES = [
  '/opt/homebrew/bin/node',
  '/usr/local/bin/node',
  '/opt/local/bin/node',
  '/home/linuxbrew/.linuxbrew/bin/node',
  '/run/current-system/sw/bin/node',
  '"/etc/profiles/per-user/${USER:-none}/bin/node"',
  '/nix/var/nix/profiles/default/bin/node',
  '/usr/bin/node',
  '/snap/node/current/bin/node',
  '/opt/homebrew/opt/node*/bin/node',
  '/usr/local/opt/node*/bin/node',
  '"$HOME"/.nix-profile/bin/node',
]

/**
 * The version managers: the variable that moves each one's folder, where the folder is in the home
 * folder otherwise, and where it keeps the versions it installed. These name the installs and
 * never a manager's shim, which can download a version when it runs.
 */
const MANAGERS = [
  { env: 'NVM_DIR', homes: ['.nvm', '.config/nvm'], installs: 'versions/node/*/bin/node' },
  {
    env: 'FNM_DIR',
    homes: ['.local/share/fnm', 'Library/Application Support/fnm', '.fnm'],
    installs: 'node-versions/*/installation/bin/node',
  },
  { env: 'VOLTA_HOME', homes: ['.volta'], installs: 'tools/image/node/*/bin/node' },
  { env: 'ASDF_DATA_DIR', homes: ['.asdf'], installs: 'installs/nodejs/*/bin/node' },
  { env: 'MISE_DATA_DIR', homes: ['.local/share/mise'], installs: 'installs/node/*/bin/node' },
  { env: 'PROTO_HOME', homes: ['.proto'], installs: 'tools/node/*/bin/node' },
  { env: 'NODENV_ROOT', homes: ['.nodenv'], installs: 'versions/*/bin/node' },
  { env: 'NODEBREW_ROOT', homes: ['.nodebrew'], installs: 'current/bin/node' },
  { env: 'N_PREFIX', homes: ['n'], installs: 'bin/node' },
] as const

/**
 * Every place the script looks before the `PATH`. A manager's folder that a variable moves is
 * written into the script, since an app opened from the Dock never sees that variable. `inProject`
 * says whether a folder is part of a project, whose variables choose no folder here.
 */
export function nodePlaces(
  env: NodeJS.ProcessEnv = {},
  inProject: (folder: string) => boolean = () => false,
): string[] {
  const moved = MANAGERS.flatMap((m) => {
    const folder = env[m.env]
    return folder && isAbsolute(folder) && !inProject(folder)
      ? [`${shellWord(folder)}/${m.installs}`]
      : []
  })
  const usual = MANAGERS.flatMap((m) => m.homes.map((h) => `"$HOME/${h}"/${m.installs}`))
  return [...moved, ...SYSTEM_PLACES, ...usual]
}

/**
 * Folders above a project that hold much else, so a Node under one isn't the project's for that.
 * Neither is the home folder, `/` or any folder the home folder is in. Every other folder above the
 * one a command or a client started in counts as the project's, since nothing marks where a
 * project begins.
 */
export const SHARED_FOLDERS = [
  '/usr',
  '/usr/local',
  '/opt',
  '/opt/homebrew',
  '/opt/local',
  '/home',
  '/home/linuxbrew',
  '/Users',
  '/var',
  '/srv',
  '/mnt',
  '/media',
  '/Volumes',
  '/nix',
  '/run',
] as const

/** What goes into the script. */
export interface FindNode {
  /** The version of Avow writing it. */
  version: string
  /** The Node tried first, or null for a script that only looks. */
  node: string | null
  places: readonly string[]
}

/** The word that has the script print the Node it would use and start nothing. */
export const WHICH = '--which'

/**
 * The script, which tries `node` first, then `places`, then the `PATH`. It passes over a `PATH`
 * folder that's relative, or part of the project the client was started in, so a project can't
 * supply the Node that runs beside the agent's key. The rule is `inProjectAt` in `choose-node.ts`,
 * and `find-node.test.ts` holds the two to the same cases. It passes over a version manager's shim
 * too, since one can download a Node when it runs.
 */
export function findNodeScript({ version, node, places }: FindNode): string {
  const { major, minor } = MIN_NODE
  const body = `# Starts Avow's MCP server with a Node that can run it, so the server keeps starting after Node is
# upgraded or moved. An MCP client runs this file. It downloads nothing and writes nothing.
# Avow wrote it, and npx avow-sandbox@latest update writes it again.

HOME=\${HOME:-/nonexistent}
which=
if [ "\${1:-}" = ${WHICH} ]; then
  which=1
  shift
elif [ ! -f "\${1:-}" ]; then
  echo "Avow's server is missing at \${1:-the path this was given}. Run npx avow-sandbox@latest update to put it back, which changes no agent." >&2
  exit 1
fi

# This script's own commands come from the system, whatever PATH the client has. The server gets
# the client's PATH back.
given=\${PATH:-}
PATH=/usr/bin:/bin:/run/current-system/sw/bin

# Prints the file a path names once every link on the way is followed.
real() {
  at=$1
  links=0
  while [ -L "$at" ]; do
    links=$((links + 1))
    [ "$links" -le 40 ] || return 1
    to=$(readlink "$at") || return 1
    case $to in
      /*) at=$to ;;
      *) at=$(dirname "$at")/$to ;;
    esac
  done
  [ -f "$at" ] || return 1
  folder=$(cd -P "$(dirname "$at")" 2>/dev/null && pwd -P) || return 1
  printf '%s\\n' "\${folder%/}/$(basename "$at")"
}

# Whether a file came with a project: under node_modules, in a Python virtual environment, under
# the folder this runs in or under one above it. The home folder, the folders it's in and shared
# ones such as /usr/local are no project themselves.
home=$(cd -P "$HOME" 2>/dev/null && pwd -P)
in_project() {
  case $1 in
    */node_modules/*) return 0 ;;
  esac
  [ -f "\${1%/*/*}/pyvenv.cfg" ] && return 0
  here=$(pwd -P)
  runs_in=1
  while [ -n "$here" ]; do
    ours=1
    case $home/ in
      "$here"/*) ours= ;;
    esac
    case $here in
      ${SHARED_FOLDERS.join(' | ')}) ours=$runs_in ;;
    esac
    if [ -n "$ours" ]; then
      case $1 in
        "$here"/*) return 0 ;;
      esac
    fi
    runs_in=
    here=\${here%/*}
  done
  return 1
}

# Runs the server with the Node named first, when it's Node itself, starts and is new enough.
try() {
  node=$1
  shift
  [ -f "$node" ] && [ -x "$node" ] || return 0
  # A shim is a manager's own program under Node's name, and can download a Node when it runs.
  case $node in
    */shims/*) return 0 ;;
  esac
  file=$(real "$node") || return 0
  case \${file##*/} in
    node | nodejs | node[0-9]* | node-[0-9]*) ;;
    *) return 0 ;;
  esac
  case $file in
    */shims/*) return 0 ;;
  esac
  "$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > ${major} || (a === ${major} && b >= ${minor}) ? 0 : 1)' </dev/null >/dev/null 2>&1 || return 0
  if [ -n "$which" ]; then
    printf '%s\\n' "$node"
    exit 0
  fi
  PATH=$given
  exec "$node" "$@"
}

${node === null ? '' : `try ${shellWord(node)} "$@"\n`}${places.length === 0 ? '' : `for node in \\\n  ${places.join(' \\\n  ')}\ndo\n  try "$node" "$@"\ndone\n`}
set -f
IFS=:
for dir in $given; do
  case $dir in
    /*)
      if in_project "$dir/node"; then continue; fi
      file=$(real "$dir/node") || continue
      if in_project "$file"; then continue; fi
      try "$dir/node" "$@"
      ;;
  esac
done

echo "Avow's server needs Node ${major}.${minor} or later, and this computer has none it could find outside this project. Install it from https://nodejs.org, then restart this app." >&2
exit 1
`
  return seal('finder', version, body)
}
