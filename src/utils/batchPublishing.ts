import type { IPublishPacket } from 'mqtt'
import { DEFAULT_BATCH_MAX_ITEMS, DEFAULT_BATCH_MAX_BYTES } from './data'

export interface BatchPacket {
  topic: string
  payload: Buffer
  qos?: number
  retain?: boolean
  properties?: PushPropertiesModel | IPublishPacket['properties']
}

export interface BatchLimits {
  maxItems?: number
  maxBytes?: number
  maxItemBytes?: number
}

export const DEFAULT_BATCH_LIMITS = { maxItems: DEFAULT_BATCH_MAX_ITEMS, maxBytes: DEFAULT_BATCH_MAX_BYTES }

export type BatchCarrier = 'property' | 'topic'

export interface BatchMetadata {
  carrier: BatchCarrier
  logicalTopic: string
  count: number
}

type BatchResult =
  | (BatchMetadata & { items: Buffer[]; error?: undefined })
  | { carrier: BatchCarrier; logicalTopic: string; count?: number; error: string; items?: undefined }

const reject = (code: string): never => {
  throw new Error(code)
}

const parseBatchCount = (text: string): number => {
  if (!/^[1-9][0-9]{0,4}$/.test(text) || String(Number(text)) !== text || Number(text) > 65535) {
    return reject('INVALID_BATCH_COUNT')
  }
  return Number(text)
}

