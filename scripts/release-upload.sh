#!/usr/bin/env bash
# Upload a single group of files. The caller decides when to promote feeds and checksums.
set -euo pipefail
: "${AWS_S3_BUCKET:?}"
prefix=$1
shift
[[ $prefix =~ ^MQTTX/v[0-9]+\.[0-9]+\.[0-9]+$ || $prefix =~ ^mqttx-cli-rs/v[0-9]+\.[0-9]+\.[0-9]+-preview-rs\.[0-9]+$ ]] || exit 1
download=$(mktemp)
trap 'rm -f "$download"' EXIT
for file in "$@"; do
  [[ $file != */* && -f $file ]] || exit 1
  object=(--bucket "$AWS_S3_BUCKET" --key "$prefix/$file")
  # Stable packages can be large. Skip an existing upload and compare it
  # locally, then check the whole group through the CDN in stage-release.js.
  if [[ $prefix == MQTTX/* ]]; then
    if aws s3api head-object "${object[@]}" >/dev/null 2>"$download"; then
      aws s3api get-object "${object[@]}" "$download" >/dev/null
      cmp "$file" "$download"
      continue
    fi
    grep -q '(404)' "$download" || { cat "$download" >&2; exit 1; }
  fi
  # A conditional PUT also protects against concurrent uploads. A preview
  # retry can reuse an existing object only after comparing every byte.
  if ! aws s3api put-object "${object[@]}" --body "$file" --if-none-match '*' >/dev/null; then
    [[ $prefix == mqttx-cli-rs/* ]] || exit 1
  fi
  if [[ $prefix == mqttx-cli-rs/* ]]; then
    aws s3api get-object "${object[@]}" "$download" >/dev/null
    cmp "$file" "$download"
  fi
done
