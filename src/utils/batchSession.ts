import type { IClientPublishOptions, IConnackPacket, MqttClient } from 'mqtt'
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
  const finish = once((error?: Error) => {
    if (id !== undefined) pending?.delete(id)
    callback(error)
  })
  const cbStorePut = (error?: Error) => {
    if (error) return finish(error)
    // The in-memory store completes synchronously after MQTT.js allocates the packet ID.
    id = client.getLastMessageId!()
    pending?.set(id, finish)
  }
  client.publish!(topic, payload, { ...options, cbStorePut }, (error) => {
    // Forced shutdown can flush the callback before close. Its outcome is still unknown.
    if (client.disconnecting && id !== undefined && error?.message === 'Connection closed') return
    finish(error)
  })
}

// MQTT.js 4 starts replaying its in-memory store before the connect event. Inspect CONNACK at packetreceive.
export function createBatchSessionGuard(
  client: MqttClient,
  deliveryUnknown: () => string,
): (packet: IConnackPacket) => boolean {
  const pending = new Map<number, PublishResult>()
  const inFlight = new Set<number>()
  const session: BatchSession = { pending, inFlight }
  sessions.set(client, session)
  // The receive window is shared with ordinary QoS 1 and 2 messages on this connection.
  if (client.options.protocolVersion === 5) {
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
    for (const finish of pending.values()) finish(new Error(deliveryUnknown()))
  }
  client.on('close', () => {
    if (client.disconnecting || !client.options.reconnectPeriod) reportUnknown()
  })
  client.on('end', reportUnknown)
  let hasSession = false
  let pinned = false
  return (packet: IConnackPacket): boolean => {
    const mqtt5 = client.options.protocolVersion === 5
    if ((mqtt5 ? packet.reasonCode : packet.returnCode) !== 0) return true
    const properties = packet.properties
    session.limits = properties
    inFlight.clear()
    const offer = client.options.properties?.userProperties
    const selected = mqtt5 && validateBatchSelection(offer, properties?.userProperties)
    const missingState = !hasSession && offer?.['batch-publish'] !== undefined
    let blocked = mqtt5 && packet.sessionPresent && (missingState || (pinned && !selected))
    hasSession = true
    pinned = selected

    // MQTT 3.1.1 with Clean Session off must retry even when Session Present is false.
    if (mqtt5 ? !packet.sessionPresent : client.options.clean) {
      for (const [id, finish] of pending) {
        finish(new Error(deliveryUnknown()))
        client.removeOutgoingMessage(id)
      }
      return true
    }

    for (const id of pending.keys()) {
      client.outgoingStore.get({ messageId: id }, (error: Error | null, stored: BatchPacket & { dup: boolean }) => {
        // MQTT.js keeps the full topic and drops Topic Alias in its stored copy.
        if (
          error ||
          properties?.maximumQoS === 0 ||
          (stored.retain && properties?.retainAvailable === false) ||
          (properties?.maximumPacketSize !== undefined &&
            calculatePublishSize(stored, 5) > properties.maximumPacketSize)
        ) {
          blocked = true
          return
        }
        stored.dup = true
      })
    }
    if (blocked) {
      reportUnknown()
      client.end(true)
    }
    return !blocked
  }
}
