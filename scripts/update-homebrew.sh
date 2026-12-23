#!/usr/bin/env bash
# Point the Homebrew formula to the latest release, test it, and push it to the tap.
set -euo pipefail

tag=$(gh release view --repo emqx/MQTTX --json tagName --jq .tagName)
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 1
if [[ $GITHUB_EVENT_NAME == release && $tag != "$GITHUB_REF_NAME" ]]; then
  echo "::error::The latest release changed"
  exit 1
fi
sums=$(gh release download "$tag" --repo emqx/MQTTX --pattern SHA256SUMS --output -)
brew tap emqx/mqttx
cd "$(brew --repository emqx/mqttx)"
formula=Formula/mqttx-cli.rb

for arch in arm64 x64; do
  file=mqttx-cli-macos-$arch.tar.gz
  sha256=$(awk -v file="$file" '$2 == file {print $1}' <<< "$sums")
  TAG=$tag FILE=$file SHA256=$sha256 perl -0pi -e \
    's|/v[^/"]+/\Q$ENV{FILE}\E"(\s+sha256 ")\w+"|/$ENV{TAG}/$ENV{FILE}"$1$ENV{SHA256}"|' "$formula"
  if [[ ${#sha256} != 64 ]] || ! grep -qF "/$tag/$file\"" "$formula" || ! grep -qF "\"$sha256\"" "$formula"; then
    echo "::error::Could not update $file in the formula"
    exit 1
  fi
done
sed -i.bak '/^  revision /d' "$formula"
rm "$formula.bak"

if git diff --quiet; then
  echo "The formula already has $tag"
  exit 0
fi
git diff
brew install emqx/mqttx/mqttx-cli
brew test emqx/mqttx/mqttx-cli
git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit -qam "mqttx-cli ${tag#v}"
git push "https://x-access-token:$TAP_TOKEN@github.com/emqx/homebrew-mqttx.git" HEAD:main
