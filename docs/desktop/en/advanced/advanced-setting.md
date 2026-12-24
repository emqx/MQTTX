# Create a Connection with Advanced and MQTT 5.0 Settings

When you create a new connection, you can configure the advanced settings and settings for MQTT 5.0 features.

## Configure Advanced Settings

In **Advanced**, set the connection timeout, [Keep Alive](https://www.emqx.com/en/blog/mqtt-keep-alive), Clean Session or Clean Start, automatic reconnection, and MQTT version.

**MQTT Version** defaults to `5.0`; `3.1` and `3.1.1` are also available. With MQTT 5.0, you can set optional properties such as `Session Expiry Interval`, `Receive Maximum`, and `Topic Alias Maximum`.

Enable **Request Response Info** in an MQTT 5.0 connection's advanced settings to request Response Information in CONNACK. If returned, the connection header shows **Response Information** and a copy button, even when its settings are collapsed. Click a long value to view it in full. The value comes from the broker; MQTTX does not generate it. It is hidden for MQTT 3.x connections and after disconnecting.

See [Request Response](https://mqttx.app/docs/advanced#request-response) for the publishing workflow.

![MQTT 5.0 connection settings](../use-desktop/assets/connection-advanced.png)

### Connect Through a Proxy

In **Advanced**, turn on **Proxy**, select **SOCKS5**, **HTTP**, or **HTTPS**, and enter the proxy server's hostname or IP address and port. If the proxy requires authentication, enter both the proxy username and password. Keep the broker address and credentials in the original connection fields.

The proxy applies only to this connection and works with MQTT, MQTTS, WS, and WSS. HTTP and HTTPS proxies must allow `CONNECT` to the broker port. If the proxy connection fails, MQTTX does not fall back to a direct connection.

For an HTTPS proxy, MQTTX verifies the proxy certificate using the default trusted CAs. To use a private CA or a self-signed proxy certificate, select **CA or Self-signed certificates** under **Proxy** and choose the PEM file in **CA File**. This setting applies only to the proxy. Configure the broker CA separately for MQTTS or WSS.

HTTP and SOCKS5 send the proxy username and password without encryption, even when you connect to the broker over MQTTS or WSS. Use an HTTPS proxy to encrypt traffic between MQTTX and the proxy server.

Connection backups exclude proxy passwords. After importing a backup, re-enter the password if the proxy requires authentication.

## Configure Last Will and Testament

In **Last Will and Testament**, configure the message that the broker publishes if the client disconnects unexpectedly.

`Last-Will-QoS` defaults to `0` and `Last-Will-Retain` to `False`. Enter `Last-Will-Topic` and `Last-Will-Payload` to complete the configuration.

![mqttx-willmessage](/images/mqttx-willmessage.png)

Click **Connect** in the upper right corner to create the connection and connect to the broker.
