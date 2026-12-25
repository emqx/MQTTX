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
status=0
http=$(curl -sS --fail-with-body --retry 3 --max-time 120 -H "token: $TOKEN" \
  --output "$response" --write-out '%{http_code}' --json "$body" \
  https://www.emqx.com/api/v1/github_releases) || status=$?

# Log only the validated tag and outcome. A skipped release can return HTTP 200.
if (( status != 0 )); then
  echo "::error::Website registration failed for $GITHUB_REF_NAME (HTTP $http, curl $status)" >&2
  exit "$status"
elif jq -es 'length == 1 and (.[0] | .success == true and .code == 200 and .data == true)' "$response" >/dev/null 2>&1; then
  echo "Website registration confirmed for $GITHUB_REF_NAME (HTTP $http)"
elif [[ $GITHUB_REF_NAME == cli-rs-v* ]]; then
  echo "::error::Website did not register $GITHUB_REF_NAME (HTTP $http)" >&2
  exit 1
else
  # Preserve the regular release's existing HTTP-only acceptance rule.
  echo "::warning::Website registration unconfirmed for $GITHUB_REF_NAME (HTTP $http)" >&2
fi
