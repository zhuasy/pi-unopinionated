#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'HELP'
Usage: ./install.sh [options]

Install or refresh Pi, the root package and your profile.

  --dry-run       Preview changes without installing or writing configuration
  -h, --help      Show this help

Set PI_CODING_AGENT_DIR to choose a profile (default: ~/.pi/agent).
Set NO_COLOR=1 to disable the interactive display.
HELP
}

preview=false managed=false
for arg in "$@"; do
  case "$arg" in
    -h|--help) usage; exit 0 ;;
    --managed) managed=true ;;
    --dry-run) preview=true ;;
    --minimal|--skip-rex|--skip-browser) ;; # Older setup commands.
    *) printf 'Unknown option: %s\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

root=$(cd "$(dirname "$0")" && pwd)
phase=preflight
step() { phase=$1; printf '\n%s\n' "$phase"; }
fail() { printf '\n%s: %s\n' "$phase" "$1" >&2; exit 1; }
trap 'printf "\npi-unopinionated stopped at: %s. Fix the error above and rerun ./install.sh.\n" "$phase" >&2' ERR
if ! command -v node >/dev/null || ! command -v npm >/dev/null ||
   ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)'; then
  fail 'Install Node.js 22.19+ and npm first (macOS: brew install node).'
fi
# The view runs this same installer with piped output. No terminal escape
# sequences, interactive prompts or extra dependencies in the plain path.
if [[ -t 1 && -t 2 && ${TERM:-dumb} != dumb && -z ${NO_COLOR:-} && -z ${CI:-} ]]; then
  exec node "$root/scripts/install-ui.mjs" "$root/install.sh" "$@"
fi
export PI_CODING_AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
export npm_config_update_notifier=false
prefix=$(npm prefix -g --logs-max=0)
original_path=$PATH
if ! $managed; then export PATH="$prefix/bin:$PATH"; fi
pi_version=1.12.0
npm_flags=(--ignore-scripts --no-audit --no-fund --loglevel=error)

if $preview; then echo 'pi-unopinionated • preview only'; else echo 'pi-unopinionated'; fi
printf '  Profile   %s\n  Checkout  %s\n  Node      %s\n' "$PI_CODING_AGENT_DIR" "$root" "$(node --version)"
# Run the same conflict and settings checks before any npm installs.
profile_cmd=(node "$root/scripts/install-packages.mjs")
if $managed; then profile_cmd+=(--managed); fi
profile_plan=$("${profile_cmd[@]}" --dry-run)

step '1/3  Pi CLI'
if command -v pi >/dev/null; then
  if $preview; then
    printf '  Would use Pi at %s\n' "$(command -v pi)"
  else
    version=$(pi --version)
    printf '  Keeping Pi %s (%s)\n' "$version" "$(command -v pi)"
  fi
elif $preview; then
  echo "  Would install Pi $pi_version under $prefix"
else
  npm install -g "${npm_flags[@]}" "@earendil-works/pi-coding-agent@$pi_version" ||
    fail "Cannot install Pi under $prefix. Check network access and use a writable npm prefix."
  pi --version
fi

step '2/3  Root package'
if $managed; then
  echo '  Installed by Pi.'
else
  # Do not prune the test toolchain from a development checkout.
  deps=--omit=dev
  if [[ -f "$root/node_modules/typescript/package.json" ]]; then deps=--include=dev; fi
  if $preview; then
    echo "  Would install locked dependencies in $root ($deps)."
  else
    npm ci --prefix "$root" "$deps" "${npm_flags[@]}"
  fi
fi

step '3/3  Pi profile'
if $preview; then
  echo "$profile_plan"
  printf '\nPreview complete. No changes made. Run again without --dry-run to apply.\n'
  exit 0
fi
mkdir -p "$HOME/Temp"
"${profile_cmd[@]}"
printf '\nPi is ready.\n'
if [[ $(PATH="$original_path" command -v pi || :) != "$(command -v pi)" ]]; then
  printf '  Add the npm bin directory to your shell: export PATH=%q:$PATH\n' "$prefix/bin"
fi
if [[ $PI_CODING_AGENT_DIR != "$HOME/.pi/agent" ]]; then
  printf '  Start: PI_CODING_AGENT_DIR=%q pi\n' "$PI_CODING_AGENT_DIR"
else
  echo '  Start: pi'
fi
echo '  In Pi: /login if needed, or /reload if Pi is already running.'
