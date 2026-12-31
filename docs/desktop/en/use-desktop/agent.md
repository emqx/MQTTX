# MQTTX Agent

MQTTX Agent is an AI assistant built into MQTTX Desktop for managing connections, publishing and inspecting messages, visualizing data, and troubleshooting devices using natural language.

## Set up your model provider

1. Go to Settings > MQTTX Agent and turn on Enable MQTTX Agent.
2. Enter the API Host and API Key from your model provider. Choose a Model that supports tool calls.
3. Select MQTTX Agent in the sidebar or press `Cmd/Ctrl + J` for full screen. On a connection or script page, click MQTTX Agent to open a floating window.
4. Verify the configuration by sending a read-only query, such as “List my MQTTX connections.” If the reply does not include a tool result, check the API host, API key, and whether the selected model supports tool calling.

| Provider     | API Host                                           |
| ------------ | -------------------------------------------------- |
| DeepSeek     | `https://api.deepseek.com/v1`                      |
| OpenAI       | `https://api.openai.com/v1`                        |
| Anthropic    | `https://api.anthropic.com/v1`                     |
| xAI          | `https://api.x.ai/v1`                              |
| Google       | `https://generativelanguage.googleapis.com/v1beta` |
| SiliconFlow  | `https://api.siliconflow.cn/v1`                    |
| Azure OpenAI | `https://<resourceName>.openai.azure.com`          |

### Use the floating window

Drag the title bar to move the window or an edge to resize it. MQTTX remembers both settings. Click the expand button for full screen. Press `Esc` to return to the floating window or close it.

### Switch models

Click the model name below the chat input to switch models from the same provider. Hover over a model to see its context window, image support, and reasoning options.

![Model menu and reasoning strength](./assets/mqttx-agent.png)

To switch providers, update the host, key, and model in Settings > MQTTX Agent.

### Choose reasoning strength

For models with adjustable reasoning, choose a level below the model list or in Settings > MQTTX Agent > Reasoning strength. Auto uses the provider default. Other options vary by model.

When you switch models, MQTTX selects the closest supported level. The level appears next to the model name unless set to Auto.

### Set the reply style

Starting from v1.14.2, adjust the replies in Settings > MQTTX Agent:

- **Reply preset**: Choose how the Agent replies and what it focuses on: None, Concise answers (default), Professional analysis, AI hardware development, or Robot development.
- **Custom instructions**: Add your own requirements in up to 2,000 characters, such as “I use MQTT 5.0. Write sample code in C.” They take priority over the preset.
- **Thinking**: Normal (default) shows only the status and duration; click it to read the thinking. Verbose always shows the thinking.

The preset and the custom instructions apply from your next message. Custom instructions are sent to your model provider, so keep credentials out of them.

### Use input suggestions

Starting from v1.14.2, the current model suggests your next message after each reply and shows it as gray text in the empty input. Press `Tab` to fill it in, then edit or send it. Each suggestion uses a few extra tokens. To turn this off, go to Settings > MQTTX Agent > Input suggestions.

## Give the Agent useful context

- Starting from v1.14.2, the connection you are viewing appears above the input and is sent with your message. Click `×` to send the message without it. The model still receives the name, ID, address, MQTT version, and status of the connection that is open.
- Type `@` to select other connections with `↑`, `↓`, and `Enter`. They replace the current connection. A green dot means connected. MQTTX sends the connection name and ID to the model and asks it to read the connection before using it.
- Type `/` to choose a Skill for tasks such as connection diagnostics or code generation. The MQTTX CLI Skill suggests commands for you to run in a terminal.
- Paste a screenshot, drag a file into the chat, or click `+`. Your provider receives up to 64 KB per text file. To send images, choose a model that supports image input.

> **Security note:** Keep credentials out of chat. Remove usernames, passwords, API keys, tokens, certificates, private keys, and local paths from messages, attachments, screenshots, and logs.

### Configure connection credentials

Starting from v1.14.0, operations that create or update connection credentials or TLS certificates open a local form in place of the chat input. Credentials, file contents, and local paths remain on your device and are not sent to the model provider.

Describe the broker and the task in chat to open the form:

> Create Factory Demo at `mqtts://broker.example.com:8883` and let me choose the TLS certificates, then connect.

1. Check the broker and port. Enter your username and password if needed. For the same broker, leave the password blank to keep it.
2. Under Certificates, choose a CA certificate if needed. For mutual TLS, also select the client certificate and matching private key. Click `×` on a file row to clear the selection; the file remains on disk.
3. Check server verification and ALPN under Advanced. Click New Connection or Save to confirm, or press `Esc` to cancel.

