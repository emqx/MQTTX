import type { IClientPublishOptions, IConnackPacket, IStream, MqttClient } from 'mqtt'
import { once } from 'lodash'
import { BatchPacket, calculatePublishSize, validateBatchSelection } from './batchPublishing'

type PublishResult = (error?: Error) => void
interface BatchSession {
  pending: Map<number, PublishResult>
  inFlight: Set<number>
  limits?: IConnackPacket['properties']
}
const sessions = new WeakMap<Partial<MqttClient>, BatchSession>()

// MQTT.js 4 does not enforce these CONNACK limits before the first write.
export function batchPublishLimit(
  client: Partial<MqttClient>,
  packet: Omit<BatchPacket, 'payload'>,
): string | undefined {
  const session = sessions.get(client)
  if (!session || client.options?.protocolVersion !== 5) return
  const { limits, inFlight } = session
  if (packet.qos === 1 && limits?.maximumQoS === 0) return 'Maximum QoS'
  if (packet.retain && limits?.retainAvailable === false) return 'Retain Available'
  const alias = packet.properties?.topicAlias
  if (alias != null && (!Number.isInteger(alias) || alias < 1 || alias > (limits?.topicAliasMaximum ?? 0))) {
    return 'Topic Alias Maximum'
  }
  if (packet.qos === 1 && inFlight.size >= (limits?.receiveMaximum ?? 65535)) return 'Receive Maximum'
}

// Track only packets created by the Batch editor. A manual publish can use the same topic or properties.
export function publishQos1Batch(
  client: Partial<MqttClient>,
  topic: string,
  payload: Buffer,
  options: IClientPublishOptions,
  callback: PublishResult,
): void {
  const pending = sessions.get(client)?.pending
  let id: number | undefined
  // MQTT.js 4 may call back again when it deletes the packet after a negative PUBACK.
  const notify = once(callback)
  const cbStorePut = (error?: Error) => {
    if (error) return notify(error)
    // The in-memory store completes synchronously after MQTT.js allocates the packet ID.
    id = client.getLastMessageId!()
    pending?.set(id, notify)
  }
  client.publish!(topic, payload, { ...options, cbStorePut }, (error) => {
    if (id !== undefined) {
      // Forced shutdown can flush the callback before close reports Unknown.
      if (client.disconnecting && error?.message === 'Connection closed') return
      pending?.delete(id)
    }
    notify(error)
  })
}

// MQTT.js 4 checks disconnecting before replay. end(true) would also erase
// the store, so close only the transport and restore automatic reconnect.
function abortResume(client: MqttClient) {
  client.disconnecting = true
  client.prependOnceListener('close', () => {
    client.disconnecting = false
  })
  const { stream } = client as MqttClient & { stream: IStream }
  stream.destroy()
}

// MQTT.js 4 starts replaying its in-memory store before the connect event. Inspect CONNACK at packetreceive.
export function createBatchSessionGuard(
  client: MqttClient,
  deliveryUnknown: () => string,
  onResumeRejected: () => void,
): void {
  const pending = new Map<number, PublishResult>()
  const inFlight = new Set<number>()
  const session: BatchSession = { pending, inFlight }
  sessions.set(client, session)
  const mqtt5 = client.options.protocolVersion === 5
  const localPacketLimit = client.options.properties?.maximumPacketSize
  // The receive window is shared with ordinary QoS 1 and 2 messages on this connection.
  if (mqtt5) {
    client.on('packetsend', (packet) => {
      if (packet.cmd === 'publish' && packet.qos && packet.messageId !== undefined) inFlight.add(packet.messageId)
    })
    client.on('packetreceive', (packet) => {
      if (
        packet.cmd === 'puback' ||
        packet.cmd === 'pubcomp' ||
        (packet.cmd === 'pubrec' && (packet.reasonCode ?? 0) >= 0x80)
      ) {
        if (packet.messageId !== undefined) inFlight.delete(packet.messageId)
      }
    })
  }
  const reportUnknown = () => {
    for (const notify of pending.values()) notify(new Error(deliveryUnknown()))
  }
  client.on('close', () => {
    // MQTT.js 4 copies the broker's limit into our CONNECT options.
    if (mqtt5 && client.options.properties) {
      if (localPacketLimit) client.options.properties.maximumPacketSize = localPacketLimit
      else delete client.options.properties.maximumPacketSize
    }
    if (client.disconnecting || !client.options.reconnectPeriod) reportUnknown()
  })
  client.on('end', reportUnknown)
  // No local selection state until the first successful CONNACK.
  let pinned: boolean | undefined
  const rejectResume = () => {
    reportUnknown()
    if (pinned === undefined) client.end(true)
    else abortResume(client)
    return false
  }
  const resume = (packet: IConnackPacket): boolean => {
    if ((mqtt5 ? packet.reasonCode : packet.returnCode) !== 0) {
      if (!pending.size) return true
      // A refusal says nothing about the lifetime of the previous session.
      abortResume(client)
      return false
    }
    const { properties, sessionPresent } = packet
    session.limits = properties
    inFlight.clear()
    const offer = client.options.properties?.userProperties
    const selected = mqtt5 && validateBatchSelection(offer, properties?.userProperties)
    const missingState = pinned === undefined && offer?.['batch-publish'] !== undefined
    if (mqtt5 && sessionPresent && (missingState || (pinned && !selected))) return rejectResume()
    pinned = selected

    // MQTT 3.1.1 with Clean Session off must retry even when Session Present is false.
    if (mqtt5 ? !sessionPresent : client.options.clean) {
      reportUnknown()
      for (const id of pending.keys()) client.removeOutgoingMessage(id)
      return true
    }

    // MQTT.js's synchronous memory store holds the full topic without the old alias.
    const maxSize = properties?.maximumPacketSize
    for (const messageId of pending.keys()) {
      let allowed = false
      client.outgoingStore.get({ messageId }, (error: Error | null, stored: BatchPacket & { dup: boolean }) => {
        if (error || batchPublishLimit(client, stored)) return
        if (maxSize !== undefined && calculatePublishSize(stored, 5) > maxSize) return
        stored.dup = true
        allowed = true
      })
      if (!allowed) return rejectResume()
    }
    return true
  }
  client.on('packetreceive', (packet) => {
    if (packet.cmd === 'connack' && !resume(packet)) onResumeRejected()
  })
}
