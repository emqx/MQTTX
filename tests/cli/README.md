# Shared CLI behavior tests

These TypeScript tests run the Node and Rust executables as child processes.
They check MQTT packets, exit status, readiness and the JSON fields used by
scripts. The [file cases](cases/files.ts) compare published and appended bytes
using temporary files. Terminal layout, colors and help wording can evolve
independently. Each child gets its own temporary home directory.
The [simulation cases](cases/simulate.ts) cover the same four built-ins and
CommonJS entry point, Buffer ranges and literal script topics in both editions.
Rust also checks preview equivalence,
multi-message backpressure, reconnects and generator failures.

## Run locally

Use the Node version in [cli/.nvmrc](../../cli/.nvmrc), Yarn Classic,
the OpenSSL command line (1.1.1 or later) and Python 3.9 or later for the
interactive tests. These tests use the Unix `pty` module and skip on Windows.
From the repository root, build the edition you want to test and install
the test dependencies once.

```sh
(cd cli-rs && cargo build --locked)             # Rust
(cd cli && yarn install --frozen-lockfile && yarn build)  # Node
(cd tests/cli && yarn install --frozen-lockfile)
```

The controlled scenarios use an in-process MQTT peer on an ephemeral loopback
port. No other broker or CLI build is required. The [mutual TLS case](cases/tls.ts)
generates temporary keys and certificates, verifies that missing trust or
client credentials prevent CONNECT, and checks the negotiated ALPN protocol.

```sh
cd tests/cli
MQTTX_TARGET=rust yarn test
MQTTX_TARGET=node yarn test
# Point at a different executable, for example a release build
MQTTX_TARGET=rust MQTTX_BIN="$PWD/../../cli-rs/target/release/mqttx" yarn test
# Run one family of scenarios after compilation
MQTTX_TARGET=rust node --test --test-name-pattern='SUBACK' dist/behavior.test.js
```

### Compare with Node v1.14.1

The [compatibility notes](compatibility.md) list observed differences, expected
wire data and migration steps. Build the immutable tag separately from the
development CLI. Both builds can print the same version. From `tests/cli` run

```sh
baseline=$(mktemp -d)
git -C ../.. archive v1.14.1 cli | tar -x -C "$baseline"
(cd "$baseline/cli" && yarn install --frozen-lockfile && yarn build)
node_tag="$baseline/cli/bin/index.js"
rust="$PWD/../../cli-rs/target/debug/mqttx"
MQTTX_TARGET=node MQTTX_NODE_BASELINE_BIN="$node_tag" yarn test
```

`MQTTX_NODE_BASELINE_BIN` selects the tagged CLI and its historical expectations.
Use `MQTTX_BIN` for the development CLI. Only the tagged run accepts the
password-only TCP stall, replay after MQTT 5 session loss and the older
handling of subscription identifiers and aliases. A TODO means the test
executed and matched a specific known Node outcome. A skip means it did
not execute. Rust-specific checks include the hint for unsupported features
and extended simulation behavior. Binary installation and upgrade checks live separately.

### Test with EMQX

For end-to-end tests, start an isolated EMQX instance and wait for
`emqx ctl status` to report that it is running. The tests use unique topics on
127.0.0.1. Set `MQTTX_PORT` and `MQTTX_TLS_PORT` for different host ports.
The TLS smoke tests use `--insecure` for the local broker's test certificate.

```sh
docker run --rm -d --name mqttx-cli-tests -p 127.0.0.1:1883:1883 -p 127.0.0.1:8883:8883 emqx/emqx:6.3.3
docker exec mqttx-cli-tests emqx ctl status
MQTTX_TARGET=rust yarn test:live
MQTTX_TARGET=node yarn test:live
# With the builds from the previous section, also test both directions
MQTTX_TARGET=rust MQTTX_PEER_BIN="$node_tag" yarn test:live
MQTTX_TARGET=node MQTTX_NODE_BASELINE_BIN="$node_tag" MQTTX_PEER_BIN="$rust" yarn test:live
docker stop mqttx-cli-tests
```

For each combination of MQTT 3.1.1 or 5.0 and TCP or TLS, the live suite
checks `conn`, `pub` and `sub` with a QoS 2 delivery. It then checks
`bench conn`, `bench pub` and `bench sub` with two clients and a global
limit of 12 QoS 1 messages. These two checks always use the target edition.

Six more cases per combination use `MQTTX_PEER_BIN` for the subscriber
when set. They check a QoS 1 batch containing an empty item, line input with
numbered files, two binary simulation messages, Protobuf, Avro and six benchmark packets carrying eighteen
items. They compare publisher results with the subscriber's files or counters.
The file cases also wait for MQTT.js to write PUBACK before stopping a Node
subscriber. A file can already exist while its message handler is running.
For an isolated run, compare `emqx ctl broker metrics` before and after.
Expect 104 PUBLISH packets received, delivered and acknowledged, 100 at QoS 1
and four at QoS 2. Timing and peak throughput are machine dependent.

