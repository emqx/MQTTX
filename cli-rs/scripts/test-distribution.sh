#!/usr/bin/env bash
# Exercise the publication boundary without AWS credentials or network access.
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/distribute-preview.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cd "$root"
mkdir bin dist bucket verified
export PATH="$PWD/bin:$PATH" FIXTURES="$PWD" GITHUB_EVENT_PATH="$PWD/event.json"
export VERSION=0.1.0-preview-rs.1 AWS_S3_BUCKET=fixtures TOKEN=test GH_REPO=emqx/MQTTX
export GITHUB_REF_NAME="cli-rs-v$VERSION" GITHUB_EVENT_NAME=release GITHUB_SHA=commit

cat > bin/gh <<'MOCK'
#!/usr/bin/env bash
set -eu
case $* in
  "api repos/$GH_REPO/commits/refs/tags/$GITHUB_REF_NAME --jq .sha") echo commit ;;
  "api repos/$GH_REPO/releases/tags/$GITHUB_REF_NAME") cat "$FIXTURES/current.json" ;;
  "release download $GITHUB_REF_NAME --dir dist") cp -R "$FIXTURES/published" dist ;;
  *) exit 1 ;;
esac
MOCK
cat > bin/aws <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ "$1 $3 $4 $5" == 's3api --bucket fixtures --key' ]] || exit 1
[[ $6 == mqttx-cli-rs/v0.1.0-preview-rs.1/* ]] || exit 1
file=${6##*/}
case $2 in
  put-object)
    [[ "$7 $8 $9 ${10}" == "--body $file --if-none-match *" ]] || exit 1
    [[ ! -e "$FIXTURES/bucket/$file" ]] || exit 1
    cp "$file" "$FIXTURES/bucket/$file"
    echo "$file" >> "$FIXTURES/uploads" ;;
  get-object) cp "$FIXTURES/bucket/$file" "$7" ;;
  *) exit 1 ;;
esac
MOCK
cat > bin/curl <<'MOCK'
#!/usr/bin/env bash
set -eu
test "$(wc -l < "$FIXTURES/uploads")" -eq 7
test "$(tail -1 "$FIXTURES/uploads")" = SHA256SUMS
[[ "$*" == *'token: test'* ]] || exit 1
while [[ $1 != --json ]]; do
  if [[ $1 == --output ]]; then output=$2; fi
  if [[ $1 == --write-out ]]; then test "$2" = '%{http_code}'; fi
  shift
done
[[ $3 == https://www.emqx.com/api/v1/github_releases ]] || exit 1
jq -e '. == {repo:"emqx/MQTTX",tag:"cli-rs-v0.1.0-preview-rs.1",product:"mqttx-cli-rs"}' <<< "$2" >/dev/null
echo synced >> "$FIXTURES/calls"
# On a retry curl rewinds --output, but an error sent to stdout stays there.
if [[ -n ${output:-} ]]; then
  cp "$FIXTURES/response" "$output"
  printf '%s' "${MOCK_HTTP:-200}"
  exit "${MOCK_EXIT:-0}"
else
  echo '{"code":503,"success":false}'
  cat "$FIXTURES/response"
fi
MOCK
chmod +x bin/aws bin/curl bin/gh

reject() {
  if bash "$script" "$1" > log 2>&1; then
    echo "Unexpected success: $2" >&2
    exit 1
  fi
}

files=(mqttx-cli-rs-{linux,macos}-{x64,arm64} mqttx-cli-rs-win-{x64,arm64}.exe)
for name in "${files[@]}"; do echo "$name" > "dist/$name"; done
for asset in mqttx-cli-rs-macos-{x64,arm64}; do
  reject bundle "missing macOS verification"
  grep -q "Missing or mismatched native verification for $asset" log
  (cd dist && shasum -a 256 "$asset") > "verified/$asset.sha256"
done
for asset in mqttx-cli-rs-macos-{x64,arm64}; do
  echo changed >> "dist/$asset"
  reject bundle "changed bytes for $asset"
  grep -q "Missing or mismatched native verification for $asset" log
  echo "$asset" > "dist/$asset"
done
test ! -e dist/SHA256SUMS
bash "$script" bundle
mv dist published

release_event() (
  cd published
  sha256sum "${files[@]}" SHA256SUMS | jq -Rn '
    {release:{id:1,tag_name:"cli-rs-v0.1.0-preview-rs.1",prerelease:true,draft:false,published_at:"today",
    assets:([inputs | split("  ") | {digest:("sha256:" + .[0]),name:.[1]}] | to_entries | map(.value + {id:.key}))}}'
)
release_event > "$GITHUB_EVENT_PATH"
jq .release event.json > current.json

# Each upload runs on a fresh runner.
upload() (
  cd "$(mktemp -d "$root/attempt.XXXXXX")"
  bash "$script" upload
)
reject_upload() {
  if upload > log 2>&1; then
    echo "Unexpected success: $1" >&2
    exit 1
  fi
}

asset=mqttx-cli-rs-macos-arm64
GITHUB_SHA=moved reject_upload "tag moved"
GITHUB_EVENT_NAME=pull_request reject_upload "not a release"
echo corrupt >> "published/$asset"
release_event > mismatch.json
jq .release mismatch.json > current.json
GITHUB_EVENT_PATH="$PWD/mismatch.json" reject_upload "manifest disagrees with a published binary"
jq .release event.json > current.json
cp published/SHA256SUMS manifest
(cd published && sha256sum "${files[@]}" > SHA256SUMS)
reject_upload "binaries and manifest replaced after publication"
mv manifest published/SHA256SUMS
echo "$asset" > "published/$asset"
touch published/extra
reject_upload "extra file"
rm published/extra
mv "published/$asset" missing
reject_upload "missing file"
mv missing "published/$asset"
test ! -e uploads
test ! -e calls

echo changed > "bucket/$asset"
reject_upload "conflicting existing object"
test "$(cat "bucket/$asset")" = changed
test ! -e bucket/SHA256SUMS
rm "bucket/$asset"
upload
upload
diff -r published bucket
test ! -e calls

jq '.release.id = 2 | .release' event.json > current.json
reject register "release replaced during approval"
jq '.release.assets[0].id = 99 | .release' event.json > current.json
reject register "asset replaced during approval"
test ! -e calls
jq .release event.json > current.json
echo '{"code":200,"success":true,"data":{"msg":"The tag is a prerelease."}}' > response
reject register "website skipped registration"
grep -Fq "Website did not register $GITHUB_REF_NAME (HTTP 200)" log
if grep -q 'The tag is a prerelease' log; then
  echo 'Unexpected website response body in logs' >&2
  exit 1
fi
test "$(wc -l < calls)" -eq 1
echo '{"code":503}{"code":200,"success":true,"data":true}' > response
reject register "multiple responses in one body"
echo '{"code":200,"success":true,"data":true}' > response
bash "$script" register > log
grep -Fq "Website registration confirmed for $GITHUB_REF_NAME (HTTP 200)" log
MOCK_HTTP=503 MOCK_EXIT=22 reject register "HTTP error with a stale success body"
grep -Fq "Website registration failed for $GITHUB_REF_NAME (HTTP 503, curl 22)" log
test "$(wc -l < calls)" -eq 4
