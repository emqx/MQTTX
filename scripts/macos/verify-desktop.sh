#!/usr/bin/env bash
# Verify the Desktop packages for this machine's CPU: verify-desktop.sh <directory> <arm64|x64>
# With SIGN_IDENTITY=- (pull requests) only the Apple signature and notarization checks are skipped.
set -euo pipefail

directory=$1
arch=$2
version=$(node -p "require('./package.json').version")
suffix=$([[ $arch == arm64 ]] && echo -arm64 || true)
work=$(mktemp -d)
mount=

cleanup() {
  # The helper processes outlive the app for a moment, and still write to its profile.
  pkill -9 -f "$work/" || true
  [[ -z $mount ]] || hdiutil detach -quiet -force "$mount" || true
  for _ in {1..10}; do
    rm -rf "$work" 2> /dev/null && return
    sleep 1
  done
  echo "::warning::Could not remove $work"
}
trap cleanup EXIT

fail() {
  echo "::error::$1"
  exit 1
}

sha512() {
  openssl dgst -sha512 -binary "$directory/$1" | openssl base64 -A
}

# Write the only valid latest-mac.yml for these packages, and compare the whole file with it.
verify_metadata() {
  local name intel=MQTTX-$version-mac.zip
  {
    printf 'version: %s\nfiles:\n' "$version"
    for name in "$intel" "MQTTX-$version-arm64-mac.zip" "MQTTX-$version.dmg" "MQTTX-$version-arm64.dmg"; do
      printf '  - url: %s\n    sha512: %s\n    size: %s\n' "$name" "$(sha512 "$name")" "$(stat -f %z "$directory/$name")"
    done
    # Older clients only read these two fields.
    printf 'path: %s\nsha512: %s\n' "$intel" "$(sha512 "$intel")"
    grep -xE "releaseDate: '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z'" "$directory/latest-mac.yml" || echo 'a valid releaseDate'
  } > "$work/latest-mac.yml"
  diff "$work/latest-mac.yml" "$directory/latest-mac.yml" || fail 'latest-mac.yml does not describe these packages'
}

# A blockmap lists the size and BLAKE2b checksum of every chunk of its package.
verify_blockmap() {
  python3 - "$directory/$1" << 'EOF' || fail "$1.blockmap does not match its package"
import base64, gzip, hashlib, json, sys

[entry] = json.loads(gzip.open(sys.argv[1] + '.blockmap').read())['files']
assert len(entry['sizes']) == len(entry['checksums'])
with open(sys.argv[1], 'rb') as package:
    for size, checksum in zip(entry['sizes'], entry['checksums']):
        chunk = package.read(size)
        assert base64.b64encode(hashlib.blake2b(chunk, digest_size=18).digest()).decode() == checksum
    assert not package.read(1)
EOF
}

verify_gatekeeper() {
  local result
  result=$(spctl --assess -vv "$@" 2>&1) || fail "Gatekeeper rejected ${*: -1}: $result"
  grep -qxF 'source=Notarized Developer ID' <<< "$result" || fail "Unexpected Gatekeeper result: $result"
}

verify_app() {
  local app=$1 profile=$2 executable=$1/Contents/MacOS/MQTTX app_pid file checked=0
  [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist") == "$version" ]] ||
    fail "$app is not version $version"

  codesign --verify --deep --strict "$app"
  # The helpers, frameworks and libraries each have their own signature. The native modules are
  # inside app.asar, which the app's signature seals, and are loaded below.
  while IFS= read -r -d '' file; do
    [[ $(file -b "$file") == Mach-O* ]] || continue
    [[ $(lipo -archs "$file") == "${arch/x64/x86_64}" ]] || fail "$file is not built for $arch"
    [[ $SIGN_IDENTITY == - ]] || codesign --verify --strict -R="$requirement" "$file" || fail "$file has the wrong signature"
    checked=$((checked + 1))
  done < <(find "$app" -type f -print0)
  ((checked > 1)) || fail "Found no helpers or frameworks in $app"
  echo "Checked $checked binaries"

  if [[ $SIGN_IDENTITY != - ]]; then
    codesign --verify -R="$requirement" "$app"
    xcrun stapler validate "$app"
    verify_gatekeeper --type execute "$app"
  fi

  ELECTRON_RUN_AS_NODE=1 "$executable" -e '
    const assert = require("assert")
    const [root, arch] = process.argv.slice(1)
    assert.strictEqual(process.arch, arch)
    assert.strictEqual(typeof require(root + "/node_modules/@napi-rs/keyring").Entry, "function")
    const { Database } = require(root + "/node_modules/sqlite3")
    new Database(":memory:").get("SELECT 1 AS ok", (error, row) => {
      assert.ifError(error)
      assert.strictEqual(row.ok, 1)
      console.log("Loaded sqlite3 and keyring on " + process.arch)
    })' "$app/Contents/Resources/app.asar" "$arch"

  # The page and its database only appear when the main and renderer processes both start.
  "$executable" --user-data-dir="$profile" --remote-debugging-port=9222 --use-mock-keychain > "$profile.log" 2>&1 &
  app_pid=$!
  for _ in {1..60}; do
    kill -0 "$app_pid" 2> /dev/null || break
    if [[ $(curl -fs http://127.0.0.1:9222/json/list) == *'"url": "app://'* && -n $(find "$profile" -name MQTTX.db -size +0) ]]; then
      # Catch crashes right after startup.
      sleep 5
      kill -9 "$app_pid" || break
      wait "$app_pid" 2> /dev/null || true
      echo "Started $app"
      return
    fi
    sleep 1
  done
  cat "$profile.log"
  fail "$app did not start"
}

requirement="anchor apple generic and certificate leaf[subject.CN] = \"$SIGN_IDENTITY\""

dmg=MQTTX-$version$suffix.dmg
zip=MQTTX-$version$suffix-mac.zip
verify_metadata
verify_blockmap "$dmg"
verify_blockmap "$zip"

if [[ $SIGN_IDENTITY != - ]]; then
  codesign --verify --strict -R="$requirement" "$directory/$dmg"
  xcrun stapler validate "$directory/$dmg"
  verify_gatekeeper --type open --context context:primary-signature "$directory/$dmg"
fi
mkdir "$work/mount" "$work/dmg" "$work/zip"
hdiutil attach -verify -readonly -nobrowse -mountpoint "$work/mount" "$directory/$dmg" > /dev/null
mount=$work/mount
ditto "$mount/MQTTX.app" "$work/dmg/MQTTX.app"
hdiutil detach -force "$mount" > /dev/null
mount=
ditto -x -k "$directory/$zip" "$work/zip"

mkdir "$work/dmg-profile" "$work/zip-profile"
verify_app "$work/dmg/MQTTX.app" "$work/dmg-profile"
verify_app "$work/zip/MQTTX.app" "$work/zip-profile"
