# MQTTX CLI for Rust

This preview builds a standalone `mqttx` binary. It uses the crate version in
`Cargo.toml` and requires no Node installation or generated command metadata.

The Rust preview has its own version line. For example, version
`0.1.0-preview-rs.1` uses the Git tag `cli-rs-v0.1.0-preview-rs.1`.
Both `mqttx -v` and `mqttx --version` print the version on the first line.
Use `mqttx --help` to identify the edition and its commands.

Each preview ships single-file binaries and a `SHA256SUMS` file. The names
use `mqttx-cli-rs-{linux,macos,win}-{x64,arm64}`, with `.exe` on Windows.
The first Linux builds require glibc 2.34 or later and are tested on Ubuntu 22.04.
The installed command is `mqttx` on every platform.

## Try a published preview

Node remains the default. Look for a `cli-rs-v` pre-release in
[GitHub Releases](https://github.com/emqx/MQTTX/releases). If none is available,
build from source below. To try a download without changing PATH, save the
file for your platform and `SHA256SUMS` from the same release in a new directory.
For example, on Apple silicon, run these commands in that directory.

```sh
asset=mqttx-cli-rs-macos-arm64
grep "  $asset$" SHA256SUMS | shasum -a 256 -c - &&
  chmod +x "$asset" && "./$asset" --version && "./$asset" --help
```

Published macOS binaries are signed with Developer ID and notarized by Apple.
Pull request artifacts use ad hoc signatures and can trigger a Gatekeeper warning.

On Linux use `sha256sum -c -` with the Linux filename. On Windows compare
`Get-FileHash .\mqttx-cli-rs-win-x64.exe -Algorithm SHA256` with the matching
entry before running the file, using `arm64` for Windows on Arm.
Check for the release version and `MQTTX CLI (Rust preview)` in help.

For the regular `mqttx` command, see [installation and switching](../INSTALL.md#rust-preview).
The installer queries the EMQX website for `mqttx-cli-rs` versions and replaces
its own edition in place. A manual GitHub download can be available before
the website and installers are ready. Both editions read
`~/.mqttx-cli/config`. Only `mqttx init` writes that profile. Check your
broker settings before trying the examples or starting a benchmark.

## Check and update

The first published preview (`0.1.0-preview-rs.1`) predates these commands.
To move off that build, rerun the [preview installer](../INSTALL.md#rust-preview)
once a newer version is listed, or download the new release manually.
Check `mqttx --help` for `check` and `update`.

```sh
mqttx check
mqttx update
mqttx --version
```

`check` reads the [Rust preview feed](https://www.emqx.com/api/v1/all_version?product=mqttx-cli-rs).
It reports the current version and any newer preview. Only official tag builds
can run `update`. This includes manual GitHub downloads as well as installer
copies. Source, PR and rehearsal builds can check for updates.

`update` selects the highest newer Rust preview for this platform. It follows
the executable's symlink and checks the locked file against the running
release's `SHA256SUMS`. If the manifest is unavailable or the file differs,
the upgrade stops. It then stages the download alongside that executable,
checks the SHA256 digest against the release manifest and runs `--version`
before replacement. Set `MQTTX_REGION=cn` for the China mirror. An up-to-date
copy exits successfully. A failed query, check or replacement exits with
status 1. The command leaves PATH, the profile and other installations alone.
Use the installer to pin a version or switch editions. MQTT commands never poll
the version service.

On Windows the running executable moves to `<exe>.mqttx-backup/previous.exe`.
If installing the new copy fails, the updater restores the old one. If
interrupted between moves, restore `previous.exe` manually. After success
the old executable becomes `retired.exe`. Close processes using that version
before the next `mqttx update`, which cleans it up even if no update is due.

## Build and try it

From `cli-rs/`, use a current stable Rust toolchain and a local MQTT broker.

```sh
cargo build --locked --release
cargo test --locked
./target/release/mqttx --version
./target/release/mqttx sub -h 127.0.0.1 -t demo -q 1
# In another terminal
./target/release/mqttx pub -h 127.0.0.1 -t demo -q 1 -m hello
./target/release/mqttx bench pub -h 127.0.0.1 -c 2 -t 'demo/%i' -im 0.5 -L 100
```

Use `mqttx <command> --help` for options. The preview supports MQTT 3.1.1 and
5.0 over TCP and TLS, including custom CAs, mutual TLS and ALPN. Explicit flags
override `[mqtt]` defaults in `~/.mqttx-cli/config`. An unreadable file, a
malformed section header or an invalid effective protocol stops the command
before it connects. Use both `--cert` and `--key` for mutual TLS. Use
`--insecure` only for a local test broker.

| Command | Examples of supported behavior |
| --- | --- |
| `check` | Look for a newer Rust preview without installing it |
| `update` | Verify and replace an official Rust preview in place |
| `init` | Write the shared INI profile |
| `conn` | Credentials, will properties, keepalive and reconnection |
| `pub` | QoS 0–2, retain, MQTT 5 properties, stdin, multiline input and payload formats |
| `sub` | Multiple filters, subscription options, verbose output and JSON messages |
| `bench conn` | Connection count, start interval, client ID templates |
| `bench pub` | Per-client in-flight limit, global message limit, fractional publish intervals |
| `bench sub` | Subscription acknowledgments, incoming message counts and rates |
| `ls --scenarios` | List built-in scenarios and their defaults with `--json` |
| `simulate` | Preview or publish data from built-in devices and trusted JavaScript scenarios |

Common aliases include `-rp` for reconnect period, `-se` for session expiry,
`-im` for message interval, `-up` and `-Cup` for user properties, `-si` for a
subscription identifier and `-Wt` and `-Wm` for the will topic and message.

## Connection defaults and saved commands

Run `mqttx init` to create or replace `~/.mqttx-cli/config`. Both editions use
this INI file. Choose `mqtt` or `mqtts`, enter the broker settings and press
Enter to accept the displayed defaults. Setting `max_reconnect_times = 0`
disables retries. In `[default]`, `output = log` adds UTC timestamps.
`--debug` prints MQTT event names, reason codes and message sizes to stderr.
The version line and `sub --output-mode clean` JSON stay machine-readable.

All seven commands that connect to a broker can save and load a separate
JSON or YAML file. **The saved options and INI file can contain plaintext
MQTT passwords.** Keep these files private and out of version control.
A save runs the requested command, so both lines below publish a message.

```sh
mqttx pub -h 127.0.0.1 -t demo -m hello -so ./local.yaml
mqttx pub -lo ./local.yaml -m goodbye
```

- `-lo` (`--load-options`) and `-so` (`--save-options`) default to
  `./mqttx-cli-options.json`. Use `.yaml` or `.yml` for YAML.
- Explicit flags override the current command's section. Remaining broker
  defaults come from the INI file. Loading a section skips the INI username
  and password. Saved credentials, `--ca`, `--cert`, `--key` and `--insecure`
  apply only when the section specifies `hostname`, `port` and `protocol` and
  none of them change. Supply any overrides for a new broker explicitly.
  Changing the username clears the inherited password.
  An explicit port or retry count overrides even a
  malformed value of that field in the INI profile.
- Saved user properties use Node's object format. Repeated keys are grouped.
  To retain an interleaved order such as `a, b, a`, pass `-up` flags directly.
- Saving replaces just the current section (`conn`, `pub`, `sub`, `benchConn`,
  `benchPub`, `benchSub` or `simulate`) and preserves unrelated sections. Validation
  happens before the save. A later broker refusal still leaves the saved
  options available for the next run. Concurrent saves use an empty sibling
  lock file named `.<filename>.mqttx-lock`. Leave it in place while saving.
- Existing Node options files use numeric `mqttVersion` values of `4` for
  MQTT 3.1.1 and `5` for MQTT 5. A single message remains a string.
  Saving multiple batch items preserves their order and empty items in a
  `message` array. Older files that stored only the last item need to be
  saved again from the original command.

## Read and write payload files

```sh
mqttx sub -h 127.0.0.1 -t demo -q 1 --file-write received.bin --delimiter ''
# In another terminal, after the subscription is ready
mqttx pub -h 127.0.0.1 -t demo -q 1 --file-read payload.bin
mqttx bench pub -h 127.0.0.1 -t demo -c 2 -L 10 --file-read payload.bin
```

By default `--file-read` reads the entire file before connecting, including any trailing
newlines. It takes precedence over `-m`, stdin and `-S`. The file must be smaller
than 256 MiB. An empty file sends an empty payload. Use `pub -f` to apply a
format. Without `--split` all benchmark clients reuse the same bytes for each publish.

`--file-write` opens or creates the file in append mode. By default it writes
the original bytes followed by a newline for each message. Use `--delimiter`
with a literal string or `''` for no separator. A bare `--delimiter` appends
the text `true`, matching the Node CLI. An explicit format such as
`-f base64` writes the formatted payload. Terminal output and `--output-mode clean`
still work independently. Binary file extensions such as `.bin` and `.pcap`
select `-f binary` unless you specify a format. In this mode, clean JSON
includes the original bytes in both `payload.data` and `packet.payload.data`.
Other extensions default to UTF-8 display text. File errors exit with status 1.

### Line input and separate files

`pub -lm` and `pub --line-mode` are aliases for `pub -s -M`. A terminal
publishes as you type. A pipe is read through EOF, then each nonempty line is
validated and encoded before connecting. LF and CRLF are accepted. Piped
input preserves spaces and raw bytes. Empty input exits successfully without
connecting. This fixes two Node v1.14.1 behaviors where a pipe could skip
format conversion or leave a connection waiting. `--file-read` still takes
precedence and sends the entire file as one payload.

```sh
printf '00ff\n80aa\n' | mqttx pub -t demo -lm -f hex
mqttx sub -t demo --file-save capture.bin --output-mode clean
```

`sub --file-save capture.bin` creates `capture.bin`, `capture(1).bin` and so on.
With an existing series it continues after the highest number. Each file
contains one payload with no delimiter. Existing files are never replaced.
Use either `--file-save` or `--file-write`. Only `--file-write` accepts
`--delimiter`. Both modes preserve the original bytes unless a format or
schema converts them. A binary extension selects binary display by default
when no schema or format was requested.

### Protobuf and Avro

`pub` and `sub` load local schema files before connecting. The executable
includes the schema parsers and codecs. Each MQTT message carries one raw
Protobuf message or binary Avro datum.

```sh
mqttx sub -t readings -Pp sensor.proto -Pmn SensorData --output-mode clean
mqttx pub -t readings -Pp sensor.proto -Pmn SensorData -m '{"deviceId":"hi"}'
mqttx sub -t readings -Ap sensor.avsc -f json --file-save reading.json
mqttx pub -t readings -Ap sensor.avsc --file-read reading.json
```

Use `--protobuf-path` (`-Pp`) with `--protobuf-message-name` (`-Pmn`), or
`--avsc-path` (`-Ap`) alone. Protobuf imports resolve relative to the schema
directory and working directory. Use a qualified name such as
`sensors.SensorData` to disambiguate messages. Protobuf uses its standard
JSON mapping, including strings for 64-bit integer fields. Avro long values
remain JSON integers. Decoded Avro JSON does not retain the selected union
branch, and fixed-width byte arrays may fail to re-encode. For byte-exact
replay, capture with `sub -f binary --file-save reading.bin` and publish
with `pub --file-read reading.bin`, omitting `-Ap` in both commands.

For publishing, `-f` runs first. The result must be valid JSON for the schema.
On receipt, the schema decodes the message to JSON before `-f` is applied.
In clean mode, `payload` contains the converted result and
`packet.payload.data` keeps the wire bytes. A message that fails schema
decoding exits with status 1 before writing the malformed payload.

### Batch publishing and file replay

A batch is one PUBLISH with one or more length-prefixed items. Each length is a minimal MQTT variable byte integer (VBI). MQTT 5 adds the user properties `batch-format=v1` and `batch-size=N`. MQTT 3.1.1 uses the wire topic `$batch/N/<topic>`. Subscribe to that prefix explicitly. Both protocols support QoS 0 and 1 for batches.

```sh
mqttx pub -t demo -b -m first -m '' -m last
mqttx pub -t demo -b --file-read messages.txt --batch-max-items 20
mqttx pub -t demo -b --file-read items.bin --split '::' --batch-max-bytes 131072
mqttx sub -t demo -b --output-mode clean
mqttx sub -V 3.1.1 -t '$batch/+/demo' -b
mqttx bench pub -c 3 -t 'demo/%i' -b -bi 50 -L 6 -m sample
mqttx bench sub -c 1 -t 'demo/#' -b -v
mqttx bench pub -c 3 -t 'demo/%i' --file-read messages.txt --split -im 10
```

- In `pub -b`, each `-m` adds one item. File input takes precedence. LF and CRLF delimit records by default, with one final terminator ignored. Blank lines remain empty items. Apply `-f` to each item. Batch publishing rejects line mode, Protobuf and Avro. For piped input on Unix, use `--file-read /dev/stdin`.
- `pub -b` and `sub -b` default to 100 items and 65,536 payload bytes including the prefixes. Set `--batch-max-items` from 1 to 65,535 and `--batch-max-bytes` from 1,024 to 1,048,576. Publishers split at these limits and the broker's advertised maximum packet size. A retained MQTT 5 snapshot must fit in a single packet.
- Subscribers validate each complete batch before writing its items. `--file-save` keeps the entire raw batch, including a malformed frame. `--file-write` appends one item per delimiter and skips malformed frames. Clean JSON includes `batch.items` with a `b64` object for non-UTF-8 data. Malformed batches include `batch.error` and a bounded hex preview. Ordinary messages keep their usual output.
- `bench pub -b` repeats one template, including the entire file or a generated payload, 100 times per packet by default. Use `-bi, --batch-items` to choose 1 to 65,535 items. `-L` counts packets across all clients. Benchmark batches use MQTT protocol limits. A smaller broker limit fails the fixed-size workload. `bench sub -b` counts valid items, invalid packets and ordinary packets separately.
- `bench pub --file-read PATH --split [REGEX]` replays every record once in order on each client, including a final empty record. The default separator is LF. A positive `-L` caps the total across clients. If one client exhausts retries, the others continue when they can still reach the cap using their own records. Omit `-b` for this mode.
- Both file modes split raw bytes with Rust byte regexes. Common separators include `'::'`, `'\|'`, `'\t'` and `'\r?\n'`. Use a nonempty delimiter. JavaScript lookaround, backreferences and captured separator fields are unavailable.
- `--batch-negotiate` on either publisher requires exactly one MQTT 5 CONNACK user property `batch-publish=v1`. FlowSDK may replay a pending QoS 1 packet before the CLI can check a resumed session's reply. The CLI rejects the negotiated `-q 1 --no-clean` combination when automatic reconnect is enabled, including manual offers via `-Cup 'batch-publish: v1'`. Disable reconnect with `-rp 0`, keep the default clean session, or omit the offer.

## Simulate devices

Use `simulate` for evolving device data and `bench pub` to measure publishing
performance. The four built-ins run in Rust. JavaScript scenarios run in a
single embedded QuickJS-NG instance with English Faker.js 10.6.0.

From `cli-rs/`, try these offline commands first.

```sh
mqttx ls --scenarios
mqttx simulate -sc weather --describe --json
mqttx simulate -sc weather --params '{"min":16,"max":23}' --preview 2
mqttx simulate -f examples/sensor.mjs -I sensor_1 --seed 1 --start-time 0 \
  --params '{"min":28}' --preview 3 --json
```

The [sensor example](examples/sensor.mjs) emits three temperature readings and
one retained alarm. To send those four messages to a local broker, replace
`--preview 3 --json` with `-h 127.0.0.1 -c 1 -L 4`. For a fleet, try
`mqttx simulate -sc smart_home -h 127.0.0.1 -c 10 -I 'home-%i' -im 1000 -L 100`.

| Built-in | Parameters | Output |
| --- | --- | --- |
| `weather` | `min`, `max` in °C | Station identity, current conditions and air quality |
| `smart_home` | `min`, `max` in °C | Household identity and four rooms |
| `tesla` | `maxSpeed` in km/h | Vehicle identity, motion and battery state |
| `IEM` | `minLoad`, `maxLoad` between 0 and 1 | Factory identity and per-machine energy in Wh for one second |

- `--describe` loads a module and reports its name, description and defaults.
  `--preview [N]` also calls the generator and validates N samples per device
  (default 1). Neither connects to MQTT. Preview defaults to **one** device.
  Online runs default to **1000**. Set `-c` explicitly to match them.
- `--json` prints a JSON object for a description or an array for the catalog
  and preview. Binary messages use base64 with `"encoding":"base64"`.
  The JSON preview is buffered up to 32 MiB so a failed run emits no partial array.
- `-i` spaces connections and `-im` sets the sampling interval in milliseconds.
  `-L` counts individual messages across all devices, including part of a returned
  array if necessary. Zero means unlimited. A skipped sample consumes no slots.
  When a client is offline or its in-flight window is full, the CLI pauses
  generation for that client and keeps any unsent messages from its current sample.
- `--params` supplies a JSON object. It replaces `simulate.params` from `-lo`.
  Supplied keys override top-level defaults. Saving a preview stores the effective
  device count and omits `--preview`, `--describe` and `--json`.

### Write a scenario

Export a synchronous `generator(faker, options)` in an ES module. CommonJS
`module.exports = { generator }` works too. Optional exports are `name`,
`description`, `defaults` and `shared`. The name defaults to the file stem.

- `options.clientId` is the expanded ID. `index` and `seq` are the one-based
  client and sample numbers. `state` starts as an empty object per device and
  survives reconnects. `params` and `shared` are read-only JSON data. Use
  plain objects, arrays and JSON scalars. Loading rejects mutable containers
  such as `Map` and `Set`, accessors and circular references.
- `options.now` is Unix time in milliseconds. The default fixed clock starts
  at `--start-time` (Unix milliseconds or RFC 3339, default current time) and
  advances by `-im` per sample. Use `--time-mode real` for wall time.
  For repeatable streams, pin `-I`, `--seed`, `--start-time`, inputs and CLI
  version. Use the injected Faker and `options.now`. Native JS time and randomness
  retain their usual behavior. Devices can publish in different orders.
- Return `null` to skip, `{ message, topic? }` for one publication or an array
  of up to 1024 such objects. A message can be a string, JSON object or array,
  `Uint8Array` or `Buffer`. The default topic is `mqttx/simulate/%sc/%c`.
  Only the CLI topic template expands `%sc`, `%c`, `%i` and `%u`.
  `options.topic` contains the expanded value. A returned topic is sent
  literally, including percent-encoded characters.
- Each object may override `qos`, `retain` and MQTT 5 `properties`. Supported
  fields are `payloadFormatIndicator` (boolean), `messageExpiryInterval` (seconds),
  `responseTopic`, `correlationData` (UTF-8 string), `contentType` and
  `userProperties` (string or string array per key). Omit a field to inherit
  its default. Invalid overrides such as `null`, `NaN` or `Infinity` reject
  the entire sample before any of its messages are published.

Run only trusted scripts and dependencies. The host supports relative files,
compatible packages already in local `node_modules`, JSON, common `path`
methods, `fs.readFileSync`, `fs.existsSync`, basic `Buffer` operations and
console output on stderr. Use `.mjs` for ESM, `.cjs` for CommonJS or `.js` for
either. Import CommonJS from ESM with a default import. The CLI does not
install packages or provide the full Node API. The legacy
`faker.number.float({ precision })` maps to `multipleOf`.

The engine limits its heap to 128 MiB and each file read to 16 MiB. It checks
execution deadlines of 10 seconds for initialization and 2 seconds per call.
These limits do not isolate untrusted code. Uncaught errors stop all devices
and exit with status 1. At the global limit the CLI waits for a running
generator call and validates its entire result before reporting success.
No additional messages are sent beyond the limit.

To refresh the embedded locale, run `npm ci && npm run build` in
[`scripts/faker`](scripts/faker). Check in the lockfile, compressed bundle
and license together. Ordinary builds only need Cargo and a C compiler.

## Migrating from Node v1.14.1

See the [tested differences and migration examples](../tests/cli/compatibility.md)
for the exact packets, saved values and exit behavior of both editions.

| Scenario | Rust behavior and migration |
| --- | --- |
| MQTT 5 `--no-clean` | The protocol default expires the session at disconnect. Node v1.14.1 requests indefinite retention. Use `-i demo --no-clean -se 60` to retain the session for one minute, or `-se 4294967295` to request indefinite retention. |
| Initial PUBLISH | Remove `--dup`. The SDK sets DUP for retransmission. Put `-si` on `sub` or `bench sub`. Only the server adds subscription identifiers to PUBLISH. |
| Outgoing Topic Alias | Use `-ta 1` on `pub` or `bench pub` with MQTT 5 and a sufficient broker Topic Alias Maximum. The SDK sends a full topic name. A reconnect clears the alias. Use `--topic-alias-maximum` separately for incoming messages. |
| Piped hex lines | `-lm -f hex` sends `41` as one byte (`0x41`). Omit `-f hex` to send the literal characters. Empty input exits successfully. |
| Payload capture | Rust preserves bytes by default, including invalid UTF-8. Use `-f binary` to capture the same bytes with either edition. A numbered file must match the entire base name and use a decimal suffix such as `(6)`. |
| Schema decoding | Rust uses the decoded JSON for clean `payload`. Read `packet.payload.data` for raw bytes. For Protobuf IDs, pass exact integer text directly or use a quoted decimal integer. Avoid rounding the value in a JavaScript number first. |
| User properties | A value such as `-up 'label: source: a'` retains the full `source: a`. |
| Credentials | A password alone works with MQTT 5. Credentials are saved in plaintext by `-so`. Pass any replacement password explicitly when changing account or broker. |
| Retries | An INI retry count of zero disables retries. If an MQTT 5 session is lost, an unconfirmed publication can have an unknown outcome. Check the receiver before retrying. |

## Scripts and failure handling

- A successful one-shot publish exits with status 0. Invalid input, a rejected
  publish or a terminal connection failure exits with status 1.
- For CBOR and MessagePack, integer literals must fit in a signed or unsigned
  64-bit integer. Quote larger identifiers as strings to preserve every digit.
  Decimal and exponent notation use floating point. JSON output keeps large integers.
- Recognized unsupported features exit with status 2 and a Node CLI hint. These
  include WebSocket, MQTT 3.1 and SCRAM. Invalid client PUBLISH flags fail
  with status 1.
- In default mode, wait for `Subscribed to <topic>` before publishing. With
  `sub --output-mode clean`, stdout contains only JSON messages, including
  `topic`, `payload`, `packet.qos`, `packet.retain` and MQTT 5 properties.
  Topic aliases resolve to the actual topic. For aliased messages the SDK does
  not expose the original wire topic length, so the CLI omits `packet.length`.
  Human-readable help, colors and verbose output can change independently.
- If a downstream reader closes its pipe, `sub` sends DISCONNECT on the next
  failed write so the broker suppresses the Will. Unlimited benchmarks stop
  and disconnect. With a positive `-L`, `bench pub` finishes without progress
  output and returns the actual result of the run.
- `-rp 0` disables retries. With retries enabled, use `--no-clean` and a stable
  client ID for same-process session recovery. For MQTT 5, also set a nonzero
  `--session-expiry-interval`. No local session state is saved across processes.
  If a new process encounters a session it cannot resume, use a fresh client
  ID or explicitly start a clean session if the old state can be discarded.
  A resumed session reuses confirmed subscriptions. If the broker starts a
  new session, the CLI requests the filters again. Both subscription commands
  stop if every filter is denied.
- A QoS 0 publish completes on a successful local write. QoS 1 and 2 wait for
  the SDK receipt. With the default clean session, a disconnect before that
  receipt ends `pub` even with retries enabled. If delivery is uncertain, `pub` reports
  `Publish outcome unknown` and exits unsuccessfully. A timeout does not cancel
  an outstanding operation. Check the application before retrying to avoid duplicates.
- `bench pub -L` limits submissions across all clients. Each operation counts
  once as successful, failed or unknown. Failed or uncertain operations cause
  a nonzero exit at the limit. The target interval is in milliseconds. When
  a client reconnects or frees an in-flight slot, it skips missed sends.
  Actual rates depend on the broker, timer resolution and in-flight capacity.
- `bench pub` starts publishing only after all clients connect. With a
  combined target of at most 100,000 messages/s and payloads up to 4 KiB,
  the default is a single Tokio event loop. This keeps pacing and write
  confirmations on the same thread. Higher targets, larger payloads and pipes
  use the worker pool. Set `TOKIO_WORKER_THREADS` to use a specific pool
  size on any workload. These choices do not change the requested rate,
  connection count or in-flight limit.
- Ctrl+C during a benchmark prints the current totals and exits with status
  130, including while clients are connecting. Elapsed time starts when the
  benchmark is ready.

## Client and SDK responsibilities

For the build matrix and release checks, see [Releasing a preview](RELEASING.md).

The preview pins FlowSDK 0.8.6. The SDK's Tokio client owns TCP, Rustls, the
reconnect timer, session state, protocol replay, topic aliases and operation
receipts. MQTTX maps configuration and SDK events, controls when a command
stops, and owns scheduling, statistics, exit status and presentation. The
subscription retry budget resets only after acknowledgment. The SDK's
connection budget resets earlier at CONNACK.

When upgrading FlowSDK, run the [shared CLI behavior tests](../tests/cli/)
against the same broker scenarios. The following points are useful for SDK review.

| Scenario | Current behavior and follow-up |
| --- | --- |
| Existing broker session without local state | Use the SDK protocol error. A specific error type would allow a more actionable CLI diagnostic. |
| TCP and TLS failures | FlowSDK may report both as connection loss. Preserve the reported cause. Distinct error categories would let the CLI stop on permanent TLS errors without parsing text. |
| Benchmark memory | `bench conn` and `bench pub` keep compact event queues and start with a 256-byte parser buffer per connection. It grows on demand. MQTT packet limits are unchanged. |
| QoS 0 throughput | `bench pub` shares payload bytes and reuses one SDK publisher per client. Each publish still waits for its own local write before counting success. |
| SCRAM | The Tokio client reuses CONNECT properties on automatic reconnect. A fresh authentication exchange and verification before session replay need SDK hooks. |
| WebSocket | Follow [FlowSDK transport support](https://github.com/emqx/flowsdk/issues/63). Keep the Node hint until both transport and CLI tests pass. |

The optional macOS script `scripts/bench-pub-compare.sh` requires the Node CLI
build, GNU `timeout` and an isolated broker. Its throughput measurements are
for investigation only. Do not run it against a shared or production broker.