export const validLogicalTopic = (topic: string, carrier: BatchCarrier = 'topic'): boolean =>
  topic.length > 0 &&
  (carrier === 'topic' ? !topic.startsWith('$') : topic !== '$batch' && !topic.startsWith('$batch/')) &&
  !/[\u0000#+]/.test(topic) &&
  Buffer.byteLength(topic) <= 65535 &&
  Buffer.from(topic).toString() === topic

// Keep the raw count so invalid metadata is reported before an invalid count.
const parseTopicCarrier = (topic: string): { countText: string; logicalTopic: string } => {
  const separator = topic.indexOf('/', 7)
  const logicalTopic = topic.slice(separator + 1)
  if (
    !topic.startsWith('$batch/') ||
    separator < 0 ||
    !validLogicalTopic(logicalTopic) ||
    Buffer.byteLength(topic) > 65535
  ) {
    return reject('INVALID_BATCH_TOPIC')
  }
  return { countText: topic.slice(7, separator), logicalTopic }
}

export const buildTopicCarrier = (count: number, topic: string): string => {
  parseBatchCount(String(count))
  const wireTopic = `$batch/${count}/${topic}`
  parseTopicCarrier(wireTopic)
  return wireTopic
}

const values = (properties: PushPropertiesModel['userProperties'], key: string): string[] => {
  const value = properties?.[key]
  if (value === undefined) return []
  if (typeof value === 'string') return [value]
  return value
}

// Marker presence identifies a batch even when its value is invalid.
export const hasMarker = (properties?: PushPropertiesModel['userProperties']): boolean =>
  properties != null &&
  (Object.prototype.hasOwnProperty.call(properties, 'batch-format') ||
    Object.prototype.hasOwnProperty.call(properties, 'batch-size'))

// A $batch topic takes priority over User Properties.
const classifyBatch = (packet: BatchPacket, mqttVersion: number): BatchCarrier | undefined => {
  if (packet.topic === '$batch' || packet.topic.startsWith('$batch/')) return 'topic'
  if (mqttVersion === 5 && hasMarker(packet.properties?.userProperties)) return 'property'
  return undefined
}

const validateBatchMetadata = (packet: BatchPacket, carrier: BatchCarrier): BatchMetadata => {
  if (packet.qos === 2) return reject('UNSUPPORTED_BATCH_QOS')
  const properties = packet.properties
  const userProperties = properties?.userProperties
  let logicalTopic = packet.topic
  let countText: string
  let format = 'v1'
  if (carrier === 'topic') {
    const parsed = parseTopicCarrier(packet.topic)
    logicalTopic = parsed.logicalTopic
    countText = parsed.countText
  } else {
    const formats = values(userProperties, 'batch-format')
    const counts = values(userProperties, 'batch-size')
    if (formats.length !== 1 || counts.length !== 1) return reject('INVALID_BATCH_MARKERS')
    format = formats[0]
    countText = counts[0]
  }
  if (format !== 'v1') return reject('UNSUPPORTED_BATCH_FORMAT')
  if (
    (properties?.payloadFormatIndicator !== undefined &&
      properties.payloadFormatIndicator !== false &&
      (properties.payloadFormatIndicator as boolean | number | null) !== 0) ||
    (carrier === 'topic' && (packet.retain || hasMarker(userProperties)))
  )
    return reject('INVALID_BATCH_METADATA')
  return { carrier, logicalTopic, count: parseBatchCount(countText) }
}

const vbiBytes = (value: number): number => {
  if (!Number.isInteger(value) || value < 0 || value > 268435455) return reject('Packet exceeds the MQTT size limit.')
  if (value < 128) return 1
  if (value < 16384) return 2
  if (value < 2097152) return 3
  return 4
}

// Both carriers use the shortest MQTT VBI for each item's byte length.
export const batchItemSize = (length: number): number => vbiBytes(length) + length

// The status line needs the packet size without allocating the payload.
export const calculateBatchPayloadSize = (
  items: readonly Buffer[],
  limits: BatchLimits = DEFAULT_BATCH_LIMITS,
  bytes = items.reduce((total, item) => total + batchItemSize(item.length), 0),
): number => {
  parseBatchCount(String(items.length))
  const { maxItemBytes } = limits
  if (
    items.length > (limits.maxItems ?? 65535) ||
    bytes > Math.min(limits.maxBytes ?? Infinity, 268435455) ||
    (maxItemBytes !== undefined && items.some((item) => item.length > maxItemBytes))
  ) {
    return reject('BATCH_LIMIT_EXCEEDED')
  }
  return bytes
}

export const encodeBatchPayload = (items: readonly Buffer[], limits: BatchLimits = DEFAULT_BATCH_LIMITS): Buffer => {
  const bytes = calculateBatchPayloadSize(items, limits)
  const payload = Buffer.allocUnsafe(bytes)
  let offset = 0
  items.forEach((item) => {
    let length = item.length
    while (length >= 128) {
      payload[offset++] = (length & 0x7f) | 0x80
      length >>>= 7
    }
    payload[offset++] = length
    item.copy(payload, offset)
    offset += item.length
  })
  return payload
}

const decodeBatchPayload = (payload: Buffer, count: number, limits: BatchLimits, retainedItems: number): Buffer[] => {
  if (count > (limits.maxItems ?? 65535) || payload.length > (limits.maxBytes ?? 268435455)) {
    return reject('BATCH_LIMIT_EXCEEDED')
  }
  if (count > payload.length) return reject('BATCH_COUNT_MISMATCH')
  const items: Buffer[] = []
  let offset = 0
  for (let index = 0; index < count; index++) {
    if (offset === payload.length) return reject('BATCH_COUNT_MISMATCH')
    let length = 0
    for (let shift = 0; ; shift += 7) {
      if (offset === payload.length || shift === 28) return reject('INVALID_ITEM_LENGTH')
      const byte = payload[offset++]
      length |= (byte & 0x7f) << shift
      if (byte < 128) {
        // A redundant final zero would admit a nonminimal VBI.
        if (shift > 0 && byte === 0) return reject('INVALID_ITEM_LENGTH')
        break
      }
    }
    if (length > payload.length - offset) return reject('TRUNCATED_ITEM')
    if (limits.maxItemBytes !== undefined && length > limits.maxItemBytes) return reject('BATCH_LIMIT_EXCEEDED')
    if (index < retainedItems) items.push(payload.subarray(offset, offset + length))
    offset += length
  }
  if (offset !== payload.length) return reject('BATCH_COUNT_MISMATCH')
  return items
}

// Return no items if any frame fails validation.
export const decodeBatch = (
  packet: BatchPacket,
  mqttVersion: number,
  limits: BatchLimits = DEFAULT_BATCH_LIMITS,
  retainedItems = Infinity,
): BatchResult | undefined => {
  const carrier = classifyBatch(packet, mqttVersion)
  if (!carrier) return undefined
  let metadata: BatchMetadata | undefined
  try {
    metadata = validateBatchMetadata(packet, carrier)
    return { ...metadata, items: decodeBatchPayload(packet.payload, metadata.count, limits, retainedItems) }
  } catch (error) {
    return {
      carrier,
      logicalTopic: metadata?.logicalTopic ?? packet.topic,
      count: metadata?.count,
      error: (error as Error).message,
    }
  }
}

const stringBytes = (value: string | Buffer) => 2 + Buffer.byteLength(value)

// The broker's packet limit includes headers and MQTT 5 properties.
export const calculatePublishSize = (
  packet: Omit<BatchPacket, 'payload'> & { payload?: Buffer },
  mqttVersion: number,
  payloadBytes = packet.payload!.length,
): number => {
  let remaining = stringBytes(packet.topic) + (packet.qos ? 2 : 0) + payloadBytes
  if (mqttVersion === 5) {
    const p = packet.properties ?? {}
    let bytes = 0
    if (p.payloadFormatIndicator != null) bytes += 2
    if (p.messageExpiryInterval != null) bytes += 5
    if (p.topicAlias != null) bytes += 3
    if (p.responseTopic != null) bytes += 1 + stringBytes(p.responseTopic)
    if (p.correlationData != null) bytes += 1 + stringBytes(p.correlationData)
    if (p.contentType != null) bytes += 1 + stringBytes(p.contentType)
    if (p.subscriptionIdentifier != null) {
      const ids = Array.isArray(p.subscriptionIdentifier) ? p.subscriptionIdentifier : [p.subscriptionIdentifier]
      ids.forEach((id) => {
        bytes += 1 + vbiBytes(id)
      })
    }
    Object.entries(p.userProperties ?? {}).forEach(([key, value]) => {
      const entries = typeof value === 'string' ? [value] : value
      entries.forEach((entry) => {
        bytes += 1 + stringBytes(key) + stringBytes(entry)
      })
    })
    remaining += vbiBytes(bytes) + bytes
  }
  return 1 + vbiBytes(remaining) + remaining
}

// v1 must appear exactly once in both CONNECT and CONNACK.
export const validateBatchSelection = (
  offer: PushPropertiesModel['userProperties'],
  connack: PushPropertiesModel['userProperties'],
): boolean => {
  const offered = values(offer, 'batch-publish')
  const selected = values(connack, 'batch-publish')
  return offered.length === 1 && offered[0] === 'v1' && selected.length === 1 && selected[0] === 'v1'
}
