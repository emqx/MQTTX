# Batch messages

From v1.14.0 of the Node CLI, `--batch` (`-b`) sends several messages on one topic in a single MQTT packet. Use it when the user asks for a batch or wants fewer packets. Repeated `pub` commands, `--multiline` and `bench pub` without `--batch` send one packet per message and are not batches.

If `mqttx pub --help` does not list `--batch`, check `mqttx --version`. The Rust preview (`preview-rs`) does not support batches. A Node CLI without the flag is too old; see [updates](configuration.md) before continuing.

A broker forwards a batch as one message, and each item inside starts with its byte length as an MQTT Variable Byte Integer. Confirm that the subscribers decode this format (`mqttx sub --batch`, or MQTTX Desktop v1.14.0 and later). Other subscribers receive the framed bytes as one payload.

## Publish and subscribe

Start the subscriber first and wait for `Subscribed to ...`:

```sh
mqttx sub -h 127.0.0.1 -p 1883 -l mqtt -V 5.0 \
  -t 'mqttx-test/batch' -q 1 --batch --reconnect-period 0
```

For a few messages, repeat `--message`:

```sh
mqttx pub -h 127.0.0.1 -p 1883 -l mqtt -V 5.0 \
  -t 'mqttx-test/batch' -q 1 --batch -m 'hello' -m '{"temperature":23.5}' --reconnect-period 0
```

For more, put one message per line in a file. Keep each JSON message on one line:

```sh
mqttx pub -h 127.0.0.1 -p 1883 -l mqtt -V 5.0 \
  -t 'mqttx-test/batch' -q 1 --batch --file-read ./items.txt --reconnect-period 0
```

Success prints the number of messages and packets, for example `Published 3 items in 1 batch`. Check both numbers: a wrong item count usually means a message contained a line break, and more than one batch means the input was split to fit a limit.

## Input rules

- Lines can end with LF or CRLF. An empty line is an empty message; the final newline adds none. Use `--split ','` for another separator.
- For piped input use `--file-read /dev/stdin`. `--stdin`, `--multiline` and `--line-mode` are rejected with `--batch`.
- `--format` encodes each message separately. Protobuf, Avro and `--payload-size` do not work with `pub --batch`.
- QoS must be 0 or 1, and Payload Format Indicator must be off. MQTT 3.1 is not supported.
- Do not set the `batch-format` or `batch-size` User Properties; the CLI adds them.

## MQTT 5.0 and 3.1.1

| | MQTT 5.0 | MQTT 3.1.1 |
| --- | --- | --- |
| Topic for `pub` | `demo/topic` | `demo/topic`, sent to `$batch/{count}/demo/topic` |
| Filter for `sub` | `demo/topic` | `'$batch/+/demo/topic'` |
| `--retain` | Supported when everything fits in one packet | Rejected |

On MQTT 3.1.1, quote the filter with single quotes so the shell keeps `$batch`. A `#` or `+` filter does not match topics that start with `$`.

```sh
mqttx sub -h 127.0.0.1 -p 1883 -l mqtt -V 3.1.1 \
  -t '$batch/+/mqttx-test/batch' -q 1 --batch --reconnect-period 0
```

Add `--batch-negotiate` (MQTT 5.0 only) when the broker requires clients to declare batch support. The command then fails unless the broker answers with exactly one `batch-publish=v1`. Brokers that only forward batches do not answer, so leave the flag out by default.

To clear a retained batch, publish an empty retained message without `--batch`.

## Limits

`--batch-max-items` (default 100) and `--batch-max-bytes` (default 65536, including length prefixes) apply to `pub` and `sub`. The publisher splits larger input into several packets. The subscriber drops a whole packet above its limits and prints `Batch rejected (BATCH_LIMIT_EXCEEDED)`, so raise both sides together. On MQTT 5.0, the broker's Maximum Packet Size applies as well.

## Read the output

Default `sub --batch` output shows one record per packet with the message count, then the numbered messages. Messages that are not batches print as usual.

With `--output-mode clean`, a batch is one JSON object without a top-level `payload`; the messages are in `batch.items`. An item that is not valid UTF-8 is an object such as `{"b64":"/wA="}`:

```sh
jq -c 'if .batch then .batch.items[]? else .payload end' messages.json
```

A rejected packet has `batch.error`, a hex preview in `payload` and no `batch.items`. The `Batch rejected` message goes to stderr, so keep stderr apart from the JSON stream.

## Benchmarks

`bench pub --batch` repeats one message `--batch-items` times (`-bi`, default 100) in every packet, and `--limit` counts **packets**. This sends 3 packets, 150 messages in total:

```sh
mqttx bench pub -h 127.0.0.1 -p 1883 -l mqtt -V 5.0 \
  --count 1 --interval 100 --message-interval 200 --limit 3 \
  -t 'mqttx-test/load' -q 1 --batch --batch-items 50 -m 'hello' --reconnect-period 0
```

`bench sub --batch` reports received messages and packets separately. `bench pub --batch` does not accept `--split`, and benchmarks ignore the `pub` and `sub` limits, so size `--batch-items` for the broker.
