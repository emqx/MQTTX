#!/usr/bin/env bash
# Golden-output check: Node and native `sub` print the same thing for the same messages.
# usage: scripts/compare-output.sh [port]   (EMQX on 127.0.0.1:<port>; needs cli/dist and target/release)
set -u
cd "$(dirname "$0")/.."
PORT=${1:-1883}
# An empty HOME keeps ~/.mqttx-cli/config out of both editions.
export HOME=$(mktemp -d)
NODE="node scripts/node-mqttx.js"; NATIVE=./target/release/mqttx
OUT=$(mktemp -d); fail=0
# Strip colors and times; clean output is JSON, so compare it with sorted keys
# (Node keeps the broker's property order on the wire, native uses a fixed order).
normalize() {
  local text; text=$(sed -E 's/\x1b\[[0-9;]*m//g; s/received_at: [0-9TZ:.-]+/received_at: <time>/')
  if [ "${text:0:1}" = "{" ]; then printf '%s\n' "$text" | jq -S .; else printf '%s\n' "$text"; fi
}
run_case() { # name, sub args..., -- , pub args...
  local name=$1; shift; local sub=() pub=()
  while [ "$1" != "--" ]; do sub+=("$1"); shift; done; shift; pub=("$@")
  # Clear retained messages left by earlier runs.
  for ed in nodejs native; do $NATIVE pub -h 127.0.0.1 -p "$PORT" -t "cmp/$name/$ed" -m "" -r >/dev/null 2>&1; done
  for ed in nodejs native; do
    local bin=$NATIVE; [ $ed = nodejs ] && bin=$NODE
    ( timeout 3 $bin sub -h 127.0.0.1 -p "$PORT" -t "cmp/$name/$ed" ${sub[@]+"${sub[@]}"} > "$OUT/$name.$ed" 2>&1 & )
  done
  sleep 1.2
  for ed in nodejs native; do $NATIVE pub -h 127.0.0.1 -p "$PORT" -t "cmp/$name/$ed" "${pub[@]}" >/dev/null 2>&1; done
  sleep 2.2
  sed -i.bak "s#cmp/$name/nodejs#cmp/$name/X#g" "$OUT/$name.nodejs"; sed -i.bak "s#cmp/$name/native#cmp/$name/X#g" "$OUT/$name.native"
  if ! grep -q "cmp/$name/X" "$OUT/$name.nodejs" || ! grep -q "cmp/$name/X" "$OUT/$name.native"; then
    echo "FAIL  $name (no message received)"; fail=1; return
  fi
  if diff <(normalize < "$OUT/$name.nodejs") <(normalize < "$OUT/$name.native") > "$OUT/$name.diff"; then
    echo "PASS  $name"
  else
    echo "DIFF  $name"; sed 's/^/      /' "$OUT/$name.diff"; fail=1
  fi
}
run_case text            -- -m hello -q 1
run_case user-props      -- -m hello -up "k: v" -up "k2: v2"
run_case retain-qos1 -q 1 -- -m kept -q 1 -r
run_case hex       -f hex    -- -m hello-world
run_case base64    -f base64 -- -m hello
run_case json      -f json   -- -m '{"a":1,"b":[true,null],"big":12345678901234567890}'
run_case clean     --output-mode clean -- -m hello -q 1 -up "k: v" -ct text/plain -e 60
run_case clean-v311 --output-mode clean -V 3.1.1 -- -m hello -V 3.1.1
run_case large-20kb -- -m "$(head -c 20000 /dev/zero | tr "\\0" x)"
exit $fail
