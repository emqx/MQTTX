#!/usr/bin/env bash
# Import the Developer ID certificate and the notarytool credentials into a temporary keychain.
# Later steps only need MACOS_KEYCHAIN, so the raw secrets stay in the step that runs this script.
set -euo pipefail

for name in MACOS_CERT_P12_BASE64 MACOS_CERT_PASSWORD MACOS_NOTARY_APPLE_ID MACOS_NOTARY_TEAM_ID MACOS_NOTARY_PASSWORD; do
  if [[ -z ${!name:-} ]]; then
    echo "::error::$name is missing. Add it to the macos-release environment."
    exit 1
  fi
done

keychain="$RUNNER_TEMP/mqttx-signing.keychain-db"
certificate="$RUNNER_TEMP/mqttx-signing.p12"
password=$(uuidgen)
echo "::add-mask::$password"
trap 'rm -f "$certificate"' EXIT
# Set this first so that the cleanup step also runs after a partial setup.
echo "MACOS_KEYCHAIN=$keychain" >> "$GITHUB_ENV"

security create-keychain -p "$password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$password" "$keychain"

(umask 077 && base64 -d <<< "$MACOS_CERT_P12_BASE64" > "$certificate")
# -x keeps the private key from being exported again.
security import "$certificate" -k "$keychain" -P "$MACOS_CERT_PASSWORD" -x -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" > /dev/null

# codesign and electron-builder look identities up through the search list.
search_list=("$keychain")
while IFS= read -r line; do
  search_list+=("$(sed -E 's/^ *"(.*)"$/\1/' <<< "$line")")
done < <(security list-keychains -d user)
security list-keychains -d user -s "${search_list[@]}"

if ! security find-identity -v -p codesigning "$keychain" | grep -qF "\"$SIGN_IDENTITY\""; then
  echo "::error::The certificate does not contain a valid '$SIGN_IDENTITY' identity."
  exit 1
fi

# This also checks the credentials with Apple, before any long build starts.
xcrun notarytool store-credentials mqttx --keychain "$keychain" --apple-id "$MACOS_NOTARY_APPLE_ID" \
  --team-id "$MACOS_NOTARY_TEAM_ID" --password "$MACOS_NOTARY_PASSWORD"
