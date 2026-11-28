#!/usr/bin/env bash
# Stop hook: before an agent finishes a turn, if there are uncommitted changes
# under src/, run lint + typecheck + unit tests. If any fail, block the stop
# (exit 2) and surface the failing output so the agent fixes it before stopping.
# No src/ changes => exit 0 immediately (skips pure Q&A turns).
# After MAX_ATTEMPTS failures in one session it lets the stop through, so a
# failure the agent can't fix (flaky test, broken env) can't re-wake it forever.
set -uo pipefail

MAX_ATTEMPTS=3
input="$(cat)"
session="$(printf '%s' "$input" | tr -d '\n' | sed -n 's/.*"session_id"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')"
attempts_file="${TMPDIR:-/tmp}/claude-verify-${session:-unknown}"

cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null)}" 2>/dev/null || exit 0

# Nothing to verify if src/ has no pending changes.
if [ -z "$(git status --porcelain -- src 2>/dev/null)" ]; then
  rm -f "$attempts_file"
  exit 0
fi

report=""
failed=0

check() {
  local name="$1"
  shift
  local output
  if ! output="$("$@" 2>&1)"; then
    failed=1
    report="${report}
=== ${name} FAILED (${*}) ===
${output}
"
  fi
}

check "ESLint" npx eslint src
check "TypeScript typecheck" npx tsc -b
check "Unit tests" npx vitest run

if [ "$failed" -eq 1 ]; then
  attempts=$(( $(cat "$attempts_file" 2>/dev/null || echo 0) + 1 ))
  echo "$attempts" > "$attempts_file"
  if [ "$attempts" -gt "$MAX_ATTEMPTS" ]; then
    # Let this stop through, but re-arm for the next turn's failures.
    rm -f "$attempts_file"
    exit 0
  fi
  {
    echo "Pre-stop verification failed. Fix the following before finishing this turn:"
    echo "$report"
  } >&2
  exit 2
fi

rm -f "$attempts_file"
exit 0
