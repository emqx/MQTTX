# 高级与 MQTT 5.0 连接设置

创建连接时，可以配置高级设置和 MQTT 5.0 的功能。

## 高级设置

在**高级**区域设置连接超时、[Keep Alive](https://www.emqx.com/zh/blog/mqtt-keep-alive)、Clean Session 或 Clean Start、自动重连和 MQTT 版本。

**MQTT 版本**默认为 `5.0`，也可以选择 `3.1` 或 `3.1.1`。使用 MQTT 5.0 时，可配置会话过期间隔（`Session Expiry Interval`）、接收最大数量（`Receive Maximum`）和主题别名最大值（`Topic Alias Maximum`）等可选属性。

在 MQTT 5.0 连接的高级设置中开启**请求响应信息**，向 Broker 请求 CONNACK 中的 Response Information。Broker 返回该属性后，连接页顶部会显示**响应信息**和复制按钮，折叠设置时也会保留；点击较长的值可查看完整内容。该值由 Broker 提供，MQTTX 不会自行生成。MQTT 3.x 连接或连接断开时不显示。

请求响应消息的发布方式请参阅[请求响应](https://mqttx.app/zh/docs/advanced#请求响应)。

![MQTT 5.0 连接设置](../use-desktop/assets/connection-advanced.png)

### 通过代理连接

在**高级**区域开启**代理**，选择 **SOCKS5**、**HTTP** 或 **HTTPS**，然后填写代理服务器的主机名或 IP 地址和端口。如果代理需要认证，请同时填写代理用户名和密码。Broker 的地址和认证信息仍填在原来的连接设置中。

代理仅对当前连接生效，支持 MQTT、MQTTS、WS 和 WSS。使用 HTTP 或 HTTPS 代理时，代理服务器必须允许通过 `CONNECT` 访问 Broker 端口。代理连接失败时，MQTTX 不会自动改为直连。

使用 HTTPS 代理时，MQTTX 默认使用受信任的 CA 验证代理服务器证书。如果代理使用私有 CA 或自签名证书，请在**代理**区域选择 **CA 或自签名证书**，然后在 **CA 文件**中选择 PEM 格式的 CA 证书或代理自签名证书。此配置仅用于验证代理服务器。使用 MQTTS 或 WSS 时，请单独配置 Broker 的 CA。

即使使用 MQTTS 或 WSS 连接 Broker，HTTP 和 SOCKS5 代理也会以明文传输代理用户名和密码。如需加密 MQTTX 与代理服务器之间的通信，请使用 HTTPS 代理。

连接备份不包含代理密码。导入备份后，如果代理需要认证，请重新填写密码。

## 遗嘱消息

在**遗嘱消息**区域配置客户端意外断开时由 Broker 发布的消息。

`Last-Will-QoS` 默认为 `0`，`Last-Will-Retain` 默认为 `False`。填写 `Last-Will-Topic` 和 `Last-Will-Payload` 即可完成配置。

![遗嘱消息设置](/images/mqttx-willmessage.png)

完成配置后，点击右上角的**连接**按钮，创建连接并连接到 MQTT Broker。
