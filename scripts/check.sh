#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

# Exercise a clean Pi profile, even inside a live Rex child.
mkdir -p "$HOME/Temp"
sandbox=$(mktemp -d "$HOME/Temp/pi-check-XXXXXX")
trap 'rm -rf "$sandbox"' EXIT
export HOME="$sandbox" PI_CODING_AGENT_DIR="$sandbox/agent"
unset PI_REX_AGENT_SOCKET PI_REX_CHILD PI_AGENT_PLACEMENT PI_CONTEXT_FOLDS PI_CONTEXT_HISTORY
unset PI_JOBS PI_CHOOSER PI_DEVIN_QUOTA
mkdir -p "$HOME/Temp"

# Forward focused runs to Node, including --test-name-pattern and file paths.
if (( $# )); then
  node --import tsx --test "$@"
  exit
fi

# Collect all failures in one run without hiding a failed check from the caller.
failed=()
run() {
  local label=$1
  shift
  printf '\n== %s ==\n' "$label"
  "$@" || failed+=("$label")
}
run 'Types' tsc -p tsconfig.json
run 'Devin formatting' prettier --check packages/pi-better-devin-auth
run 'Tests' node --import tsx --test tests/*.test.* packages/*/tests/*.test.ts packages/tools/web/tests/*.test.mjs
if (( ${#failed[@]} )); then
  printf 'Failed: %s\n' "${failed[@]}" >&2
  exit 1
fi
