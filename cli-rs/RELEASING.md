# Releasing a Rust CLI preview

Each preview has its own Cargo version, Git tag and GitHub pre-release.
The installed name stays `mqttx`. Node remains the default. Track the first
release and its test evidence in [#2243](https://github.com/emqx/MQTTX/issues/2243).

## Rehearse on main

1. Verify the regular CLI, Desktop and Web release jobs skip `cli-rs-v*`.
   Check the shared checksum and CLI asset wait jobs too. Land the release
   guards on main before merging the draft workflow. Check that the candidate
   commit itself includes the guards.
2. Set `package.version` in `cli-rs/Cargo.toml` and refresh the crate entry in
   `Cargo.lock`. For example, `0.1.0-preview-rs.1` maps to
   `cli-rs-v0.1.0-preview-rs.1`. Increment the preview number for a new build.
3. Run [Rust CLI preview](../.github/workflows/cli_rs_preview.yaml) manually on
   the reviewed main commit. PRs and manual runs produce Actions artifacts only.
   Record the commit, workflow run, Rust toolchain and any skipped checks.

The workflow builds with locked dependencies on native x64 and arm64 runners
for Ubuntu 22.04 (glibc), macOS 15 and Windows. macOS binaries get an ad hoc
signature. This does not provide Developer ID signing or notarization.
The combined `rust-preview-<version>` artifact must contain the six
[platform files](README.md) and `SHA256SUMS`. Verify with
`sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS`
on macOS. Restore execute permission on downloaded Unix binaries.

## Verify the candidate

- Check both version flags, command help and the [package tests](../tests/cli/README.md#test-a-release-binary)
  on each platform. Run the [Windows console checks](../tests/cli/README.md#windows-package-check)
  for interactive input and Ctrl+C.
- Run the live tests on an isolated EMQX broker over TCP and TLS with MQTT 3.1.1
  and 5.0. Check all six commands and match a published marker in a subscriber.
  Keep the test home separate from personal broker credentials.
- On an idle test broker, record the PUBLISH counter before and after a bounded
  `bench pub` run for each QoS. For example, use 16 clients, `-im 0.5 -L 10003`
  and `-rp 0`. Record the broker version, transport, CPU time, peak RSS and elapsed
  time. Investigate missing, duplicate, failed or unknown results before proceeding.
- Exercise the [staged installers](https://github.com/emqx/mqttx-site/tree/main/scripts/install)
  with temporary directories. Check default stable, fresh preview, pinning,
  upgrade, switch back, PATH conflicts and an invalid download. A failure must
  leave the previous executable working.

## Draft, review and publish

1. After approval, confirm the tested commit appears in `git log --first-parent origin/main`.
   A merged branch tip can lack changes made on main. Tag the tested main commit
   with `cli-rs-v<version>` and push that tag only. The workflow rebuilds and retests all six files,
   then creates a draft pre-release and downloads its assets for verification.
   Check the tag run and its own digests. Stop if the tag or release already
   exists. Inspect a partial draft before retrying and never move a published tag.
2. Review the draft's commit, assets, checksums, examples and unsupported features.
   Verify that pre-release is selected and latest is disabled. Publish manually.
   Confirm the existing stable release is still latest and no other release job
   has added assets. Download the public files and verify the digests again.
3. Verify the public GitHub releases list exposes the expected tag. Installers
   choose the highest numeric matching version in the first 100 public releases.
   Deploy both installer scripts, compare their served contents with the reviewed
   files and repeat the [installation checks](../INSTALL.md#rust-preview) in
   disposable environments. Announce the commands only after stable and preview
   both resolve correctly.

If an installer is broken, restore the previously deployed scripts and pause
the announcement. For a bad preview, direct users to the default installer or
a known good pinned preview and publish the fix under a new version. Keep
the stable version API, npm, Homebrew, Docker and mirror feeds unchanged.
