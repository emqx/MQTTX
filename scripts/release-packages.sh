#!/usr/bin/env bash
# Check all packages of a release: release-packages.sh <directory> [upload]
# With "upload", also copy them to the draft of the version's tag and, for stable versions, to the CDN.
set -euo pipefail
export LC_ALL=C

version=$(jq -r .version package.json)
tag=v$version
cd "$1"

feeds=(latest{,-linux,-linux-arm64,-mac}.yml)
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
      [[ $(openssl dgst -sha512 -binary "$name" | openssl base64 -A) == "$sha512" ]] || fail "$feed does not match $name"
    done <<< "$entries"
  done
  sha256sum "${feeds[@]}" "${packages[@]}" | sort -k2 > SHA256SUMS
  cat SHA256SUMS
}

is_draft() {
  [[ $(gh release view "$tag" --json isDraft --jq .isDraft) == true ]] || fail "$tag is already published"
}

copy_to_draft() {
  local missing options=()
  [[ $version != *-* ]] || options=(--prerelease)
  gh release view "$tag" > /dev/null ||
    gh release create "$tag" --draft --verify-tag --title "$tag" --notes '' "${options[@]}"
  is_draft
  gh release upload "$tag" --clobber "${feeds[@]}" "${packages[@]}"
  missing=$(comm -23 <(sort SHA256SUMS) \
    <(gh release view "$tag" --json assets --jq '.assets[] | "\(.digest | ltrimstr("sha256:"))  \(.name)"' | sort))
  [[ -z $missing ]] || fail "The draft does not have these files: $missing"
}

copy_to_cdn() {
  local name
  for name in "$@"; do
    aws s3 cp --only-show-errors "$name" "s3://$AWS_S3_BUCKET/MQTTX/$tag/$name"
  done
  for name in "$@"; do
    curl -fsSL --retry 8 --retry-all-errors -o ../from-cdn "https://packages.emqx.io/MQTTX/$tag/$name" ||
      fail "Could not read $name from the CDN"
    cmp "$name" ../from-cdn || fail "The CDN has a different $name. After a rebuild, invalidate /MQTTX/$tag/* and run this job again"
  done
}

check
if [[ ${2:-} == upload ]]; then
  copy_to_draft
  if [[ $version != *-* ]]; then
    # Updates and checksums must never point to files that are not there yet.
    copy_to_cdn "${packages[@]}"
    copy_to_cdn "${feeds[@]}"
    copy_to_cdn SHA256SUMS
  fi
  is_draft
  gh release upload "$tag" --clobber SHA256SUMS
fi