### Test a release binary

From `tests/cli`, point the package suite at a staged binary and supply the
expected version from Cargo. This runs the controlled scenarios plus version,
help for eleven commands, a disposable `init` profile, rejected update requests
and four-client publishes at QoS 0, 1 and 2. The peer counts packets independently
of the benchmark summary. Leave `MQTTX_EXPECT_SELF_UPDATE` unset for a local,
manual or PR build. Set it to `1` for a validated tag build. A local proxy
rejects the HTTPS tunnel, so this test never installs a public release.

```sh
MQTTX_TARGET=rust MQTTX_BIN="$PWD/../../cli-rs/target/release/mqttx" \
  MQTTX_VERSION=0.1.0-preview-rs.1 yarn test:package
```

The [native upgrade tests](../../cli-rs/src/update/tests.rs) replace a running
test copy with a real candidate, then launch it using saved options. Run from
`cli-rs/` after a release build.

```sh
MQTTX_TEST_CANDIDATE=target/release/mqttx cargo test --locked update::tests
```

### Windows package check

The package suite skips Unix pseudo-terminal and SIGINT cases on Windows.
In a Windows console, reconnect an interactive `pub -s -M` and check that the
next line arrives. Press Ctrl+C during benchmark startup and again in a
separate run after startup. Check the totals and exit code 130 each time.
Node's `child.kill('SIGINT')` force-terminates a Windows process.

From `tests/cli` on Windows, run the existing config test against the packaged
Rust executable. The harness removes `HOME` from the child environment and
points `USERPROFILE` at a temporary directory. Only the config file sets
`protocol=mqtts`. The local TCP server must receive a TLS handshake as the
first record. This check runs without a broker or Python.

```powershell
$env:MQTTX_TARGET = 'rust'
$env:MQTTX_BIN = 'C:\path\to\mqttx.exe'
yarn tsc
node --test --test-name-pattern="inline config comment" dist/behavior.test.js
```

## Adding a scenario

Add a test in [cases/](cases/) and import any new file from
[behavior.test.ts](behavior.test.ts). Use `broker(t, version, handler)` with
protocol version 4 or 5. Drive disconnects and acknowledgments from observed
packets. Use `run(t, args, config?, stdin?, term?)` to launch an executable and
check its output or exit status. Setting `term` gives the child a pseudo-terminal
with that `TERM` and removes `CI` from its environment. The harness tears down
sockets, children and homes.

Use one expectation for both editions. When a confirmed Node bug prevents it,
check the specific observable result with `knownNode` after checking the
other invariants. This reports a TODO for that outcome. A fixed case runs the
normal assertions and prints a reminder to remove the exception. Remove its
entry below at the same time. Edition-specific features can use an explicit
skip, as in the Rust preview's unsupported-option test.

| Node follow-up | Reproduction in the controlled suite |
| --- | --- |
| Credentials and help | [connection](cases/connection.ts) exercises MQTT 5 password-only CONNECT and a sentinel password in help. |
| Invalid protocol | [connection](cases/connection.ts) uses a misspelled transport. Node warns and proceeds to publish over plaintext. |
| Session and exit status | [connection](cases/connection.ts) returns an existing session to a fresh process and rejects `conn` and `sub`. |
| Unconfirmed publications | [publish](cases/publish.ts) interrupts QoS 1 before PUBACK. Check DUP on replay in both protocol versions, MQTT 5 session loss and unknown outcomes with retries disabled. With a clean session, Node sends the message again. |
| Missing SUBACK | [subscribe](cases/subscribe.ts) closes the socket on SUBSCRIBE. Node `sub` exits early with retries enabled. |
| Restored subscriptions | [subscribe](cases/subscribe.ts) resumes a confirmed session and separately denies every new grant after reconnect. Node `sub` exits on session resume and `bench sub` keeps running after denial. |
| Closed stdout | Node exits with EPIPE when [sub](cases/subscribe.ts) writes to a closed pipe or [bench pub](cases/benchmark.ts) loses its progress reader before CONNACK or a rejected PUBACK. |
| Benchmark limit | [benchmark](cases/benchmark.ts) drops two unconfirmed publications. Node sends six PUBLISH packets for a limit of four across a clean reconnect. |

[CI](../../.github/workflows/cli_behavior.yaml) builds and reports each
affected edition separately. Changes to shared tests or this workflow run
both. The Rust job also builds the pinned Node commit, exercises the same
controlled cases and runs both directions against EMQX. See the
[Rust preview notes](../../cli-rs/README.md) for FlowSDK upgrade checks and
temporary limitations.
