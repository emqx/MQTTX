# MQTTX CLI Rust edition

`cli-rs/` contains the `mqttx-cli-rs` proof of concept. It builds a standalone `mqttx` binary. The Node edition lives in `cli/`. Both editions report the release version from `cli/package.json`. The stripped Apple Silicon release binary is about 4.3 MB.

## MQTT backends

The default build uses FlowSDK for `mqtt` and `mqtts` and rumqttc for `ws` and `wss`. This applies to `conn`, `pub`, `sub`, and all three `bench` commands. The all-rumqttc build is kept solely to repeat backend comparisons. Run these commands from `cli-rs/`.

| Release build | `mqtt` and `mqtts` | `ws` and `wss` | Apple Silicon binary |
|---|---|---|---:|
| `cargo build --release` (default) | FlowSDK 0.8.4 | rumqttc 0.25.1 | 4.33 MB |
| `cargo build --release --no-default-features` (comparison) | rumqttc 0.25.1 | rumqttc 0.25.1 | 4.12 MB |

FlowSDK 0.8.4 has no WebSocket transport. Its Tokio TLS transport selects ring. The CLI drives FlowSDK’s MQTT engine over its existing Tokio TCP and rustls streams so both builds use aws-lc, the same trust roots, client certificates, ALPN, and certificate-error messages. FlowSDK describes its API as unstable, so the feature pins the exact release. [FlowSDK 0.8.4 README](https://docs.rs/crate/flowsdk/0.8.4/source/README.md)

## Scope

| Command | Supported in the PoC |
|---|---|
| `conn` | MQTT 5.0 / 3.1.1; mqtt, mqtts, ws, wss; `--ca/--cert/--key` (mTLS), `--insecure`, `--alpn`, `-wh`, `--path`; username/password; will plus all v5 will properties; v5 connect properties; `-rp` / `--maximum-reconnect-times`; `~/.mqttx-cli/config` defaults |
| `pub` | `-t -m -q -r -s -M -f -S`; v5 publish properties (`-pf -e -rt -cd -ct -up`), `-Cup` |
| `sub` | multiple `-t`/`-q`, `-nl -rap -rh -si -up`, `-f` (base64, hex, json, binary, cbor, msgpack), `--output-mode clean`, `-v` |
| `bench conn/pub/sub` | `-c -i -I -im -L --max-inflight`, `%i/%c/%u` topics, rate lines, limit, Ctrl+C summary |
| **Node-only** (exit 2 with a hint) | `simulate`, `init`, `ls`, `check`, `update`; MQTT 3.1; `-so/-lo`, `-am` (SCRAM), Protobuf/Avro, batch, `--file-*`, `-d`, `-ta`, `--debug`, `-lm`, `--split`, `--delimiter` (the full per-command list is printed by `cargo test -- --nocapture`) |

```text
$ mqttx pub -t x --protobuf-path a.proto
error: `--protobuf-path` for `mqttx pub` is only available in the Node edition of MQTTX CLI.
Run it with: npx mqttx-cli pub ...  (or install with: npm install -g mqttx-cli)
```

## How the editions stay aligned

- `scripts/dump-node-spec.js` reads the built Node edition's Commander tree. It records terms, descriptions, defaults, parser names, subcommands, and custom help text in `node-spec.json`. The build embeds that metadata. Clap defines which commands and options the Rust edition supports. The parity test checks every supported flag against the Node specification.
- `--help` uses Commander's original term widths, section order, defaults, and word wrapping. It omits Node-only rows and their continuations. Piped output uses 80 columns. Terminals use their current width.
- `sub -v` prints the mqtt-packet fields and colored `userProperties` with the Node 18 inspect layout. The formatter measures line length without color codes, uses a break length of 80 and compact depth of 3, and previews the first 50 payload bytes. [Node inspect](https://github.com/nodejs/node/blob/v18.17.1/lib/internal/util/inspect.js) · [Buffer inspection](https://github.com/nodejs/node/blob/v18.17.1/lib/buffer.js) · [Commander help](https://github.com/tj/commander.js/blob/v9.3.0/lib/help.js)
- The comparison script checks stdout, stderr, and process status separately against the Node CLI built from this checkout. It normalizes receive timestamps and generated client IDs. It keeps ANSI sequences, spacing, JSON field order, and packet identifiers in the diff.

## Output verification

On macOS arm64, the default release build passed 21 Rust tests, including a test for a fragmented CONNACK that resumes a session from an earlier CLI process. The all-rumqttc comparison build passed 20. Both builds passed all 131 output comparisons against the branch CLI built for Node 18.17.1, using EMQX 6.3.3 and the loopback fixtures described below.

The suite runs each help page through a pipe and a terminal. It exercises argument validation, reconnects, SIGINT, piped publishing, all three QoS levels, retained messages, MQTT 5 properties, and Buffer previews up to 20 KB. On the branch build, invalid publish QoS prints `✖ 3 is not a valid QoS.` and exits 1. A refused `pub` also exits 1. The equivalent `conn` reports the close and exits 0.

Successful connections and message traffic use EMQX. Temporary loopback peers return controlled CONNACK, SUBACK, socket-close, and TLS outcomes. A real silent peer exercises the 30-second CONNACK timeout. A separate mapping check compares the operating system's ETIMEDOUT error text from Node with the Rust I/O error. A loopback listener cannot reliably induce a TCP connect timeout.

## rumqttc pitfalls (all handled in `src/client.rs`)

| Default | Effect | Fix |
|---|---|---|
| Max packet size 10 KB (both directions; v5 incoming) | Payloads over 10 KB fail | Set 256 MB (MQTT max) |
| v5 outgoing in-flight upper limit = 65535 | Preallocates about 1 MB per client: 1000 idle clients used 1 GB | Cap it per command (`--max-inflight` for `bench pub`) |
| Connection timeout 5 s (mqtt.js: 30 s) | Spurious timeouts and session takeovers at 10k connections | Set 30 s |
| ring and aws-lc both in the tree | `ClientConfig::builder()` can panic | Use `builder_with_provider(aws_lc_rs)` |
| OS trust store load | About 70 ms per TLS start on macOS | Skip it when `--ca` or `--insecure` is given |

## Original PoC measurements

The table records the original PoC before output alignment. It used Apple Silicon, Node 18.17.1 and EMQX 6.3.3 through OrbStack port forwarding. Startup numbers are medians of 11 runs.

| Case | Node edition | Rust edition |
|---|---|---|
| `--help` | 150.8 ms, 81.8 MiB | **6.5 ms**, 7.3 MiB |
| `pub --help` | 151.1 ms | **3.7 ms** |
| `pub -q 1` over TCP (connect, publish, PUBACK, disconnect) | 166.5 ms, 92.8 MiB | **5.2 ms**, 7.8 MiB |
| `pub -q 1` over mqtts with `--ca` | 182.2 ms, 94.5 MiB | **29.3 ms**, 9.0 MiB |
| `bench conn -c 5000 -i 1` | 6.49 s, CPU 2.6 s, RSS 194 MiB | 5.06 s, **CPU 0.8 s**, RSS 218 MiB |
| `bench conn -c 10000 -i 1` | 17.6 s / 16.0 s, CPU 7.8–8.1 s, RSS 278–335 MiB | 10.0 s, **CPU 1.8 s**, RSS 357 MiB |
| `bench pub -c 200 -im 1 -q 0 -L 1000000` (target 200k/s) | median **76k msg/s**, 14.9 s, CPU 8.0 s, RSS 134 MiB | median **195k msg/s**, 7.2 s, CPU 6.1 s, RSS 69 MiB |
| `bench pub -c 200 -im 1 -q 1 -L 500000` | median 59k msg/s, 11.1 s, CPU 7.4 s, RSS 241 MiB | median 70–78k msg/s, 8.2–10.7 s, CPU 5.7–6.4 s, RSS 78 MiB |

How to read these numbers:
- Startup and one-shot commands are **25–40× faster**, and memory is about 10× lower.
- `bench pub` at QoS 0 reaches the requested rate: 195k msg/s against a 200k target, while Node stops at 76k. The Rust edition also uses half the memory.
- QoS 1 is bounded by broker acknowledgements, so both editions are close there.
- `bench conn` uses **4–5× less CPU**. Idle memory per connection is not lower than mqtt.js: rumqttc keeps about 30 KB per client (a 100-slot event queue and a 64K-bit packet-id set). Beating Node on memory per connection would need a leaner client.
- `sys` time is high on the Rust edition: rumqttc issues one write per packet, and Node batches writes. Batching writes is the next optimization.

Caveats:
- These are single runs, apart from the startup medians, on a laptop through OrbStack port forwarding.
- One 10k-connection repeat ran out of ephemeral ports (EADDRNOTAVAIL, caused by TIME_WAIT from earlier runs). The Rust edition retried and still connected all 10,000.
- In the Node QoS 1 log, `Published total: 500000` is the last line; the final "All … sent" line is missing.

## Known output differences

- A negative, fractional, or greater-than-65535 port makes Node throw `ERR_SOCKET_BAD_PORT`. Missing files passed to `--key`, `--cert`, or `--ca` make Node throw `ENOENT`. Rust names the option and value in a one-line Commander-style error and exits 1.
- Some numbers pass Node's CLI parser but exceed an MQTT field's range. Examples include `-k -1` and `-e 4294967296`. Node can wait indefinitely in its packet writer. Rust rejects the value before connecting. This applies to keepalive, maximum packet size, session/message/will expiry, will delay, receive maximum, topic alias maximum, and subscription identifiers.
- mqtt-packet and FlowSDK preserve the broker's MQTT 5 PUBLISH property order in verbose output and clean JSON. rumqttc 0.25.1 decodes properties into named fields and discards their original order, so its output uses EMQX 6.3.3's order.
- Arrays of seven or more values can use padded columns. The Rust formatter uses Node's portable character-width rules. The Node 18 reference uses ICU, so a repeated user property containing some emoji can have different column padding.
- Payload conversion uses Rust codecs. For example, Node's `json-bigint` accepts nonstandard JSON such as `01` and a literal newline in a quoted string. The Rust JSON decoder follows standard JSON. Codec-specific diagnostics can also differ for malformed CBOR and MessagePack.
- Live terminal spinners and benchmark rates depend on the runtime and scheduling. The Rust edition uses plain status lines. Redirected basic-command output and TTY help are covered by the comparisons.
- The Rust CLI rejects an empty subscription filter (`sub -t ''`) locally with either backend. MQTT.js sends it, so Node prints the broker’s response. Both editions report malformed wildcard filters locally.
- MQTT 5 keepalive settings below five seconds use five seconds on the wire. rumqttc 0.25.1 enforces this minimum in its public setter.
- In a loopback test, the peer resumed a QoS 1 benchmark session after withholding the first PUBACK. The all-rumqttc build stalled before reaching `-L 3`. FlowSDK replayed the pending packet and finished with two successes and one failure. The CLI counts an outstanding publish as failed when the connection drops, so its later replay acknowledgment must be excluded from the new connection's totals.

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

cargo build --release --no-default-features
cargo test --release --no-default-features
NODE=/path/to/node18 scripts/compare-output.sh 11883 --no-default-features
```

Run the throughput benchmark separately with `scripts/bench-pub-compare.sh 11883`. After a Node CLI option change, refresh the metadata from its freshly built CLI and rerun the parity test.

```bash
HOME=$(mktemp -d) node scripts/dump-node-spec.js > node-spec.json
cargo test --release
```

## CLI backend measurements

These runs used Rust 1.98.1 release builds on an Apple M5 with macOS 27.2.1 and EMQX 6.3.3. All commands used MQTT 5 and `127.0.0.1`. TCP used port 21883. For `mqtts --ca`, a local TLS fixture used the port-11883 container's server certificate and CA and forwarded MQTT to that broker. The container publishes its TCP listener to the host.

Each cell alternated backends, with 11 runs per backend for each one-shot and three for each benchmark. Wall time runs from process launch to exit. CPU is user plus system time for the measured CLI process. Peak RSS comes from `wait4`. For `bench conn`, the CLI reports the time to all CONNACKs. Wall time also includes the one-second wait for the Ctrl+C prompt and shutdown. The runner checked the final connected count after SIGINT.

Publish runs used the default 10 ms connection-start interval and a 1 ms message interval. The 200-publisher runs sent 1,000,000 messages at QoS 0 and 500,000 at QoS 1. The 1,000-publisher run sent 2,000,000 messages at QoS 0 with a target of one million per second. For each subscriber run, one fixed rumqttc CLI publisher sent 50,000 messages on one topic at a 1 ms interval. All ten clients subscribed to that topic at the same QoS, giving **500,000 aggregate deliveries**. Subscriber CPU and RSS exclude the publisher. This measures the cost of receiving at the publisher's pace.

Values are medians [minimum–maximum]. Wall and CPU use **milliseconds for one-shot runs** and **seconds for benchmarks**. The last column gives seconds to all CONNACKs for connection tests and messages per second for traffic tests. Each traffic run contributes the median of its one-second CLI samples, including the final partial interval. Publish wall time includes the connection ramp, the completion check, and the final one-second wait.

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

All 86 timed processes completed. EMQX recorded the exact requested QoS-specific ingress in all 30 publish and subscribe runs, with zero queue-full drops. These subscriber counts verify aggregate delivery. Peak RSS varied across runs and is a process high-water mark.

## Why FlowSDK is the default

EMQX maintains FlowSDK. Its strongest CLI result was QoS 1 publishing with 200 clients. Sending 500,000 acknowledged messages took 8.01 s versus 13.04 s with rumqttc. Both connected 10,000 clients in 10.006 s. The 1,000-publisher QoS 0 run favored rumqttc on median wall time (15.03 s versus 17.02 s), while FlowSDK used less peak RSS (32.5 versus 102.9 MiB). FlowSDK also preserves broker property order, and its QUIC transport is a future option for the CLI. WebSocket continues to use rumqttc, and upgrades to FlowSDK's pre-stable API need a fresh parity run.
