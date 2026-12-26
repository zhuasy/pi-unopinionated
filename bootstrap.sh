#!/bin/sh
# Keep execution below the function definitions so a partial download can't start setup.
set -eu

fail() { echo "pi-unopinionated: $*" >&2; exit 1; }

install_pi() {
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/pi-unopinionated.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  curl -fsSL --connect-timeout 10 --max-time 60 https://pi.dev/install.sh -o "$tmp/pi.sh"
  # Keep Pi's interactive install prompts, but don't launch Pi before setup.
  bash -o pipefail -c 'sh "$1" | cat' sh "$tmp/pi.sh"
}

main() {
  for arg do
    case "$arg" in
      --minimal|--skip-browser|--skip-rex) ;;
      -h|--help) echo 'Usage: sh bootstrap.sh'; return ;;
      *) fail "Unknown option: $arg. Use --help for install options." ;;
    esac
  done
  if [ -t 1 ] && [ -t 2 ] && [ "${TERM:-dumb}" != dumb ] && [ -z "${NO_COLOR:-}" ] && [ -z "${CI:-}" ]; then
    printf '\n  \033[1mpi-unopinionated\033[38;5;121m_\033[0m   \033[38;5;81m↓\033[0m  GitHub setup\n\n'
  fi
  for cmd in git curl bash; do
    command -v "$cmd" >/dev/null || fail "Install $cmd and retry."
  done
  export PI_CODING_AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
  root="$PI_CODING_AGENT_DIR/git/github.com/zhuasy/pi-unopinionated"
  if [ -e "$root" ] || [ -L "$root" ]; then
    [ -d "$root/.git" ] && [ ! -L "$root" ] || fail "Not a Pi checkout: $root"
    origin=$(git -C "$root" config --get remote.origin.url || :)
    case "$origin" in
      https://github.com/zhuasy/pi-unopinionated|https://github.com/zhuasy/pi-unopinionated.git) ;;
      *) fail "Unexpected checkout at $root. Not updating it." ;;
    esac
    changes=$(git -C "$root" status --porcelain)
    [ -z "$changes" ] || fail "Local changes in $root. Save them before updating."
  fi
  source=git:github.com/zhuasy/pi-unopinionated
  for entry in extensions/compact-ui.ts extensions/pi-web.ts extensions/codex-web; do
    if [ -e "$PI_CODING_AGENT_DIR/$entry" ] || [ -L "$PI_CODING_AGENT_DIR/$entry" ]; then
      fail "Found $entry. Use ./install.sh in your existing checkout or choose a separate PI_CODING_AGENT_DIR."
    fi
  done

  # Pi's managed launcher can use its own Node even when the shell cannot.
  node_bin="${XDG_DATA_HOME:-$HOME/.local/share}/pi-node/current/bin"
  if [ -x "$node_bin/node" ]; then PATH="$node_bin:$PATH"; fi
  if [ -e "$PI_CODING_AGENT_DIR/settings.json" ] || [ -L "$PI_CODING_AGENT_DIR/settings.json" ]; then
    command -v node >/dev/null || fail 'Node is required to check existing settings before setup.'
    # Check for conflicts before installing Pi or letting it rewrite settings.
    node --input-type=module - "$source" <<'JS'
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// Keep in sync with scripts/install-packages.mjs.
function githubRepo(source) {
  const spec = source.trim().toLowerCase();
  const host = /^(?:(?:git\+)?(?:https?|ssh|git):\/\/)?(?:[^/]+@)?(?:www\.)?github\.com(?::\d+)?[/:]+/;
  const repo = spec.replace(/^git:(?!\/\/)\s*/, '').replace(host, '').replace(/^github:/, '');
  if (repo === spec) return; // Don't treat a local owner/repo path as git:owner/repo.
  return repo.split(/[@#?]|\/tree\//, 1)[0].replace(/\/+$/, '').replace(/\.git$/, '');
}
const providers = new Set(['zhuasy/pi-better-devin-auth', 'zhuasy/pi-morph', 'abhi-reducto/pi-morph']);
const dir = process.env.PI_CODING_AGENT_DIR;
const file = join(dir, 'settings.json');
const stat = lstatSync(file, { throwIfNoEntry: false });
if (stat) {
  if (!stat.isFile()) throw Error('Not replacing a symlink or special file: ' + file);
  const settings = JSON.parse(readFileSync(file, 'utf8'));
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw Error('Expected a settings object');
  const source = process.argv[2];
  const target = githubRepo(source);
  const packages = settings.packages ?? [];
  if (!Array.isArray(packages)) throw Error('Expected a package list in ' + file);
  let registered = false;
  for (const entry of packages) {
    const name = typeof entry === 'string' ? entry : entry?.source;
    if (typeof name !== 'string') throw Error('Invalid package in ' + file);
    const repo = githubRepo(name);
    if (repo === target) {
      if (registered || name !== source || (typeof entry !== 'string' && Object.keys(entry).length > 1))
        throw Error('Conflicting, pinned or filtered pi-unopinionated registration; review packages before setup');
      registered = true;
    }
    if (providers.has(repo)) throw Error('Independent provider already installed: ' + repo + '; review packages before setup');
    const local = name.startsWith('file:') ? resolve(fileURLToPath(name))
      : name.startsWith('~/') ? resolve(process.env.HOME, name.slice(2)) : resolve(dir, name);
    if (existsSync(join(local, 'packages/tools/context/history.ts')) ||
        (local.endsWith('/packages') && existsSync(join(local, 'tools/context/history.ts'))))
      throw Error('Local pi-unopinionated package already registered. Update that checkout or use a separate PI_CODING_AGENT_DIR.');
  }
  if (!registered) {
    mkdirSync(join(dir, 'backups'), { recursive: true });
    const backup = join(dir, 'backups', 'before-pi-install-' + Date.now() + '.json');
    copyFileSync(file, backup, constants.COPYFILE_EXCL);
    console.log('Settings backup:', backup);
  }
}
JS
  fi
  if ! command -v pi >/dev/null && [ ! -x "$PI_CODING_AGENT_DIR/bin/pi" ]; then
    install_pi
    if [ -x "$node_bin/node" ]; then PATH="$node_bin:$PATH"; fi
  fi
  if ! command -v pi >/dev/null; then
    PATH="$PI_CODING_AGENT_DIR/bin:$PATH"
    command -v pi >/dev/null || fail 'Pi not found. Check the installer output, restart your shell and retry.'
    echo "For future sessions, put $PI_CODING_AGENT_DIR/bin on PATH."
  fi
  command -v npm >/dev/null && node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)
  ' ||
    fail 'Existing Pi needs Node.js 22.19+ and npm. Run the installer at https://pi.dev first.'

  npm_config_ignore_scripts=true pi install "$source" --no-approve
  [ -f "$root/install.sh" ] || fail "Pi did not install the package at $root."
  bash "$root/install.sh" --managed "$@"
}

main "$@"
