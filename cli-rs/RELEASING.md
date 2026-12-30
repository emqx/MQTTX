# Releasing a Rust CLI preview

Each preview has its own Cargo version, Git tag and GitHub pre-release.
The installed name stays `mqttx`. Node remains the default. Track release checks in
[#2294](https://github.com/emqx/MQTTX/issues/2294). The first release record is
[#2243](https://github.com/emqx/MQTTX/issues/2243).

## What runs when

| Trigger | macOS checks | Result |
| --- | --- | --- |
| Pull request | Ad hoc signatures on both architectures | Actions artifacts only |
| Manual run on `main` | Developer ID and Apple notarization | Actions artifacts only |
| Push `cli-rs-v<version>` on a reviewed main commit | Developer ID and Apple notarization | Draft GitHub pre-release |
| Publish the pre-release | Verify the seven published files without rebuilding | S3 upload, then website registration after approval |

Both releases use the same signing, draft, upload and registration scripts.
The regular release stages files on the CDN before publication. A preview
writes to its own S3 prefix only after a maintainer publishes the draft.

## Rehearse on main

1. Check the workflows on the candidate commit. The regular package build
   in `release.yaml` listens for `v*` tags. A `cli-rs-v*` pre-release must
   skip stable publication, Desktop lint and the Desktop and Node CLI unit
   tests. Only the Rust workflow should distribute the preview.
2. Set `package.version` in `cli-rs/Cargo.toml` and refresh the crate entry in
   `Cargo.lock`. For example, `0.1.0-preview-rs.1` maps to
   `cli-rs-v0.1.0-preview-rs.1`. Increment the preview number for a new build.
3. Run [Rust CLI preview](../.github/workflows/cli_rs_preview.yaml) manually on
   the reviewed main commit. In Actions, open the waiting run, check the
   commit and choose **Review deployments** → **macos-release** → **Approve and deploy**.
   One approval covers both CLI architectures. Record the commit, workflow run,
   Rust toolchain and any skipped checks.

The workflow builds with locked dependencies on native x64 and arm64 runners
for Ubuntu 22.04 (glibc), macOS 15 and Windows. The signing runner submits
both macOS binaries to Apple. Separate native runners verify the signatures,
notarization and architecture, then run the package tests on the signed bytes.
Each native runner records the verified binary's SHA256 and checks it again
after the package tests. The bundle job requires both records and checks the
downloaded files against them before creating `SHA256SUMS`. The records stay
in Actions and do not add files to the release.

Record the run URL, commit and both macOS digests from the bundle job summary
in [#2294](https://github.com/emqx/MQTTX/issues/2294). Match the digests to
the two entries in that run's manifest. Repeat this check on the tag run,
which signs a fresh build. A PR run only verifies ad hoc signatures.

The combined `rust-preview-<version>` artifact must contain the six
[platform files](README.md) and `SHA256SUMS`. Verify with
`sha256sum -c SHA256SUMS` on Linux or `shasum -a 256 -c SHA256SUMS`
on macOS. Restore execute permission on downloaded Unix binaries.

## Verify the candidate

Only the validated tag build sets `MQTTX_CLI_RS_RELEASE_TAG` to the matching
`cli-rs-v<version>` when compiling the binary. A signed manual rehearsal
also needs to refuse self-update. Each native build runs a disposable upgrade
using its staged executable. Package tests reject the version request through
a local proxy, verify the expected build eligibility and check that the
executable and profile survive. Run `mqttx check` against the public service
after registration. Test a public upgrade on a disposable copy once two
published versions support the command.

- Check both version flags, command help and the [package tests](../tests/cli/README.md#test-a-release-binary)
  on each platform. Run the [Windows console checks](../tests/cli/README.md#windows-package-check)
  for interactive input and Ctrl+C.
- On a clean Mac, download the signed candidate in a browser and keep its
  quarantine attributes. Verify the checksum and run
  `codesign --verify --strict --check-notarization -R=notarized ./mqttx-cli-rs-macos-arm64`
  (use `x64` on Intel). Restore the execute bit and run `--version` and `--help`
  from Terminal. Stop if Gatekeeper blocks launch. Test the installer separately.
- Run the live tests on an isolated EMQX broker over TCP and TLS with MQTT 3.1.1
  and 5.0. Exercise the six connection, publish and subscribe commands, then
  run `simulate` and check the topic and payload at a subscriber. Verify
  `ls --scenarios` and offline previews using each packaged executable.
  Keep the test home separate from personal broker credentials.
- With Node.js off the executable search path, preview a built-in scenario,
  [the ES module example](examples/sensor.mjs) and a CommonJS generator.
  Check local imports and a preinstalled package. Verify the embedded Faker
  license and record binary sizes alongside the previous preview.
- On an idle test broker, record the PUBLISH counter before and after a bounded
  `bench pub` run for each QoS. For example, use 16 clients, `-im 0.5 -L 10003`
  and `-rp 0`. Record the broker version, transport, CPU time, peak RSS and elapsed
  time. Investigate missing, duplicate, failed or unknown results before proceeding.
- Exercise the [staged installers](https://github.com/emqx/mqttx-site/tree/main/scripts/install)
  with temporary directories. Check default stable, fresh preview, pinning,
  upgrade, switch back, PATH conflicts and an invalid download. A failure must
  leave the previous executable working.

## Distribution prerequisites

- Confirm the website accepts published GitHub pre-releases for `mqttx-cli-rs`.
  It must remove the `cli-rs-v` tag prefix, store `0.1.0-preview-rs.1` unchanged
  and use `mqttx-cli-rs/v0.1.0-preview-rs.1/` for S3 and CDN downloads.
  Strip only a leading `v` from website versions. Keep the `v` inside `preview`.
  Index the six filenames and `SHA256SUMS` separately for each version.
- Check the existing AWS Actions secrets (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
  `AWS_DEFAULT_REGION`, `AWS_S3_BUCKET`) allow reading and creating objects under
  the new prefix. The protected `macos-release` environment must allow the
  `main` branch and `cli-rs-v*` tags alongside the existing stable tags.
  Reuse its signing credentials and `EMQX_RELEASE_API_TOKEN`.
- Run `yarn test:build` and `bash cli-rs/scripts/test-distribution.sh` from
  the repository root. The local fixtures cover both release channels, upload
  retries, changed assets and skipped website registrations.

## Draft, review and publish

1. After approval, confirm the tested commit appears in `git log --first-parent origin/main`.
   A merged branch tip can lack changes made on main. Tag the tested main commit
   with `cli-rs-v<version>` and push that tag only. Approve signing for the tag run
   as in the rehearsal. The workflow rebuilds and retests all six files, then
   creates a draft pre-release and downloads its assets for verification.
   Check the tag run and its own digests. Stop if the tag or release already
   exists. Inspect a partial draft before retrying and never move a published tag.
2. Review the draft's commit, assets, checksums, examples and unsupported features.
   Verify that pre-release is selected and latest is disabled. Publish manually.
   Confirm the existing stable release is still latest and no other release job
   has added assets. Download the public files and verify the digests again.
3. Watch the `distribute` job triggered by publishing the pre-release. It
   checks the seven public files against the publication event, copies them
   to S3 under `mqttx-cli-rs/v<version>/` and reads back each file.
4. Review the upload result and approve `macos-release` for the `register` job.
   It rechecks the tag, release and asset IDs and digests before sending the
   product, repository and original GitHub tag to the website. A skipped
   registration fails the job even if the API returns HTTP 200. Record the
   tag, HTTP status and confirmation from the job log. The stable workflow
   warns on an unconfirmed successful HTTP response. Neither path logs the
   response body.
5. Check the [preview list](https://www.emqx.com/api/v1/all_version?product=mqttx-cli-rs)
   contains `v<version>` and the [stable list](https://www.emqx.com/api/v1/all_version?product=MQTTX)
   is unchanged. Fetch all seven files from
   `https://www.emqx.com/{en,zh}/downloads/mqttx-cli-rs/v<version>/` for both
   regions. Compare the manifest with the published GitHub file and verify every digest.
6. Deploy the two installers, compare their served contents with the reviewed
   scripts and repeat the [installation checks](../INSTALL.md#rust-preview) in
   disposable environments. Test an unqualified stable install, opt-in, pinning
   and switching back before announcing either preview command.

If distribution fails, fix the cause and rerun the failed job on the original
publication event. Existing S3 objects must match byte for byte. For conflicting
files or a bad preview, stop, direct users to stable or a known good pinned
version and publish a new version. Restore the previous installers if needed.
Leave the stable version feed, npm, Homebrew and Docker unchanged.
