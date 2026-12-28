# Rust CLI compatibility with Node v1.14.1

The reference is [Node v1.14.1](https://github.com/emqx/MQTTX/tree/2dd631d4b642740dc2aeee70cc40d7e9314f8144/cli).
See [how to run both editions](README.md#compare-with-node-v1141). The
controlled peer records MQTT packets independently of the CLI. Tests also
check process results and exact output bytes. A difference in validation timing alone does not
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
