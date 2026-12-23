#!/usr/bin/env bash
# Verify the Desktop packages for this machine's CPU: verify-desktop.sh <directory> <arm64|x64>
# With SIGN_IDENTITY=- (pull requests) only the Apple signature and notarization checks are skipped.
set -euo pipefail

directory=$1
arch=$2
version=$(node -p "require('./package.json').version")
suffix=$([[ $arch == arm64 ]] && echo -arm64 || true)
work=$(mktemp -d)
app_pid=
mount=

cleanup() {
  [[ -z $app_pid ]] || kill "$app_pid" 2> /dev/null || true
  [[ -z $mount ]] || hdiutil detach -quiet -force "$mount" || true
  rm -rf "$work"
}
trap cleanup EXIT

fail() {
  echo "::error::$1"
  exit 1
}

verify_metadata() {
  local name=$1 sha512
  [[ -s $directory/$name.blockmap ]] || fail "$name.blockmap is missing"
  sha512=$(openssl dgst -sha512 -binary "$directory/$name" | openssl base64 -A)
  grep -A2 -F "url: $name" "$directory/latest-mac.yml" > "$work/entry"
  grep -qF "sha512: $sha512" "$work/entry" || fail "$name does not match the SHA-512 in latest-mac.yml"
  grep -qxF "    size: $(stat -f %z "$directory/$name")" "$work/entry" || fail "$name does not match the size in latest-mac.yml"
}

verify_gatekeeper() {
  local result
  result=$(spctl --assess -vv "$@" 2>&1) || fail "Gatekeeper rejected ${*: -1}: $result"
  grep -qxF 'source=Notarized Developer ID' <<< "$result" || fail "Unexpected Gatekeeper result: $result"
}

verify_app() {
  local app=$1 profile=$2 executable=$1/Contents/MacOS/MQTTX
  [[ $(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' "$app/Contents/Info.plist") == "$version" ]] ||
    fail "$app is not version $version"
  [[ $(lipo -archs "$executable") == "${arch/x64/x86_64}" ]] || fail "$app is not built for $arch"

  if [[ $SIGN_IDENTITY == - ]]; then
    # Unsigned arm64 apps cannot start. Sign this copy only, to test the package contents.
    codesign --force --deep --sign - "$app"
  else
    codesign --verify --deep --strict -R="$requirement" "$app"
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
      app_pid=
      echo "Started $app"
      return
    fi
    sleep 1
  done
  cat "$profile.log"
  fail "$app did not start"
}

team=$(sed -nE 's/.*\(([A-Z0-9]+)\)$/\1/p' <<< "$SIGN_IDENTITY")
requirement="anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = \"$team\""

dmg=MQTTX-$version$suffix.dmg
zip=MQTTX-$version$suffix-mac.zip
verify_metadata "$dmg"
verify_metadata "$zip"

hdiutil verify "$directory/$dmg" > /dev/null
if [[ $SIGN_IDENTITY != - ]]; then
  codesign --verify --strict -R="$requirement" "$directory/$dmg"
  xcrun stapler validate "$directory/$dmg"
  verify_gatekeeper --type open --context context:primary-signature "$directory/$dmg"
fi
mkdir "$work/mount" "$work/dmg" "$work/zip"
hdiutil attach -readonly -nobrowse -mountpoint "$work/mount" "$directory/$dmg" > /dev/null
mount=$work/mount
ditto "$mount/MQTTX.app" "$work/dmg/MQTTX.app"
hdiutil detach -force "$mount" > /dev/null
mount=
ditto -x -k "$directory/$zip" "$work/zip"

mkdir "$work/dmg-profile" "$work/zip-profile"
verify_app "$work/dmg/MQTTX.app" "$work/dmg-profile"
verify_app "$work/zip/MQTTX.app" "$work/zip-profile"
