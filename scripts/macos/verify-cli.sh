#!/usr/bin/env bash
# Verify the downloaded artifact on a native runner without signing credentials.
set -euo pipefail
: "${SIGN_IDENTITY:?}"
binary=$1
arch=$2
test "$(lipo -archs "$binary")" = "${arch/x64/x86_64}"
codesign --verify --strict "$binary"
if [[ $SIGN_IDENTITY == - ]]; then
  [[ $GITHUB_EVENT_NAME == pull_request ]] || exit 1
else
  codesign --verify --strict --check-notarization \
    -R="notarized and anchor apple generic and certificate leaf[subject.CN] = \"$SIGN_IDENTITY\"" "$binary"
fi
