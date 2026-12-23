#!/usr/bin/env bash
# release-packages.sh <directory> [check|stable|test|published]
set -euo pipefail
export LC_ALL=C

version=$(jq -r .version package.json)
mode=${2:-check}
script_dir=$(cd "$(dirname "$0")" && pwd)
cd "$1"
channel=latest
if [[ $version == *-test ]]; then channel='test'; fi
feeds=("$channel"{,-linux,-linux-arm64,-mac}.yml)
packages=("MQTTX-$version"{,-arm64}{.dmg,-mac.zip}{,.blockmap}
  "MQTTX-$version"{,-arm64}.AppImage "MQTTX_$version"_{amd64,arm64}.deb
  "MQTTX-$version".{x86_64,aarch64}.rpm "MQTTX_${version}_amd64.snap"
  "MQTTX-Setup-$version"{,-ia32,-x64}.exe{,.blockmap} "MQTTX-$version"-{ia32,x64}-win.zip
  mqttx-cli-{linux,alpine,macos}-{arm64,x64} mqttx-cli-win-{arm64,x64}.exe
  mqttx-cli-macos-{arm64,x64}.tar.gz mqttx-cli.tar.gz)

fail() {
  echo "::error::$1"
  exit 1
}

check() {
  local feed entries name sha512
  diff <(printf '%s\n' "${feeds[@]}" "${packages[@]}" | sort) <(find . -type f | sed 's|^\./||' | sort) ||
    fail 'Packages are missing (<) or not expected (>)'
  for feed in "${feeds[@]}"; do
    grep -qxF "version: $version" "$feed" || fail "$feed is not for $version"
    entries=$(awk '$2 == "url:" {f = $3} $1 == "path:" {f = $2} $1 == "sha512:" && f {print f, $2; f = ""}' "$feed")
    [[ -n $entries ]] || fail "$feed is empty"
    while read -r name sha512; do
      [[ $name == MQTTX* && $name != */* && -f $name ]] || fail "$feed contains an unknown package"
      [[ $(openssl dgst -sha512 -binary "$name" | openssl base64 -A) == "$sha512" ]] || fail "$feed does not match $name"
    done <<< "$entries"
  done
  sha256sum "${feeds[@]}" "${packages[@]}" | sort -k2 > SHA256SUMS
  cat SHA256SUMS
}

if [[ $mode != published ]]; then
  check
fi
if [[ $mode != check ]]; then
  node "$script_dir/stage-release.js" "$mode" "$version" "${packages[@]}" "${feeds[@]}"
fi
