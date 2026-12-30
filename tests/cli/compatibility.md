# Rust CLI compatibility with Node v1.14.1

The reference is [Node v1.14.1](https://github.com/emqx/MQTTX/tree/2dd631d4b642740dc2aeee70cc40d7e9314f8144/cli).
See [how to run both editions](README.md#compare-with-node-v1141). The
controlled peer records MQTT packets independently of the CLI. Tests also
check process results and exact output bytes. These notes cover the original
22 failing scenarios and additional regression cases. A difference in validation timing alone does not
imply a protocol error.

## Options and logging

The [options cases](cases/options.ts) use disposable profiles, two loopback
ports and synthetic passwords. Both editions intentionally save credentials
in plaintext with `-so`. Keep those files private.

| Case | Observed on the tag | Rust behavior and migration |
| --- | --- | --- |
| Switch brokers | Both loaded options and INI defaults send the original credentials to the new port. A zero retry limit is saved as ten. | Rust drops inherited credentials when host, port or protocol changes and keeps zero. Supply credentials for the new endpoint explicitly. |
| Clean output | With `output=log` and `-so` a save notice precedes the JSON on stdout. | Rust keeps diagnostics on stderr. On Node, save options separately from a clean capture. |
| Partial file credentials | A section without a protocol still sends the file username and password. | Include the host, port and protocol in the saved section, or pass credentials explicitly. |
| Switch accounts | Overriding `-u` saves and transmits the old password with the new username. | Supply the new password explicitly. With no replacement Rust clears the password. Both editions preserve the tested colon-separated user property. |

The development Node build at `2a998b76` also printed the CONNECT password
on stderr with `--debug`. The tag and Rust did not in these cases. Avoid
enabling that diagnostic on the affected build with live credentials.

## Line input, files and schemas

The [message cases](cases/messages.ts) compare bytes before decoding and
separately check clean output, the raw packet and any saved file.
Terminate the final piped line with a newline on Node. Otherwise CONNECT
can complete before its last line reaches the publish queue. Rust waits
for EOF and also tests input without a final newline.

| Case | Observed on the tag | Rust behavior and migration |
| --- | --- | --- |
| Piped hex | All three line-mode spellings send the literal text `00 ff`. | Rust sends two bytes, `00 ff`. Omit `-f hex` for literal text. |
| Empty pipe and invalid JSON | Empty input opens a connection and can wait indefinitely. An invalid third line with `-f json` is published verbatim after the first line. | Empty input exits successfully without CONNECT. Rust checks every piped line first and reports line 3 without publishing a prefix. |
| Numbered captures | `other-my.trace(10).bin` advances the counter for `my.trace.bin`. | Only the matching stem, decimal counter and extension count. With `my.trace(5).bin` present, Rust creates `(6)` and `(7)`. A signed suffix such as `(+20)` is unrelated. |
| Raw text capture | Saving `00 ff 80` to a new `.txt` replaces invalid UTF-8 bytes with two replacement characters. | Rust saves the original bytes by default. Use `-f binary` explicitly for byte-for-byte captures across editions. |
| Protobuf line input and output | Piped Base64 text bypasses both format conversion and encoding. The saved JSON decodes correctly, but clean `payload` comes from the wire bytes. | Rust decodes Base64 then encodes the message. Read the decoded result from `payload` and the raw bytes from `packet.payload.data`. |
| Avro line input and output | The same pipe and clean-output behavior occurs with a binary Avro datum. | The schema applies per line. Use one Base64-encoded JSON value per line with `-f base64`. The raw packet remains available. |
| Invalid flags and paths | Partial Protobuf flags can be ignored. Both schemas select Protobuf. Unknown types, a malformed Avro schema and a missing directory fail after connecting. | Supply both Protobuf flags or only an Avro path. Create output directories first. Rust rejects all these inputs before CONNECT. Both editions reject simultaneous save and append flags. |
| Protobuf integer IDs | Numeric `uint64` maximum and maximum plus one both encode as zero. `9007199254740993.0` loses one. | Rust preserves exact integers including integral decimal and exponent forms and rejects overflow and fractional IDs. Keep large IDs out of JavaScript floating-point conversions. |
| Quoted Protobuf IDs | The tag rejects quoted decimal and exponent forms after CONNECT. | Rust accepts exact integral forms such as `"9.007199254740993e15"` for integer fields. Ordinary strings are unchanged. |
| Avro integer limits | The largest signed `long` rounds on input and is rejected in both directions. | Rust round-trips `9223372036854775807`. Use an integer-preserving JSON reader. Both editions reject values beyond `int` and `long`. |
| Avro float overflow | A `float` input of `1e40` publishes positive infinity. | Rust rejects the value before CONNECT. Use `double` for this range. |
| Malformed payload | A Protobuf string declaring six bytes with only `hi` available is saved as `hi`. Both decoders reject trailing Avro data. | Rust refuses both without writing a decoded file. Fix the producer's field length or frame boundary. |
| Required proto2 fields | A missing required field inside a repeated message fails after publisher CONNECT. Both receivers reject the invalid message. | Rust validates every element before connecting. Populate the required field in each nested record. |

## Batch, replay and aliases

See the [batch](cases/batch.ts), [cross-command](cases/cross.ts) and
[alias](cases/alias.ts) cases. Negotiated QoS 1 resume is a Rust limitation.

| Case | Observed on the tag | Rust behavior and migration |
| --- | --- | --- |
| Zero-width split | The JavaScript expression `\b` splits `alpha beta` into three items. | Choose a delimiter that consumes bytes. Rust rejects a zero-width match before CONNECT. |
| Negotiated QoS 1 resume | Node checks for a fresh `batch-publish=v1` selection before resending. Without it only the first packet is observed. | FlowSDK can replay before the CLI inspects CONNACK. Rust rejects this combination before connecting. Use `-rp 0`, a clean session or omit negotiation. |
| Batch expiry | With `-e 1` no packet leaves the client. With `-e 2` a 1.1 second PUBACK delay expires the second batch. | Rust subtracts whole elapsed seconds from the original interval for each send. A two-second interval sends 2 then 1 in that scenario. A one-second interval sends only the first packet. |
| Reduced packet limit on resume | After an intact QoS 1 replay, Node rejects a 60-byte packet against the new 55-byte limit. | Rust rechecks and splits only the unsent items into two 53-byte packets. If any item alone exceeds the limit, the entire unsent tail is rejected. |
| Binary file split | `bench pub --split` converts records to UTF-8 text. Bytes `ff` and `80` each become `ef bf bd`. | Rust splits bytes and preserves the final empty record. Use UTF-8 input for identical replay on both editions. |
| Unconfirmed file replay | If the connection drops before PUBACK, a clean reconnect resends the record. | Rust reports the record as unknown and exits with status 1. Check delivery before retrying. |
| Loaded benchmark replay | Both clients replay their own four records in order, but each client's first `ff` byte is replaced. | The same byte-preserving split applies to `benchPub` files. No shared cursor is needed. |
| Saving a multi-item batch | The original PUBLISH contains `A`, an empty item and `B`. Only `B` is saved and replayed. | Rust saves an ordered array. Recreate older lossy options from the original repeated `-m` arguments. |
| Expanded topic | With `%u/topic` and username `$batch/1`, Node saves the options and sends a reserved MQTT 5 batch topic. | Rust checks the expanded name before saving or connecting. Choose a logical topic outside `$batch/`. |
| `pub` without an outgoing alias allowance | With no advertised maximum, QoS 1 sends no PUBLISH and remains pending until the peer disconnects. | Rust reports the zero limit. Omit `-ta` unless the broker grants an outgoing alias. |
| Interactive `pub` after reconnect | If the new connection allows no aliases, the next line fails with `Sending Topic Alias out of range`. | Rust sends the full topic on subsequent lines and keeps other publish properties. |
| `bench pub` without an outgoing alias allowance | The same missing allowance leaves the benchmark at zero until the connection closes. | Rust fails explicitly. `--topic-alias-maximum` advertises the incoming limit and cannot increase the broker's allowance. |
| MQTT 3.1.1 aliases | Explicit aliases including zero and 65536 are ignored and the publication succeeds. | Rust rejects the option before CONNECT. Remove `-ta` for 3.1.1 or use MQTT 5 with an allowed alias. |

## Device simulation

The [simulation tests](cases/simulate.ts) run the four built-ins in both
editions and verify stable IDs, default topics and binary CommonJS output.
Rust also loads the original [example scripts](../../scripts-example/IoT-data-scenarios)
and compares their payload fields and types with its native scenarios. Generated
values and time formatting can differ.

Keep `generator(faker, options)` and return `{ message, topic? }`. Rust embeds
the English Faker locale and accepts the old `number.float({ precision })`
option. Both editions use returned topics literally and respect byte ranges
in `Buffer.from(arrayBuffer, offset, length)` and `buffer.toString(encoding, start, end)`.
If a script depends on Node-specific APIs, check it offline with
`mqttx simulate -f script.js --preview --json` before publishing. See the
[script host and device options](../../cli-rs/README.md#write-a-scenario) for
state, clocks, per-message properties and supported modules.

## Other regression checks

- The [argument cases](cases/arguments.ts) show the tag sending DUP on
  QoS 0 and a Subscription Identifier in client PUBLISH. Remove `--dup` and
  put `-si` on the subscriber. The tag also sends alias zero with MQTT 5.
  The development build no longer sends those invalid packets. See
  [MQTT 5 sections 3.3.1, 3.3.2 and 3.3.4](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html).
- Dropping the first connection confirms that both Node builds retry despite
  an INI limit of zero. Rust stops after the first connection. For portable
  scripts, use `-rp 0` to disable reconnect.
- The [PUBACK cases](cases/batch.ts) echo identical Batch properties and vary
  only the reason code. `0x00` and `0x10` succeed. `0x83` is a rejection.
  `0x01` is absent from [MQTT 5 Table 3-4](https://docs.oasis-open.org/mqtt/mqtt/v5.0/os/mqtt-v5.0-os.html).
  Rust reports an unknown outcome for that malformed response. Check the
  receiver before retrying. In the local MQTT 5 QoS 1 reproduction, EMQX
  6.3.3 returned `0x00` and both publishers succeeded. Mochi MQTT 2.7.9
  returned `0x01` when echoing the properties. Both subscribers received
  all three items even though the publishers exited unsuccessfully.
