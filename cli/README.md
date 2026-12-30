<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/emqx/MQTTX/main/assets/mqttx-logo-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/emqx/MQTTX/main/assets/mqttx-logo.png" />
  <img src="https://raw.githubusercontent.com/emqx/MQTTX/main/assets/mqttx-logo.png" width="480" alt="MQTTX Logo" />
</picture>

# MQTTX CLI

[![GitHub Release](https://img.shields.io/github/release/emqx/mqttx?color=brightgreen)](https://github.com/emqx/mqttx/releases)
![platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey)
![build packages](https://github.com/emqx/MQTTX/workflows/build%20packages/badge.svg)

[![GitHub Downloads](https://img.shields.io/github/downloads/emqx/MQTTX/total?label=GitHub%20Downloads)](https://mqttx.app/downloads)
[![Docker Web Pulls](https://img.shields.io/docker/pulls/emqx/mqttx-web?label=Docker%20Web%20Pulls)](https://hub.docker.com/r/emqx/mqttx-web)
[![Docker CLI Pulls](https://img.shields.io/docker/pulls/emqx/mqttx-cli?label=Docker%20CLI%20Pulls)](https://hub.docker.com/r/emqx/mqttx-cli)  

[![Community](https://img.shields.io/badge/Community-MQTTX-yellow?logo=github)](https://github.com/emqx/MQTTX/discussions)
[![Slack](https://img.shields.io/badge/Slack-EMQX-39AE85?logo=slack)](https://slack-invite.emqx.io/)
[![Discord](https://img.shields.io/discord/931086341838622751?label=Discord&logo=discord)](https://discord.gg/xYGf3fQnES)
[![YouTube](https://img.shields.io/badge/Subscribe-EMQ-FF0000?logo=youtube)](https://www.youtube.com/channel/UC5FjR77ErAxvZENEWzQaO5Q)
[![Twitter Follows](https://img.shields.io/twitter/follow/EMQTech?label=Twitter%20Follows)](https://twitter.com/EMQTech)

---

[MQTTX CLI](https://mqttx.app/cli) is an open source MQTT 5.0 CLI Client and MQTTX on the command line. Designed to help develop and debug MQTT services and applications faster without the need to use a graphical interface.

> [MQTT](https://www.emqx.com/en/blog/the-easiest-guide-to-getting-started-with-mqtt) stands for MQ Telemetry Transport. It is a publish/subscribe, extremely simple and lightweight messaging protocol, designed for constrained devices and low-bandwidth, high-latency or unreliable networks.

## Preview

![mqttx-preview](https://raw.githubusercontent.com/emqx/MQTTX/main/assets/mqttx-cli-preview.png)

## Documentation

Explore the full range of features and learn how to get the most out of MQTTX CLI with our comprehensive [MQTTX CLI Documentation](https://mqttx.app/docs/cli).

## Installation

Install MQTTX CLI with the install script:

macOS / Linux:

```shell
curl -fsSL https://emqx.sh/mqttx | sh
```

Windows (PowerShell):

```powershell
irm https://emqx.sh/mqttx.ps1 | iex
```

Homebrew, npm, Docker and standalone binaries: see the [installation docs](https://mqttx.app/docs/cli/downloading-and-installation).

From v1.13.3, run `mqttx update` to update an existing binary, npm or Homebrew installation in place.

**Installing or upgrading with npm**

This version requires Node.js 24 or later. Check `node --version` and `npm view mqttx-cli@latest version engines` before updating. If you use an older Node.js version, switch to a compatible runtime first. For a new installation or a version manager with separate global packages, run `npm install --global mqttx-cli@latest` under the selected runtime. Verify with `mqttx --version`. Standalone binaries include their own runtime.

## AI Agent Support

### Install or update MQTTX CLI

[INSTALL.md](https://github.com/emqx/MQTTX/blob/main/INSTALL.md) provides installation and update instructions for agents, including environment detection, package selection, and version verification. Give your agent this prompt:

> Read https://raw.githubusercontent.com/emqx/MQTTX/main/INSTALL.md and follow its instructions to install or update MQTTX CLI for this environment. Verify the executable path and version.

### Use the MQTTX CLI skill

The [mqttx-cli skill](https://github.com/emqx/MQTTX/blob/main/skills/mqttx-cli/SKILL.md) helps agents use MQTTX CLI for connection checks, messaging, MQTT 5 features, TLS/authentication, payload codecs, benchmarks, data simulation, and troubleshooting.

Install it with the [Skills CLI](https://github.com/vercel-labs/skills):

```shell
npx skills add emqx/MQTTX --skill mqttx-cli
```

To install from a local checkout, run `npx skills add . --skill mqttx-cli` from the repository root. You can also copy the entire `skills/mqttx-cli` directory (including `references`) into your agent's supported skills directory, or ask the agent to read its `SKILL.md` directly.

Once installed, try a task such as:

> Use the mqttx-cli skill to verify a publish/subscribe round trip against my local broker at 127.0.0.1:1883. Use a unique topic under mqttx-test/, finish within 15 seconds, and report the result.

## Quickstart

Once you've installed MQTTX CLI, you can immediately begin exploring its capabilities. Start with these basic commands. Replace `<your-username>` with a unique, hard-to-guess username, for example a long random string, and use the same username in all clients that need to exchange messages, such as the subscriber and the publisher below.

- **Connect to a Broker**

  ```shell
  mqttx conn -h 'broker.emqx.io' -p 1883 -u '<your-username>'
  ```

- **Subscribe to a Topic**

  ```shell
  mqttx sub -t 'hello' -h 'broker.emqx.io' -p 1883 -u '<your-username>'
  ```

- **Publish a Message**

  ```shell
  mqttx pub -t 'hello' -h 'broker.emqx.io' -p 1883 -u '<your-username>' -m 'from MQTTX CLI'
  ```

For additional information on usage and advanced features, please consult our [Getting Started Guide](https://mqttx.app/docs/cli/get-started).

## Connect through a proxy

Use `--proxy <URL>` with `conn`, `pub`, `sub`, `bench conn`, `bench pub`, `bench sub` or `simulate`. The broker transport (`-l mqtt`, `mqtts`, `ws` or `wss`) is independent of the proxy type. Default proxy ports are 1080 for SOCKS5, 80 for HTTP and 443 for HTTPS.

```shell
mqttx conn -h broker.example.com -p 1883 --proxy socks5://127.0.0.1:1080
mqttx sub -h broker.example.com -p 8084 -l wss -t hello --proxy http://127.0.0.1:8080
mqttx pub -h broker.example.com -p 8883 -l mqtts -t hello -m hi --proxy 'https://alice:p%40ss@proxy.example.com:8443' --proxy-ca ./proxy-ca.pem
```

HTTP and HTTPS proxies must allow CONNECT to the broker port. HTTPS verifies the proxy certificate independently of the broker's `--ca` and `--insecure` settings. Use `--proxy-ca <PATH>` with an HTTPS proxy to trust a private CA or a self-signed proxy certificate in PEM format. Omit it to use the default trusted CAs.

Supply both proxy credentials or omit both. Percent-encode reserved characters in credentials (for example, `%40` for `@`). The broker still uses `-u` and `-P`. HTTP Basic and SOCKS5 username/password authentication send credentials without transport encryption. Command-line arguments may appear in shell history and process listings.

`--save-options` omits the proxy password. When loading a saved authenticated proxy, pass the complete `--proxy` URL again. If the proxy fails, the client never switches to a direct connection.

## Better Together with EMQX

MQTTX is designed to connect to test MQTT Brokers such as EMQX, The one-click connection and simple graphical interface make it easy to connect to EMQX or EMQX Cloud to debug and explore functional features.

[Sign up EMQX Cloud for 14 days free trial](https://www.emqx.com/en/try?product=cloud)

[Download EMQX locally right now](https://www.emqx.com/en/try?product=enterprise)

[Connect your devices to your AI brain with Device Agent](https://www.emqx.com/en/device-agent)

## Get Involved

- Follow [@EMQTech on Twitter](https://twitter.com/EMQTech).
- If you have a specific question, check out our [discussion forums](https://github.com/emqx/emqx/discussions).
- For general discussions, join us on the [official Discord](https://discord.gg/xYGf3fQnES) team.
- Keep updated on [EMQX YouTube](https://www.youtube.com/channel/UC5FjR77ErAxvZENEWzQaO5Q) by subscribing.

## Develop

Recommended version for Node environment:

- Node.js 24 LTS

``` shell
# Clone
git clone git@github.com:emqx/MQTTX.git

# Install dependencies
cd MQTTX/cli
yarn install

# Compiles and hot-reloads for development
yarn run dev

# Compiles and minifies for production
yarn run build
```

After a successful build, the corresponding file for the successful build will appear in the `dist` directory and will need to be used in a Node.js environment.

After building, use the project's pinned `@yao-pkg/pkg` to package the CLI binaries into `release/`.

```shell
yarn package
```

## Contributing

Please make sure to read the [Contributing Guide](https://github.com/emqx/MQTTX/blob/main/.github/CONTRIBUTING.md) before making a pull request.

## Technology Stack

- [TypeScript](https://www.typescriptlang.org/)
- [Node.js](https://nodejs.org/en/)
- [@yao-pkg/pkg](https://github.com/yao-pkg/pkg)
- [MQTT.js](https://github.com/mqttjs/MQTT.js)

## License

Apache License 2.0, see [LICENSE](https://github.com/emqx/MQTTX/blob/main/LICENSE).
