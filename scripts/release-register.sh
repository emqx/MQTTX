#!/usr/bin/env bash
# Only run after the published assets have been verified, including after approval.
set -euo pipefail
: "${TOKEN:?}"
[[ $GITHUB_EVENT_NAME == release && $GH_REPO == emqx/MQTTX ]] || exit 1
if [[ $GITHUB_REF_NAME =~ ^cli-rs-v[0-9]+\.[0-9]+\.[0-9]+-preview-rs\.[0-9]+$ ]]; then
  body=$(jq -nc --arg repo "$GH_REPO" --arg tag "$GITHUB_REF_NAME" '{$repo, $tag, product:"mqttx-cli-rs"}')
else
  [[ $GITHUB_REF_NAME =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
  body=$(jq -nc --arg repo "$GH_REPO" --arg tag "$GITHUB_REF_NAME" '{$repo, $tag}')
fi

# curl can truncate its own output file before retrying. A pipe would keep
# the first error body and make a successful retry look like two responses.
response=$(mktemp)
trap 'rm -f "$response"' EXIT
curl -sS --fail-with-body --retry 3 --max-time 120 -H "token: $TOKEN" --output "$response" --json "$body" \
  https://www.emqx.com/api/v1/github_releases
if [[ $GITHUB_REF_NAME == cli-rs-v* ]]; then
  # A skipped pre-release can be reported as HTTP 200 with a message in data.
  jq -es 'length == 1 and (.[0] | .success == true and .code == 200 and .data == true)' "$response" >/dev/null || {
    echo "::error::Website did not register $GITHUB_REF_NAME" >&2
    exit 1
  }
fi
