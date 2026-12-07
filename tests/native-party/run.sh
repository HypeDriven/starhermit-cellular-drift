#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
output=${1:-"$root/evidence/native-party"}
mkdir -p "$output/alpha" "$output/beta"
output=$(cd "$output" && pwd)
runtime=${STARHERMIT_RUNTIME:?Run on a K3s StarHermit runtime job}
state=$(mktemp -d)
host=
guest=
cleanup() {
  if [[ -n "$guest" ]]; then kill "$guest" 2>/dev/null || true; fi
  if [[ -n "$host" ]]; then kill "$host" 2>/dev/null || true; fi
  rm -rf "$state"
}
trap cleanup EXIT
cd "$root"
export LP_NUM_THREADS=2
export STARHERMIT_LOCAL_PLATFORM_PORT=47473
export STARHERMIT_LOCAL_STATE="$state/local-state.json"
play() {
  local role=$1
  STARHERMIT_RENDER_CHECK_PNG="$output/$role" "$runtime" . --render-check --dev --local-platform \
    --player "$role" --quality quantum --no-motion-blur --script "$root/tests/native-party/$role.play"
}
play alpha > "$output/alpha.log" 2>&1 &
host=$!
for ((attempt=0; attempt<150; attempt++)); do
  if grep -q 'local platform: serving' "$output/alpha.log" || ! kill -0 "$host" 2>/dev/null; then break; fi
  sleep .1
done
if ! grep -q 'local platform: serving' "$output/alpha.log"; then cat "$output/alpha.log"; exit 1; fi
play beta > "$output/beta.log" 2>&1 &
guest=$!
result=0
wait "$guest" || result=1
guest=
wait "$host" || result=1
host=
tail -n 35 "$output/alpha.log" "$output/beta.log"
exit "$result"
