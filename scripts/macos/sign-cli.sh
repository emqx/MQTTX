#!/usr/bin/env bash
# Sign both architectures on the protected runner. Never execute the binaries here.
set -euo pipefail
: "${SIGN_IDENTITY:?}"
case $1 in
  node) prefix=mqttx-cli; identifier=com.electron.mqttx.cli ;;
  rust) prefix=mqttx-cli-rs; identifier=com.electron.mqttx.cli.rs ;;
  *) echo 'Expected node or rust' >&2; exit 1 ;;
esac

if [[ $SIGN_IDENTITY == - ]]; then
  [[ $GITHUB_EVENT_NAME == pull_request ]] || exit 1
else
  : "${MACOS_KEYCHAIN:?}"
fi

for arch in arm64 x64; do
  binary="release/$prefix-macos-$arch"
  chmod 755 "$binary"
  args=(--force --sign "$SIGN_IDENTITY" --timestamp --options runtime --identifier "$identifier")
  # The standalone Rust CLI doesn't embed V8 or need executable memory exceptions.
  if [[ $1 == node ]]; then
    args+=(--entitlements "scripts/macos/cli-$arch.plist")
  fi
  codesign "${args[@]}" "$binary"
  codesign --verify --strict "$binary"
done
if [[ $SIGN_IDENTITY != - ]]; then
  node scripts/macos/notarize.js "release/$prefix-macos-arm64" "release/$prefix-macos-x64"
fi
