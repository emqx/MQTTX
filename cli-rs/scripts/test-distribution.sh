#!/usr/bin/env bash
# Exercise the publication boundary without AWS credentials or network access.
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/distribute-preview.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cd "$root"
mkdir bin dist bucket
export PATH="$PWD/bin:$PATH" FIXTURES="$PWD" GITHUB_EVENT_PATH="$PWD/event.json"
export VERSION=0.1.0-preview-rs.1 AWS_S3_BUCKET=fixtures
export MQTTX_RELEASE_SYNC_URL=https://test.emqx.com/api/v1/github_releases MQTTX_RELEASE_SYNC_TOKEN=test

cat > bin/aws <<'MOCK'
#!/usr/bin/env bash
set -eu
[[ "$1 $3 $4 $5" == 's3api --bucket fixtures --key' ]]
[[ $6 == mqttx-cli-rs/v0.1.0-preview-rs.1/* ]]
file=${6##*/}
case $2 in
  put-object)
    [[ "$7 $8 $9 ${10}" == "--body $file --if-none-match *" ]]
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
[[ "$*" == *'token: test'* ]]
while [[ $1 != --data ]]; do shift; done
[[ $3 == "$MQTTX_RELEASE_SYNC_URL" ]]
jq -e '. == {repo:"emqx/MQTTX",tag:"cli-rs-v0.1.0-preview-rs.1",product:"mqttx-cli-rs"}' <<< "$2" >/dev/null
echo synced >> "$FIXTURES/calls"
cat "$FIXTURES/response"
MOCK
chmod +x bin/aws bin/curl
files=(mqttx-cli-rs-{linux,macos}-{x64,arm64} mqttx-cli-rs-win-{x64,arm64}.exe)
(
  cd dist
  for name in "${files[@]}"; do echo "$name" > "$name"; done
  sha256sum "${files[@]}" > SHA256SUMS
)

release_event() (
  cd dist
  sha256sum "${files[@]}" SHA256SUMS | jq -Rn '
    {release:{tag_name:"cli-rs-v0.1.0-preview-rs.1",prerelease:true,draft:false,
    assets:[inputs | split("  ") | {digest:("sha256:" + .[0]),name:.[1]}]}}'
)
release_event > "$GITHUB_EVENT_PATH"

reject() {
  if bash "$script" > log 2>&1; then
    echo "Unexpected success: $1" >&2
    exit 1
  fi
}

asset=mqttx-cli-rs-macos-arm64
echo '{"code":200,"success":true,"data":true}' > response
echo corrupt >> "dist/$asset"
# All seven digests match the event, but the published manifest is stale.
release_event > mismatch.json
GITHUB_EVENT_PATH="$PWD/mismatch.json" reject "manifest disagrees with a published binary"
cp dist/SHA256SUMS manifest
(cd dist && sha256sum "${files[@]}" > SHA256SUMS)
reject "binaries and manifest replaced after publication"
mv manifest dist/SHA256SUMS
echo "$asset" > "dist/$asset"
touch dist/extra
reject "extra file"
rm dist/extra
mv "dist/$asset" missing
reject "missing file"
mv missing "dist/$asset"
test ! -e uploads
test ! -e calls

echo '{"code":200,"success":true,"data":{"msg":"The tag is a prerelease."}}' > response
reject "website skipped registration"
test "$(wc -l < calls)" -eq 1
echo '{"code":200,"success":true,"data":true}' > response
bash "$script"
test "$(wc -l < calls)" -eq 2
echo changed > "bucket/$asset"
reject "conflicting existing object"
test "$(cat "bucket/$asset")" = changed
test "$(wc -l < calls)" -eq 2
