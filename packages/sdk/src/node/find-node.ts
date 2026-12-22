import { shellWord } from './shell-words.js'

/**
 * The script an MCP client runs on macOS and Linux to start Avow's server. A client's settings
 * would otherwise name one Node by its full path, which goes when nvm or Homebrew replaces that
 * version, and an app opened from the macOS Dock has a `PATH` that holds neither. The script finds a
 * Node that can run the server each time, downloads nothing and writes nothing.
 */

/** The oldest Node the server runs on, as `engines` in the package says it. */
export const MIN_NODE = { major: 22, minor: 12 } as const

/**
 * Where Node usually lives, as patterns the shell expands: the system's and Homebrew's own, then
 * each version manager's installed versions. They name the installs themselves and never a
 * manager's shim, which can download a version when it runs.
 */
export const NODE_PLACES: readonly string[] = [
  '/opt/homebrew/bin/node',
  '/usr/local/bin/node',
  '/home/linuxbrew/.linuxbrew/bin/node',
  '/usr/bin/node',
  '/opt/homebrew/opt/node*/bin/node',
  '/usr/local/opt/node*/bin/node',
  '"$NVM_DIR"/versions/node/*/bin/node',
  '"$HOME"/.local/share/fnm/node-versions/*/installation/bin/node',
  '"$HOME/Library/Application Support/fnm"/node-versions/*/installation/bin/node',
  '"$HOME"/.fnm/node-versions/*/installation/bin/node',
  '"$HOME"/.volta/tools/image/node/*/bin/node',
  '"$HOME"/.asdf/installs/nodejs/*/bin/node',
  '"$HOME"/.local/share/mise/installs/node/*/bin/node',
  '"$HOME"/.nodenv/versions/*/bin/node',
  '"$HOME"/.nodebrew/current/bin/node',
  '"$HOME"/.nix-profile/bin/node',
]

/**
 * The script, which tries `node` first, the one that ran the command that set the client up, then
 * `places`, then the `PATH`. `PATH` comes last, and a relative folder in it or one inside
 * `node_modules` is passed over, so a project a client was started in can't supply the Node that
 * runs beside the agent's key.
 */
export function findNodeScript(node: string, places: readonly string[] = NODE_PLACES): string {
  const { major, minor } = MIN_NODE
  return `#!/bin/sh
# Starts Avow's MCP server with a Node that can run it, so the server keeps starting after Node is
# upgraded or moved. An MCP client runs this file. It downloads nothing and writes nothing.
# Avow wrote it, and npx avow-sandbox@latest init writes it again.

HOME=\${HOME:-/nonexistent}
NVM_DIR=\${NVM_DIR:-$HOME/.nvm}

if [ ! -f "\${1:-}" ]; then
  echo "Avow's server is missing at \${1:-the path this was given}. Run npx avow-sandbox@latest init to put it back." >&2
  exit 1
fi

# Runs the server with the Node named first, when that Node starts and is new enough.
try() {
  node=$1
  shift
  [ -f "$node" ] && [ -x "$node" ] || return 0
  "$node" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > ${major} || (a === ${major} && b >= ${minor}) ? 0 : 1)' </dev/null >/dev/null 2>&1 || return 0
  exec "$node" "$@"
}

try ${shellWord(node)} "$@"
${places.length === 0 ? '' : `for node in \\\n  ${places.join(' \\\n  ')}\ndo\n  try "$node" "$@"\ndone\n`}
set -f
IFS=:
for dir in $PATH; do
  case $dir in
    */node_modules | */node_modules/*) ;;
    /*) try "$dir/node" "$@" ;;
  esac
done

echo "Avow's server needs Node ${major}.${minor} or later, and this computer has none it could find. Install it from https://nodejs.org, then restart this app." >&2
exit 1
`
}
