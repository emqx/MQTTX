# MQTTX CLI Rust edition

`cli-rs/` contains the `mqttx-cli-rs` proof of concept. It builds a standalone `mqttx` binary. The Node edition lives in `cli/`. Both editions report the release version from `cli/package.json`. The stripped Apple Silicon release binary is about 4.1 MB.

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

On macOS arm64, the release build passed all 20 Rust tests, including flag parity. All 131 comparison cases passed against the branch CLI built for Node 18.17.1, using EMQX 6.3.3 and the loopback fixtures described below.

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
- mqtt-packet preserves the broker's property order. rumqttc 0.25.1 decodes MQTT 5 PUBLISH properties into named fields and discards their original ordering. The Rust edition uses EMQX 6.3.3's order. A different order on the wire can change the order of fields in verbose output and clean JSON.
- Arrays of seven or more values can use padded columns. The Rust formatter uses Node's portable character-width rules. The Node 18 reference uses ICU, so a repeated user property containing some emoji can have different column padding.
- Payload conversion uses Rust codecs. For example, Node's `json-bigint` accepts nonstandard JSON such as `01` and a literal newline in a quoted string. The Rust JSON decoder follows standard JSON. Codec-specific diagnostics can also differ for malformed CBOR and MessagePack.
- Live terminal spinners and benchmark rates depend on the runtime and scheduling. The Rust edition uses plain status lines. Redirected basic-command output and TTY help are covered by the comparisons.
- An empty subscription filter (`sub -t ''`) is rejected locally by rumqttc. MQTT.js sends it, so Node prints the broker’s response. Both editions report malformed wildcard filters locally.
- MQTT 5 keepalive settings below five seconds use five seconds on the wire. rumqttc 0.25.1 enforces this minimum in its public setter.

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

Run the throughput benchmark separately with `scripts/bench-pub-compare.sh 11883`. After a Node CLI option change, refresh the metadata from its freshly built CLI and rerun the parity test.

```bash
HOME=$(mktemp -d) node scripts/dump-node-spec.js > node-spec.json
cargo test --release
```