Starting from v1.14.2, the Agent can also set up a [SOCKS5, HTTP, or HTTPS proxy](../advanced/advanced-setting.md#connect-through-a-proxy) and SCRAM authentication for a connection. Give the proxy type, host, and port, or the SCRAM method, in chat. Then enter the username and password in the local form, where you also choose the CA certificate of an HTTPS proxy. Changing the proxy clears its previous username and password.

Changing brokers clears the credential fields, and saving empty fields removes the previous credentials. User properties and the Last Will message stay in the connection, so the form asks you to confirm before the new broker receives them. With saved WebSocket query parameters, change brokers in the connection editor.

> **v1.13.3 and earlier:** Versions without the local form require entering login details in the [connection editor](./connect.md) and selecting certificates under SSL/TLS. Review [what the provider can see](#message-history-and-privacy) before using `@`.

![CA certificate, client certificate, and private key for Factory Demo](./assets/mqttx-agent-certificates.png)

## Approve actions

Saving credentials and connecting are separate actions. When prompted to connect, click the connection name to inspect the target. Choose Allow once or Deny.

![Connection approval for Factory Demo](./assets/mqttx-agent-connect.png)

Use the permission menu below the chat input. Set the default in Settings > MQTTX Agent > Default permission mode.

- **Ask before actions** (default): Runs reads automatically and asks before connecting, subscribing, publishing, or calling MCP tools. Choosing Allow for this chat lets the same tool run again even on other connections in this chat.
- **Auto**: Skips most approval prompts. Selecting Auto manually requires confirmation once per session; setting Auto as the default applies it automatically on startup.

Switching chats keeps the mode and resets tool approvals.

Both modes always ask before you save credentials, delete data, clear messages or the Topic Tree, or save, test, or apply scripts.

## Common tasks

### Manage connections and messages

For connecting, subscribing, publishing (Plaintext, JSON, Base64, or Hex), scheduling repeated publishes, managing groups, or adjusting app settings, select an existing connection with `@`, or provide broker, protocol, and port for a [new connection](#configure-connection-credentials).

> Connect Factory Demo, subscribe to `factory/+/telemetry`, and show the latest messages.

Confirm the connection status, subscription list, and received messages on the connection page.

Starting from v1.14.2, the Agent can also set the connect timeout, automatic reconnection, MQTT 5.0 connection properties, and the Last Will message.

Starting from v1.14.2, the Agent can also send several messages at once as a [batch](./pub-sub.md#batch-messages). Batch publishing is off by default, and the Agent can turn it on. It asks for approval first, except in Auto mode or after you choose Allow for this chat for changing settings.

### Control a device

To query telemetry and send one-shot control commands, provide the device's MQTT topics and payload formats in chat, subscribe to its telemetry and state topics, and mention the connection with `@`.

| Purpose               | Topic                    | JSON payload               |
| --------------------- | ------------------------ | -------------------------- |
| Temperature telemetry | `home/study/temperature` | `{"temperature":29.4}`     |
| Fan control command   | `home/study/fan/set`     | `{"power":"on","speed":2}` |
| Reported fan state    | `home/study/fan/state`   | `{"power":"on","speed":2}` |

> Check the study temperature. If it exceeds 28°C, set the fan to speed 2 and check the next state report.

Each request executes once and does not configure continuous monitoring. A successful publish only confirms that the broker received the command; verify the actual device state from the subsequent `home/study/fan/state` message.

### Investigate unexpected behavior

Use the Agent to check missing fields, schema drift, missing traffic, or TLS certificate issues.

> Check recent messages from Factory Demo for missing fields or changes in payload structure.

Compare the findings with original messages and logs. If messages are missing, verify the subscription and wait for new data. For TLS issues, ask the Agent to inspect certificate expiry or key matching; when using the local file picker, only check results go to the model.

### Generate code and test data

Request client projects, sample payloads, Protobuf or Avro schemas, or JavaScript payload transformations.

> Generate a Node.js MQTT client that subscribes to `factory/+/telemetry` and prints each message as JSON.

Download generated projects from the ZIP card. For transformations, test with representative payloads before applying them to all connections.

### Explore and present your data

Build a Topic Tree or create Dashboard widgets from received messages.

> Build a Topic Tree for Factory Demo and add a humidity Gauge widget from `factory/+/telemetry`.

Compare the generated view and readings against received messages. For manual configuration, see the [Dashboard guide](./dashboard.md).

## Continue a conversation

- Open history from the sidebar in full screen or the clock button in the floating window. Double-click a title in full screen or use the More menu to rename it. Deleting a chat removes its messages and generated files from `agent-files`.
- At the step limit, click Continue. Max steps per reply defaults to 50 and accepts 10–200.
- Hover over the context bar for token usage and the compaction threshold. `~` marks estimates. Click Earlier conversation compacted to read the summary.

## Use tools from your MCP servers

Add Streamable HTTP or SSE endpoints in Settings > MQTTX Agent > MCP Server Configuration.

```json
{
  "mcpServers": {
    "weather": { "url": "http://127.0.0.1:8000/mcp" },
    "legacy": { "url": "http://127.0.0.1:8001/sse" }
  }
}
```

Save the configuration to invoke tools exposed by the server from chat.

## Message history and privacy

Active subscriptions keep receiving messages even when you leave the connection page. History only includes messages MQTTX received and saved.

Your model provider receives chat context and tool results, which can include broker addresses, topics, payloads, and logs. The local form keeps login details, file contents, and paths out of the chat and model input. Connection tools report whether credentials are configured.

> **v1.13.3 and earlier:** Reading a connection masks the password but can expose the username and local certificate and key paths to the provider.

## Example: connect MQTT operations to a Dashboard

This walkthrough uses a free, temporary Zero EMQX broker to demonstrate the full workflow from connecting and subscribing to visualizing telemetry in a Dashboard.

1. Configure a model provider and open MQTTX Agent. Type `/` in the chat input and select the Zero EMQX Skill.
2. Submit the following request:

   > Create a temporary Zero EMQX broker, save its connection as Factory Demo, connect, and subscribe to `factory/+/telemetry`. Publish 12 JSON messages with `deviceId` and varying `temperature`, `humidity`, and `pressure` values to `factory/line-01/telemetry`, one at a time. Create a Factory Overview dashboard with the three current readings and a temperature trend chart, then open it.

3. In Ask before actions mode, approve the creation, connection, subscription, publishing, and Dashboard actions (saving the connection and connecting are approved separately).
4. Once complete, Factory Demo shows the active connection, subscription, and 12 received JSON messages, while Factory Overview displays the current readings and temperature trend. Select a history range covering the messages to view the full trend.

> **Note:** Zero EMQX brokers are isolated, free, and intended for testing. They expire according to the lifecycle returned by the service, and their passwords remain stored locally in the connection rather than being sent to the model. For manual Dashboard setup and data-source options, see the [Dashboard guide](./dashboard.md).
