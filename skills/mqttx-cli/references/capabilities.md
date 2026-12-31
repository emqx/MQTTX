# CLI capability map

Coverage baseline: repository `cli/src/index.ts` and handlers. All registered executable commands are routed below. The flag table was checked against command registration; consult installed `--help` for argument arity, aliases and changes. This table records availability, not a promise that every combination is valid or bug-free.

## Commands

| Command | Guidance |
| --- | --- |
| `conn`, `pub`, `sub` | [Workflows](workflows.md), [connections](connections.md), [MQTT features](mqtt-features.md), [payloads](payloads.md), [batches](batches.md) |
| `bench conn`, `bench pub`, `bench sub` | [Benchmarks](benchmarks-and-simulation.md) |
| `simulate`, `ls --scenarios` | [Simulation and discovery](benchmarks-and-simulation.md) |
| `init`, `check`, `update` (from v1.13.3) | [Configuration and utilities](configuration.md) |
| Root `--help`, `--version`, `help [command]`, `bench --help` | [Help and version](configuration.md#help-version-update-check-and-discovery) |

## Registered flags

**Network** below means all seven networking commands: `conn`, `pub`, `sub`, `bench conn`, `bench pub`, `bench sub`, `simulate`. Read the benchmark guide for differences in flags also used by ordinary commands, especially topic templates, verbose output, file input and client IDs. Flags absent from a command's row must not be assumed to work there.

| Long option | Commands | Guide |
| --- | --- | --- |
| `--mqtt-version` | Network | [Usage](connections.md) |
| `--hostname` | Network | [Usage](connections.md) |
| `--port` | Network | [Usage](connections.md) |
| `--client-id` | Network | [Usage](connections.md) |
| `--no-clean` | Network | [Usage](mqtt-features.md) |
| `--keepalive` | `conn`, `pub`, `bench conn`, `bench pub`, `simulate` | [Usage](connections.md) |
| `--username` | Network | [Usage](connections.md) |
| `--password` | Network | [Usage](connections.md) |
| `--protocol` | Network | [Usage](connections.md) |
| `--path` | Network | [Usage](connections.md) |
| `--ws-headers` | Network | [Usage](connections.md) |
| `--proxy` | Network | [Usage](connections.md#proxies) |
| `--proxy-ca` | Network | [Usage](connections.md#proxies) |
| `--key` | Network | [Usage](connections.md) |
| `--cert` | Network | [Usage](connections.md) |
| `--ca` | Network | [Usage](connections.md) |
| `--insecure` | Network | [Usage](connections.md) |
| `--alpn` | Network | [Usage](connections.md) |
| `--reconnect-period` | Network | [Usage](connections.md) |
| `--maximum-reconnect-times` | Network | [Usage](connections.md) |
| `--session-expiry-interval` | Network | [Usage](mqtt-features.md) |
| `--receive-maximum` (also `--rcv-max`) | Network | [Usage](mqtt-features.md) |
| `--maximum-packet-size` | Network | [Usage](mqtt-features.md) |
| `--topic-alias-maximum` | Network | [Usage](mqtt-features.md) |
| `--req-response-info` | Network | [Usage](mqtt-features.md) |
| `--no-req-problem-info` | Network | [Usage](mqtt-features.md) |
| `--user-properties` | Network | [Usage](mqtt-features.md) |
| `--will-topic` | Network | [Usage](mqtt-features.md) |
| `--will-message` | Network | [Usage](mqtt-features.md) |
| `--will-qos` | Network | [Usage](mqtt-features.md) |
| `--will-retain` | Network | [Usage](mqtt-features.md) |
| `--will-delay-interval` | Network | [Usage](mqtt-features.md) |
| `--will-payload-format-indicator` | Network | [Usage](mqtt-features.md) |
| `--will-message-expiry-interval` | Network | [Usage](mqtt-features.md) |
| `--will-content-type` | Network | [Usage](mqtt-features.md) |
| `--will-response-topic` | Network | [Usage](mqtt-features.md) |
| `--will-correlation-data` | Network | [Usage](mqtt-features.md) |
| `--will-user-properties` | Network | [Usage](mqtt-features.md) |
| `--save-options` | Network | [Usage](configuration.md) |
| `--load-options` | Network | [Usage](configuration.md) |
| `--debug` | `conn`, `pub`, `sub` | [Usage](connections.md) |
| `--authentication-method` | Network | [Usage](connections.md) |
| `--topic` | `pub`, `sub`, `bench pub`, `bench sub`, `simulate` | [Usage](mqtt-features.md) |
| `--message` | `pub`, `bench pub` | [Usage](payloads.md) |
| `--qos` | `pub`, `sub`, `bench pub`, `bench sub`, `simulate` | [Usage](mqtt-features.md) |
| `--retain` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--dup` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--stdin` | `pub` | [Usage](payloads.md) |
| `--multiline` | `pub` | [Usage](payloads.md) |
| `--line-mode` | `pub` (Node CLI only, also `-lm`) | [Usage](payloads.md) |
| `--payload-format-indicator` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--message-expiry-interval` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--topic-alias` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--response-topic` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--correlation-data` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--subscription-identifier` | `pub`, `sub`, `bench pub`, `bench sub`, `simulate` | [Usage](mqtt-features.md) |
| `--content-type` | `pub`, `bench pub`, `simulate` | [Usage](mqtt-features.md) |
| `--format` | `pub`, `sub` | [Usage](payloads.md) |
| `--conn-user-properties` | `pub`, `sub`, `bench pub`, `bench sub`, `simulate` | [Usage](mqtt-features.md) |
| `--file-read` | `pub`, `bench pub` | [Usage](payloads.md) |
| `--protobuf-path` | `pub`, `sub` | [Usage](payloads.md) |
| `--protobuf-message-name` | `pub`, `sub` | [Usage](payloads.md) |
| `--avsc-path` | `pub`, `sub` | [Usage](payloads.md) |
| `--payload-size` | `pub`, `bench pub` | [Usage](payloads.md) |
| `--batch` | `pub`, `sub`, `bench pub`, `bench sub` (Node CLI only) | [Usage](batches.md) |
| `--batch-max-items` | `pub`, `sub` (Node CLI only) | [Usage](batches.md) |
| `--batch-max-bytes` | `pub`, `sub` (Node CLI only) | [Usage](batches.md) |
| `--batch-negotiate` | `pub`, `bench pub` (Node CLI only) | [Usage](batches.md) |
| `--batch-items` | `bench pub` (Node CLI only) | [Usage](batches.md) |
| `--no_local` | `sub`, `bench sub` | [Usage](mqtt-features.md) |
| `--retain-as-published` | `sub`, `bench sub` | [Usage](mqtt-features.md) |
| `--retain-handling` | `sub`, `bench sub` | [Usage](mqtt-features.md) |
| `--verbose` | `sub`, `bench pub`, `bench sub`, `simulate` | [Usage](payloads.md) |
| `--output-mode` | `sub` | [Usage](payloads.md) |
| `--file-write` | `sub` | [Usage](payloads.md) |
| `--file-save` | `sub` (Node CLI only) | [Usage](payloads.md) |
| `--delimiter` | `sub` | [Usage](payloads.md) |
| `--count` | `bench conn`, `bench pub`, `bench sub`, `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--interval` | `bench conn`, `bench pub`, `bench sub`, `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--message-interval` | `bench pub`, `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--limit` | `bench pub`, `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--max-inflight` | `bench pub`, `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--split` | `bench pub`, `pub` with `--batch` (Node CLI only) | [Usage](benchmarks-and-simulation.md) |
| `--scenario` | `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--file` | `simulate` | [Usage](benchmarks-and-simulation.md) |
| `--scenarios` | `ls` | [Usage](benchmarks-and-simulation.md) |

## Version-specific checks

- `simulate --maximum-reconnect-times` bounds reconnect attempts; use an external deadline for runtime.
- `sub --subscription-identifier` uses a scalar numeric parser despite variadic help; use a scalar per invocation or a typed options-file array.
- A publishing `--subscription-identifier` flag is registered, but client-originated MQTT 5 PUBLISH packets must not contain that property.
- Clean output bypasses the schema-decoded payload, and suppresses readiness/some error logs. Some connection failures return exit code 0.
- Both editions accept `pub -s -M`. On Node v1.14.1, piped input bypasses format and schema conversion. Rust waits for EOF before connecting. Rust builds with `--line-mode` apply conversions to each nonempty line. Older Node builds can convert binary data to text when appending to a file.
- Benchmark subscription readiness can coexist with partial rejections.

The specialized guides explain alternatives. Do not work around these limitations by changing CLI code during a usage task. If a requested behavior cannot be expressed reliably, state the limitation and the closest supported workflow.

## Maintenance and validation

When updating this skill for a new release, compare command registration and installed help with this table, then inspect the affected handlers before changing examples. Recheck the caveats instead of carrying them forward as universal rules. Validate commands against a local broker with explicit bounds and no operational topics; record which combinations were actually exercised. Documentation coverage and live interoperability coverage are separate.

Validation baseline for this revision: the official Linux x64 CLI 1.13.0 and isolated Mosquitto 2.0.22 listeners. Live checks exercised MQTT 3.1/3.1.1/5.0, TLS and mTLS, WebSocket headers, password authentication through an options file, all six format choices, Protobuf/Avro, random payloads, stdin and file input, piped/TTY line modes, numbered file saving and append delimiters, MQTT 5 publication/subscription properties, retained-message clearing, persistent-session delivery, delayed wills, all three benchmark commands, file splitting, all four bundled scenarios, a custom generator, YAML save/load, and `check`. The first-phase checks also verified deadlines, clean-stream parsing and cleanup.

Batch publishing was checked separately with CLI 1.14.1 and EMQX 6.3.3: MQTT 5.0 and 3.1.1 round trips, splitting by item limit, piped input, a custom separator, hex items, retained batches, clean output, rejected packets and options, and `bench pub`/`bench sub`. A broker that accepts `--batch-negotiate` was not available.

SCRAM against an enhanced-auth broker, service-specific ALPN, WSS, interactive `init` completion, and macOS/Windows execution were not live-validated here. Their workflows and flag availability were checked against source/help. Confirm these in the target environment and do not report interoperability success from syntax checks alone. Session/will validation used a separate anonymous single-listener broker after the combined authentication-listener fixture did not deliver those messages; broker configuration is part of the evidence, not a CLI defect diagnosis.
