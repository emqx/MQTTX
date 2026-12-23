#!/usr/bin/env bash
# Check every asset of a published GitHub release, then copy them to the CDN: publish-release.sh <tag>
# Pre-releases are checked, but not copied.
set -euo pipefail
shopt -s extglob
export LC_ALL=C

tag=$1
version=${tag#v}
wait_seconds=${WAIT_SECONDS:-30}
work=$(mktemp -d)
mkdir "$work/assets"
cd "$work/assets"

macos=(latest-mac.yml mqttx-cli.tar.gz mqttx-cli-macos-{arm64,x64}{,.tar.gz}
  "MQTTX-$version"{,-arm64}{.dmg,-mac.zip}{,.blockmap})
others=(latest{,-linux,-linux-arm64}.yml
  "MQTTX-$version"{,-arm64}.AppImage "MQTTX_$version"_{amd64,arm64}.deb
  "MQTTX-$version".{x86_64,aarch64}.rpm "MQTTX_${version}_amd64.snap"
  "MQTTX-Setup-$version"{,-ia32,-x64}.exe{,.blockmap} "MQTTX-$version"-{ia32,x64}-win.zip
  mqttx-cli-{linux,alpine}-{arm64,x64} mqttx-cli-win-{arm64,x64}.exe)

fail() {
  echo "::error::$1"
  exit 1
}

names() {
  jq -r ".assets[] | select($1) | .name" ../release.json | sort
}

wait_for_assets() {
  local missing=all
  for _ in {1..120}; do
    if gh api "repos/$GH_REPO/releases/tags/$tag" > ../release.json; then
      missing=$(comm -23 <(printf '%s\n' "${macos[@]}" "${others[@]}" | sort) <(names '.state == "uploaded"') | xargs)
      [[ -n $missing ]] || return 0
    fi
    echo "Waiting for: $missing"
    sleep "$wait_seconds"
  done
  fail "The release has no $missing"
}

check_assets() {
  local name sha512 feed entries early
  jq -r '.assets | sort_by(.name)[] | select(.name != "SHA256SUMS") | "\(.digest | ltrimstr("sha256:"))  \(.name)"' \
    ../release.json > ../SHA256SUMS
  sha256sum --check --strict --quiet ../SHA256SUMS || fail 'A download does not match its digest on GitHub'

  # Only the signed macOS packages and extra files may come from the draft.
  early=$(comm -12 <(printf '%s\n' "${others[@]}" | sort) <(names ".created_at < \"$(jq -r .published_at ../release.json)\"") | xargs)
  [[ -z $early ]] || fail "Not built by this release: $early"
  for name in "${macos[@]}"; do
    gh attestation verify "$name" --repo "$GH_REPO" --source-ref "refs/tags/$tag" \
      --signer-workflow "$GH_REPO/.github/workflows/release_macos.yaml" > /dev/null ||
      fail "$name was not signed by the macOS release workflow for $tag"
  done

  for feed in latest*.yml; do
    grep -qxF "version: $version" "$feed" || fail "$feed is not for $version"
    entries=$(awk '$2 == "url:" {f = $3} $1 == "path:" {f = $2} $1 == "sha512:" && f {print f, $2; f = ""}' "$feed")
    [[ -n $entries ]] || fail "$feed is empty"
    while read -r name sha512; do
      [[ $(openssl dgst -sha512 -binary "$name" | openssl base64 -A) == "$sha512" ]] || fail "$feed does not match $name"
    done <<< "$entries"
  done
}

copy_to_cdn() {
  local name
  for name in "$@"; do
    aws s3 cp --only-show-errors "$name" "s3://$AWS_S3_BUCKET/MQTTX/$tag/$name"
  done
  for name in "$@"; do
    curl -fsSL --retry 8 --retry-all-errors -o ../from-cdn "https://packages.emqx.io/MQTTX/$tag/$name" ||
      fail "Could not read $name from the CDN"
    cmp "$name" ../from-cdn || fail "The CDN has a different $name"
  done
}

wait_for_assets
gh release download "$tag" --repo "$GH_REPO" --dir .
[[ ! -f SHA256SUMS ]] || mv SHA256SUMS ../published
check_assets
[[ ! -f ../published ]] || diff ../published ../SHA256SUMS || fail 'Published files changed. Restore them or release a new version'
mv ../SHA256SUMS .
cat SHA256SUMS

if [[ $(jq .prerelease ../release.json) == false ]]; then
  # Updates and checksums must never point to files that are not there yet.
  copy_to_cdn !(latest*.yml|SHA256SUMS)
  copy_to_cdn latest*.yml
  copy_to_cdn SHA256SUMS
fi
[[ -f ../published ]] || gh release upload "$tag" SHA256SUMS --repo "$GH_REPO"
