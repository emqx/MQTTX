#!/usr/bin/env bash
# Run only after a maintainer publishes the verified draft. Never rebuild release files.
set -euo pipefail
: "${AWS_S3_BUCKET:?}" "${MQTTX_RELEASE_SYNC_URL:?}" "${MQTTX_RELEASE_SYNC_TOKEN:?}"
[[ $VERSION =~ ^[0-9]+\.[0-9]+\.[0-9]+-preview-rs\.[0-9]+$ ]]
[[ $MQTTX_RELEASE_SYNC_URL =~ ^https://[a-zA-Z0-9.-]+\.emqx\.com/api/v1/github_releases$ ]]

cd dist
assets=(mqttx-cli-rs-{linux,macos}-{x64,arm64} mqttx-cli-rs-win-{x64,arm64}.exe)
files=("${assets[@]}" SHA256SUMS)
diff -u <(printf '%s\n' "${files[@]}" | sort) <(ls -1A | sort)
# Recreate the manifest from known names instead of trusting paths in a download.
sha256sum "${assets[@]}" | cmp - SHA256SUMS
# The publication event also pins the manifest and all binaries across retries.
jq -er --arg tag "cli-rs-v$VERSION" '
  .release | select(.tag_name == $tag and .prerelease and (.draft == false)) |
  .assets[] | "\(.digest | ltrimstr("sha256:"))  \(.name)"
' "$GITHUB_EVENT_PATH" | sort > ../published.sha256
sha256sum "${files[@]}" | sort | diff -u ../published.sha256 -

# Write the checksum file last. A retry may reuse identical files, never replace them.
for file in "${files[@]}"; do
  key="mqttx-cli-rs/v$VERSION/$file"
  if ! aws s3api put-object --bucket "$AWS_S3_BUCKET" --key "$key" \
      --body "$file" --if-none-match '*' > /dev/null; then
    echo "Checking for an identical existing object at $key"
  fi
  aws s3api get-object --bucket "$AWS_S3_BUCKET" --key "$key" "../$file.download" > /dev/null
  cmp "$file" "../$file.download"
done

# The website can return HTTP 200 with data.msg when it skipped a pre-release.
payload=$(jq -nc --arg tag "cli-rs-v$VERSION" \
  '{repo: "emqx/MQTTX", tag: $tag, product: "mqttx-cli-rs"}')
curl --fail --silent --show-error --max-time 90 --header "token: $MQTTX_RELEASE_SYNC_TOKEN" \
  --header 'Content-Type: application/json' --data "$payload" "$MQTTX_RELEASE_SYNC_URL" |
  jq -es 'length == 1 and (.[0] | .success == true and .code == 200 and .data == true)' >/dev/null || {
    echo "::error::Website registration failed. Check preview support and the release sync configuration."
    exit 1
  }
