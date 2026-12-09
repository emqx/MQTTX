# MQTTX CLI Rust edition

`cli-rs/` contains the `mqttx-cli-rs` proof of concept. It builds a standalone `mqttx` binary. The Node edition lives in `cli/`. Both editions report the release version from `cli/package.json`. The stripped Apple Silicon release binary is 3.84 MB (3,836,144 bytes).

FlowSDK 0.8.4 is the only MQTT library in the Rust edition. It supports MQTT 3.1.1 and 5.0 over TCP (`mqtt`) and TLS (`mqtts`). Use the Node edition for WebSocket (`ws` and `wss`). FlowSDK 0.8.4 has no WebSocket transport. Selecting either protocol on the command line or in `~/.mqttx-cli/config` prints the Node command to run and exits with status 2.

The CLI drives FlowSDK’s MQTT engine over Tokio TCP and rustls streams with the aws-lc crypto provider. It supports system trust roots, custom CAs, client certificates, and ALPN. FlowSDK describes its API as unstable, so the CLI pins the release. [FlowSDK 0.8.4 README](https://docs.rs/crate/flowsdk/0.8.4/source/README.md)

## Scope

| Command | Supported in the PoC |
|---|---|
| `conn` | MQTT 5.0 / 3.1.1; mqtt, mqtts; `--ca/--cert/--key` (mTLS), `--insecure`, `--alpn`; username/password; will plus all v5 will properties; v5 connect properties; `-rp` / `--maximum-reconnect-times`; `~/.mqttx-cli/config` defaults |
| `pub` | `-t -m -q -r -s -M -f -S`; v5 publish properties (`-pf -e -rt -cd -ct -up`), `-Cup` |
| `sub` | multiple `-t`/`-q`, `-nl -rap -rh -si -up`, `-f` (base64, hex, json, binary, cbor, msgpack), `--output-mode clean`, `-v` |
| `bench conn/pub/sub` | `-c -i -I -im -L --max-inflight`, `%i/%c/%u` topics, rate lines, limit, Ctrl+C summary |
| **Node-only** (exit 2 with a hint) | `simulate`, `init`, `ls`, `check`, `update`; MQTT 3.1; `ws`, `wss`, `-wh/--ws-headers`, `--path`; `-so/-lo`, `-am` (SCRAM), Protobuf/Avro, batch, `--file-*`, `-d`, `-ta`, `--debug`, `-lm`, `--split`, `--delimiter` (the full per-command list is printed by `cargo test -- --nocapture`) |

```text
$ mqttx pub -t x --protobuf-path a.proto
error: `--protobuf-path` for `mqttx pub` is only available in the Node edition of MQTTX CLI.
Run it with: npx mqttx-cli pub ...  (or install with: npm install -g mqttx-cli)
```

## How the editions stay aligned

- `scripts/dump-node-spec.js` reads the built Node edition's Commander tree. It records terms, descriptions, defaults, parser names, subcommands, and custom help text in `node-spec.json`. The build embeds that metadata. Clap defines which commands and options the Rust edition supports. The parity test checks every supported flag against the Node specification.
- `--help` uses Commander's original term widths, section order, defaults, and word wrapping. It omits Node-only rows and their continuations. Piped output uses 80 columns. Terminals use their current width.
- `sub -v` prints the mqtt-packet fields and colored `userProperties` with the Node 18 inspect layout. The formatter measures line length without color codes, uses a break length of 80 and compact depth of 3, and previews the first 50 payload bytes. [Node inspect](https://github.com/nodejs/node/blob/v18.17.1/lib/internal/util/inspect.js) · [Buffer inspection](https://github.com/nodejs/node/blob/v18.17.1/lib/buffer.js) · [Commander help](https://github.com/tj/commander.js/blob/v9.3.0/lib/help.js)
- The comparison script checks stdout, stderr, and process status separately against the Node CLI built from this checkout. It normalizes receive timestamps and generated client IDs. It keeps ANSI sequences, spacing, JSON field order, and packet identifiers in the diff. FlowSDK preserves the broker’s MQTT 5 PUBLISH property order in verbose output and clean JSON.

## Output verification

The macOS arm64 release passed 21 Rust tests and all 138 CLI checks. The suite compares supported behavior with the branch CLI on Node 18.17.1 and verifies the exit status and hint for Node-only features. It uses EMQX 6.3.3 and the loopback fixtures described below.

The suite runs each help page through a pipe and a terminal. It exercises argument validation, reconnects, SIGINT, piped publishing, all three QoS levels, retained messages, MQTT 5 properties, and Buffer previews up to 20 KB. On the branch build, invalid publish QoS prints `✖ 3 is not a valid QoS.` and exits 1. A refused `pub` also exits 1. The equivalent `conn` reports the close and exits 0.

Successful connections and message traffic use EMQX. Temporary loopback peers return controlled CONNACK, SUBACK, socket-close, and TLS outcomes. A real silent peer exercises the 30-second CONNACK timeout. A separate mapping check compares the operating system's ETIMEDOUT error text from Node with the Rust I/O error. A loopback listener cannot reliably induce a TCP connect timeout.

## Known output differences

- A negative, fractional, or greater-than-65535 port makes Node throw `ERR_SOCKET_BAD_PORT`. Missing files passed to `--key`, `--cert`, or `--ca` make Node throw `ENOENT`. Rust names the option and value in a one-line Commander-style error and exits 1.
- Some numbers pass Node's CLI parser but exceed an MQTT field's range. Examples include `-k -1` and `-e 4294967296`. Node can wait indefinitely in its packet writer. Rust rejects the value before connecting. This applies to keepalive, maximum packet size, session/message/will expiry, will delay, receive maximum, topic alias maximum, and subscription identifiers.
- Arrays of seven or more values can use padded columns. The Rust formatter uses Node's portable character-width rules. The Node 18 reference uses ICU, so a repeated user property containing some emoji can have different column padding.
- Payload conversion uses Rust codecs. For example, Node's `json-bigint` accepts nonstandard JSON such as `01` and a literal newline in a quoted string. The Rust JSON decoder follows standard JSON. Codec-specific diagnostics can also differ for malformed CBOR and MessagePack.
- Live terminal spinners and benchmark rates depend on the runtime and scheduling. The Rust edition uses plain status lines. Redirected basic-command output and TTY help are covered by the comparisons.
- The Rust CLI rejects an empty subscription filter (`sub -t ''`) locally. MQTT.js sends it, so Node prints the broker’s response. Both editions report malformed wildcard filters locally.
- MQTT 5 keepalive settings below five seconds use five seconds on the wire.

## Run

From the repository root, build the Rust edition and run its tests. The output comparison also requires a built Node edition in `cli/dist`, Python 3 on Unix, OpenSSL, and a running MQTT broker.

```bash
cd cli-rs
cargo build --release
cargo test --release
./target/release/mqttx --version
./target/release/mqttx sub -h 127.0.0.1 -p 11883 -t demo/json -v
```

The comparison requires Node 18, the major version declared in `cli/package.json`. It checks `node` on your PATH by default. Set `NODE` to your Node 18 executable to select it explicitly. The comparison defaults to `127.0.0.1:11883`, uses a temporary home directory, and exits nonzero on a failed case.

```bash
NODE=/path/to/node18 scripts/compare-output.sh 11883
```

To compare the Rust and Node publish commands, run `NODE=/path/to/node18 scripts/bench-pub-compare.sh 21883` against a separate broker. After a Node CLI option change, refresh the metadata from its freshly built CLI and rerun the parity test.

```bash
HOME=$(mktemp -d) node scripts/dump-node-spec.js > node-spec.json
cargo test --release
```

## Why FlowSDK

EMQX maintains FlowSDK. In the CLI comparison, 200 QoS 1 publishers finished 500,000 acknowledged messages in 8.01 s with FlowSDK and 13.04 s with rumqttc. At 1,000 QoS 0 publishers, the wall-time ranges overlap (15.0–18.0 s versus 15.0–16.0 s), and FlowSDK used less peak memory (32.5 MiB versus 102.9 MiB). One MQTT library now handles both protocol versions. FlowSDK’s QUIC transport is a future option.

The table records the release builds tested at the time of the decision, on an Apple M5 with macOS 27.2.1, Rust 1.98.1 and EMQX 6.3.3. Backends alternated across 86 successful runs. TCP used `127.0.0.1:21883`. TLS used a local relay with the certificate and CA from the broker at `127.0.0.1:11883`. Connection tests used `-i 1`. Publish runs used `-im 1` and the default 10 ms connection interval. The 200-client runs sent 1M messages at QoS 0 and 500k at QoS 1. The 1,000-client run sent 2M at QoS 0. A fixed rumqttc publisher sent 50,000 messages to ten subscribers for 500,000 aggregate deliveries per subscription run.

Each value is the median [minimum–maximum]. Wall and CPU (user + system) are in milliseconds for one-shots and seconds for benchmarks. Wall time includes connection setup and shutdown. The last column gives seconds to all CONNACKs or the median of the CLI’s one-second traffic samples. RSS is the measured CLI process’s peak resident memory in MiB.

| Workload | Backend | Runs | Wall | CPU | Peak RSS (MiB) | All connected (s) or rate (msg/s) |
|---|---|---:|---:|---:|---:|---:|
| One-shot TCP QoS 1 | rumqttc | 11 | 6.99 [5.79–20.09] | 4.30 [3.78–5.35] | 8.61 [8.61–8.64] | — |
| One-shot TCP QoS 1 | FlowSDK | 11 | 7.23 [6.39–7.99] | 4.07 [3.89–5.24] | 8.77 [8.72–8.81] | — |
| One-shot mqtts QoS 1 | rumqttc | 11 | 28.04 [25.94–48.07] | 23.37 [22.33–26.01] | 9.86 [9.75–10.03] | — |
| One-shot mqtts QoS 1 | FlowSDK | 11 | 26.87 [26.42–29.83] | 23.23 [22.14–25.11] | 10.02 [9.97–10.05] | — |
| Connect 5,000 | rumqttc | 3 | 6.052 [6.043–9.689] | 0.928 [0.913–0.932] | 183.0 [128.6–212.0] | 5.006 [5.005–8.646] |
| Connect 5,000 | FlowSDK | 3 | 6.055 [6.052–6.058] | 0.813 [0.755–0.929] | 87.5 [84.4–111.5] | 5.007 [5.007–5.007] |
| Connect 10,000 | rumqttc | 3 | 11.070 [11.059–11.079] | 1.796 [1.668–1.884] | 124.0 [69.6–175.4] | 10.006 [10.005–10.007] |
| Connect 10,000 | FlowSDK | 3 | 11.064 [11.057–11.064] | 1.532 [1.470–2.032] | 142.4 [113.2–236.9] | 10.006 [10.006–10.007] |
| Publish 200, QoS 0 | rumqttc | 3 | 9.014 [9.009–9.015] | 8.265 [8.130–8.694] | 70.1 [40.8–70.2] | 199,900 [198,616–199,968] |
| Publish 200, QoS 0 | FlowSDK | 3 | 9.011 [9.011–9.014] | 8.317 [8.266–8.413] | 17.8 [15.2–18.0] | 197,458 [189,898–198,896] |
| Publish 200, QoS 1 | rumqttc | 3 | 13.038 [12.008–14.017] | 6.163 [6.140–6.290] | 49.2 [37.3–55.6] | 56,208 [52,263–60,353] |
| Publish 200, QoS 1 | FlowSDK | 3 | 8.011 [7.015–9.014] | 6.437 [3.449–6.544] | 111.3 [108.0–113.0] | 132,354 [97,086–134,444] |
| Publish 1,000, QoS 0 | rumqttc | 3 | 15.028 [15.026–16.032] | 18.121 [18.026–20.581] | 102.9 [82.2–142.2] | 505,410 [308,839–529,936] |
| Publish 1,000, QoS 0 | FlowSDK | 3 | 17.018 [15.013–18.016] | 19.211 [16.682–20.293] | 32.5 [31.8–35.9] | 305,068 [284,927–596,645] |
| Subscribe 10, QoS 0 | rumqttc | 3 | 51.111 [51.110–51.113] | 5.276 [4.993–5.513] | 9.4 [9.4–9.4] | 9,989 [9,989–9,995] |
| Subscribe 10, QoS 0 | FlowSDK | 3 | 51.111 [51.109–51.115] | 5.550 [5.365–5.824] | 9.3 [9.2–9.5] | 9,990 [9,990–9,990] |
| Subscribe 10, QoS 1 | rumqttc | 3 | 51.123 [51.111–51.268] | 9.064 [6.099–9.504] | 9.4 [9.2–9.5] | 9,993 [9,948–9,999] |
| Subscribe 10, QoS 1 | FlowSDK | 3 | 51.123 [51.113–51.125] | 9.820 [8.506–10.088] | 9.3 [9.3–9.4] | 9,993 [9,990–9,996] |
