# MQTTX Agent

Use natural language in MQTTX Desktop to manage connections, publish and inspect messages, and troubleshoot devices.

## Set up your model provider

1. Go to **Settings → MQTTX Agent** and turn on **Enable MQTTX Agent**.
2. Enter the **API Host** and **API Key** from your model provider. Choose a **Model** that supports tool calls.
3. Select **MQTTX Agent** in the sidebar or press `Cmd/Ctrl + J` for full screen. On a connection or script page, click **MQTTX Agent** to open a floating window.
4. Ask “List my MQTTX connections.” If no tool result appears, check the API host, key, and model's tool support.

| Provider     | API Host                                           |
| ------------ | -------------------------------------------------- |
| OpenAI       | `https://api.openai.com/v1`                        |
| DeepSeek     | `https://api.deepseek.com/v1`                      |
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

To switch providers, update the host, key, and model in **Settings → MQTTX Agent**. Clearing **API Host** restores the saved address if a key is on file.

### Choose reasoning strength

Use the control below the model list or open **Settings → MQTTX Agent → Reasoning strength**. Available options depend on the model. **Auto** uses the provider default. Other options include **Off**, **On**, and levels from **Low** to **Max**.

When you switch models, MQTTX selects the closest supported level. The level appears next to the model name unless set to **Auto**.

## Give the Agent useful context

- Type `@` to select a connection with `↑`, `↓`, and `Enter`. The current connection appears first. A green dot means connected. The Agent reads the selected connection before acting.
- Type `/` to choose a Skill for tasks such as connection diagnostics or code generation. The MQTTX CLI Skill suggests commands for you to run in a terminal.
- Paste a screenshot, drag a file into the chat, or click 📎. Your model provider receives images and up to 64 KB per text file.

**Keep credentials out of chat.** Remove usernames, passwords, API keys, tokens, certificates, private keys, and local paths from messages, attachments, screenshots, and logs.

### Configure connection credentials

When creating a TLS connection or changing credentials, describe the broker and the task in chat.

> Create Factory Demo at `mqtts://broker.example.com:8883` and let me choose the TLS certificates, then connect.

A local form replaces the chat input. In **v1.13.3** or other versions without this form, enter your login details in the [connection editor](./connect.md) and select certificates under **SSL/TLS**. Review [what the provider can see](#message-history-and-privacy) before using `@`.

**Changing brokers clears the credential fields.** Saving empty fields removes the previous credentials. For enhanced authentication or saved WebSocket query parameters, change brokers in the connection editor.

1. Check the broker and port. Enter your username and password if needed. For the same broker, leave the password blank to keep it.
2. Under **Certificates**, choose a CA certificate if needed. For mutual TLS, also select the client certificate and matching private key. Hover over the row and click **×**, or focus **×** with `Tab` and press `Enter`. The file stays on disk.
3. Check server verification and ALPN under **Advanced**. Click **New Connection** or **Save** to confirm, or press `Esc` to cancel.

![CA certificate, client certificate, and private key for Factory Demo](./assets/mqttx-agent-certificates.png)

## Approve actions

Saving credentials and connecting are separate actions. When prompted to connect, click the connection name to inspect the target. Choose **Allow once** or **Deny**. Pressing `Esc` in the prompt denies the request.

![Connection approval for Factory Demo](./assets/mqttx-agent-connect.png)

Use the permission menu below the chat input. Set the default in **Settings → MQTTX Agent → Default permission mode**.

- **Ask before actions** (default) runs reads automatically and asks before connecting, subscribing, publishing, or calling MCP tools. **Allow for this chat** lets the same tool run again even on other connections in this chat.
- **Auto** skips most prompts. MQTTX asks you to confirm the first time you enable it in a session.

Switching chats keeps the mode and resets tool approvals.

Both modes always ask before you save credentials, delete data, clear messages or the Topic Tree, or save, test, or apply scripts.

## Common tasks

### Manage connections and messages

Select a saved connection with `@` or specify the broker, protocol, and port for a [new connection](#configure-connection-credentials).

> Connect Factory Demo, subscribe to `factory/+/telemetry`, and show the latest messages.

Check the connection status, subscriptions, and received messages on the connection page. You can also publish Plaintext, JSON, Base64, or Hex messages, schedule repeated publishes, manage connection groups, and change app settings.

### Control a device

Give the Agent your device's MQTT topics and payload formats. For example, subscribe to the temperature and fan state topics below, then select the connection with `@`.

| Purpose               | Topic                    | JSON payload               |
| --------------------- | ------------------------ | -------------------------- |
| Temperature telemetry | `home/study/temperature` | `{"temperature":29.4}`     |
| Fan control command   | `home/study/fan/set`     | `{"power":"on","speed":2}` |
| Reported fan state    | `home/study/fan/state`   | `{"power":"on","speed":2}` |

> Check the study temperature. If it exceeds 28°C, set the fan to speed 2 and check the next state report.

This runs once. After publishing, verify that a new `home/study/fan/state` message reports `{"power":"on","speed":2}`. A successful publish alone cannot confirm the fan speed.

### Investigate unexpected behavior

> Check recent messages from Factory Demo for missing fields or changes in payload structure.

Compare the results with the original messages and logs. If messages are missing, check the subscription and wait for new data. For TLS issues, ask the Agent to check certificate expiry or key matching. Use the local file picker when available. Only the check results go to the model.

### Generate code and test data

> Generate a Node.js MQTT client that subscribes to `factory/+/telemetry` and prints each message as JSON.

Download generated projects from the ZIP card. You can also request test data, Protobuf or Avro schemas, and JavaScript transformations. Test with representative payloads before applying a transformation to **all connections**.

### Explore and present your data

Ask for a Topic Tree or specify a connection, topic filter, and payload fields for a chart. Compare the readings with received messages. The [Dashboard guide](./dashboard.md) includes a complete example using a free, temporary Zero EMQX broker.

## Continue a conversation

- Open history from the sidebar in full screen or the clock button in the floating window. Double-click a title in full screen or use `···` to rename it. Deleting a chat removes its messages and generated files from `agent-files`.
- At the step limit, click **Continue**. **Max steps per reply** defaults to 50 and accepts 10–200.
- Hover over the context bar for token usage and the compaction threshold. `~` marks estimates. Click **Earlier conversation compacted** to read the summary.

## Use tools from your MCP servers

Add Streamable HTTP or SSE endpoints in **Settings → MQTTX Agent → MCP Server Configuration**.

```json
{
  "mcpServers": {
    "weather": { "url": "http://127.0.0.1:8000/mcp" },
    "legacy": { "url": "http://127.0.0.1:8001/sse" }
  }
}
```

Save the configuration, ask the Agent to run a tool from the server, and check the result.

## Message history and privacy

Active subscriptions keep receiving messages even when you leave the connection page. History only includes messages MQTTX received and saved.

Your model provider receives chat context and tool results, which can include broker addresses, topics, payloads, and logs. The local form keeps login details, file contents, and paths out of the chat and model input. Connection tools report whether credentials are configured.

In **v1.13.3**, reading a connection masks the password but can expose the username and local certificate and key paths to the provider.
