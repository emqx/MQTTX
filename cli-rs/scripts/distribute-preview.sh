#!/usr/bin/env bash
# Keep the asset names and manifest order identical at every stage.
set -euo pipefail
root=$(cd "$(dirname "$0")/../.." && pwd)
assets=(mqttx-cli-rs-{linux,macos}-{x64,arm64} mqttx-cli-rs-win-{x64,arm64}.exe)
files=("${assets[@]}" SHA256SUMS)

check_files() {
  diff -u <(printf '%s\n' "$@" | sort) <(ls -1A | sort)
}

check_tag() {
  [[ $GH_REPO == emqx/MQTTX && $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+-preview-rs\.[0-9]+$ ]] || exit 1
  [[ $GITHUB_REF_NAME == "cli-rs-v$VERSION" ]] || exit 1
}

# Recheck the publication event after the website approval as well as before S3.
check_published() {
  check_tag
  [[ $GITHUB_EVENT_NAME == release ]] || exit 1
  test "$(gh api "repos/$GH_REPO/commits/refs/tags/$GITHUB_REF_NAME" --jq .sha)" = "$GITHUB_SHA"
  gh api "repos/$GH_REPO/releases/tags/$GITHUB_REF_NAME" |
    jq -e --arg tag "$GITHUB_REF_NAME" --slurpfile event "$GITHUB_EVENT_PATH" '
      def assets: [.assets[] | {id, name, digest}] | sort_by(.name);
      $event[0].release as $published |
      .id == $published.id and .tag_name == $tag and $published.tag_name == $tag and
      .draft == false and .prerelease == true and .published_at != null and
      $published.draft == false and $published.prerelease == true and
      assets == ($published | assets)
    ' >/dev/null
}

case $1 in
  bundle)
    cd dist
    check_files "${assets[@]}"
    # Each native runner verified the signature and tested these exact bytes.
    for asset in mqttx-cli-rs-macos-{x64,arm64}; do
      sha256sum "$asset" | cmp - "../verified/$asset.sha256" || {
        echo "::error::Missing or mismatched native verification for $asset" >&2
        exit 1
      }
    done
    sha256sum "${assets[@]}" > SHA256SUMS
    sha256sum --check SHA256SUMS
    ;;
  draft)
    check_tag
    cd dist
    check_files "${files[@]}"
    sha256sum "${assets[@]}" | cmp - SHA256SUMS
    node "$root/scripts/stage-release.js" preview "$VERSION" "${assets[@]}"
    ;;
  upload)
    check_published
    gh release download "$GITHUB_REF_NAME" --dir dist
    cd dist
    check_files "${files[@]}"
    # Recreate the manifest from known names. Pin all seven files to the event.
    sha256sum "${assets[@]}" | cmp - SHA256SUMS
    jq -er '.release.assets[] | "\(.digest | ltrimstr("sha256:"))  \(.name)"' "$GITHUB_EVENT_PATH" |
      sort > ../published.sha256
    sha256sum "${files[@]}" | sort | diff -u ../published.sha256 -
    bash "$root/scripts/release-upload.sh" "mqttx-cli-rs/v$VERSION" "${files[@]}"
    ;;
  register)
    check_published
    bash "$root/scripts/release-register.sh"
    ;;
  *) echo 'Expected bundle, draft, upload or register' >&2; exit 1 ;;
esac
