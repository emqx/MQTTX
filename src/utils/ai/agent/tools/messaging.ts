import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import type { IPublishPacket } from 'mqtt'
import { pick } from 'lodash'
import { matchTopicMethod } from '@/utils/topicMatch'
import { decodeBatch } from '@/utils/batchPublishing'
import { batchHexPreview, splitBatchLines, storeBatchItems } from '@/utils/batchPayload'
import { mqttVersionDict } from '@/utils/constant'
import type { ConnectionView } from '../connectionBridge'
import { AgentToolDeps } from './types'
import { now, PAYLOAD_LIMIT, truncatePayload, withTimeout } from './helpers'
import { emitAgentDataChanged } from '../agentEvents'

const QoS = z.union([z.literal(0), z.literal(1), z.literal(2)])
const SUBSCRIBE_TIMEOUT = 15000
const PAYLOAD_TYPES = ['Plaintext', 'JSON', 'Base64', 'Hex'] as const

interface BatchSummary {
  count: number
  /** The topic without the `$batch/{count}/` prefix of MQTT 3.1.1 */
  logicalTopic: string
  error?: string
  /** Only the first messages were stored (batch storage mode "summary") */
  summary?: boolean
}

interface ReceivedMessage {
  topic: string
  payload: string
  qos: QoS
  retain: boolean
  direction: 'received'
  createAt: string
  encoding?: 'base64' | 'hex'
  batch?: BatchSummary
}

/** A disconnected connection only saves the subscription or drops the message, so the tools require a connection */
const assertConnected = (view: ConnectionView): void => {
  if (!view.getClient().connected) {
    throw new Error(`Connection "${view.record.name}" is not connected. Call connect first.`)
  }
}

/** Decodes an inbound payload, falling back to base64 when it is not valid UTF-8 */
const decodePayload = (buffer: Buffer | string): Pick<ReceivedMessage, 'payload' | 'encoding'> => {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(String(buffer))
  try {
    return { payload: new TextDecoder('utf-8', { fatal: true }).decode(data) }
  } catch {
    return { payload: data.toString('base64'), encoding: 'base64' }
  }
}

/** The batch of a stored message, without the meta fields that only the message list needs */
const storedBatch = (meta?: string): { batch?: BatchSummary } => {
  const batch = meta ? JSON.parse(meta).batch : undefined
  return batch ? { batch: pick(batch, ['count', 'logicalTopic', 'error', 'summary']) } : {}
}

export const createMessagingTools = (deps: AgentToolDeps): ToolSet => ({
  subscribe: tool({
    title: 'Subscribe',
    description: 'Subscribe a connected connection to a topic. nl, rap and rh only apply to MQTT 5.0 connections.',
    inputSchema: z.object({
      connectionId: z.string(),
      topic: z.string(),
      qos: QoS.optional().describe('Default 0'),
      nl: z.boolean().optional().describe('No local, MQTT 5.0 only'),
      rap: z.boolean().optional().describe('Retain as published, MQTT 5.0 only'),
      rh: QoS.optional().describe('Retain handling, MQTT 5.0 only'),
    }),
    execute: async ({ connectionId, topic, qos, nl, rap, rh }) => {
      const view = await deps.bridge.open(connectionId)
      assertConnected(view)
      await withTimeout(
        view.subscribe({ topic, qos: qos ?? 0, nl, rap, rh, disabled: false, createAt: now() }),
        SUBSCRIBE_TIMEOUT,
        `The broker did not answer the subscription to ${topic} within ${SUBSCRIBE_TIMEOUT / 1000}s`,
      )
      if (!(view.record.subscriptions ?? []).some((sub) => sub.topic === topic)) {
        throw new Error(`The broker rejected the subscription to ${topic}`)
      }
      return { subscribed: true, topic, qos: qos ?? 0 }
    },
  }),

  unsubscribe: tool({
    title: 'Unsubscribe',
    description: 'Remove a subscription from a connection.',
    inputSchema: z.object({ connectionId: z.string(), topic: z.string() }),
    execute: async ({ connectionId, topic }) => {
      const view = await deps.bridge.open(connectionId)
      if (!(view.record.subscriptions ?? []).some((sub) => sub.topic === topic)) {
        throw new Error(`Connection "${view.record.name}" is not subscribed to ${topic}`)
      }
      const removed = await view.unsubscribe(topic)
      if (!removed) throw new Error(`The subscription to ${topic} could not be removed`)
      return { unsubscribed: true }
    },
  }),

  publish: tool({
    title: 'Publish',
    description:
      'Publish a message to a topic on a connected connection. payloadType selects how the payload string is encoded. ' +
      'With intervalSeconds the message is published every intervalSeconds seconds until stop_timed_publish is called. ' +
      'With batch the payload holds one message per line and MQTTX sends them all in one MQTT packet (Batch publishing). ' +
      'Use it when the user asks for a batch, instead of publishing the messages one by one. It needs the ' +
      'batchPublishEnabled setting, QoS 0 or 1, and subscribers that can decode MQTTX batches; scripts are skipped. On ' +
      'MQTT 3.1.1 the packet goes to $batch/{count}/{topic}, so subscribe to $batch/+/{topic}, and it cannot be retained.',
    inputSchema: z.object({
      connectionId: z.string(),
      topic: z.string(),
      payload: z.string(),
      qos: QoS.optional().describe('Default 0'),
      retain: z.boolean().optional().describe('Default false'),
      payloadType: z.enum(PAYLOAD_TYPES).optional().describe('Default Plaintext'),
      intervalSeconds: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe('Publish repeatedly every N seconds; omit to publish once'),
      batch: z
        .boolean()
        .optional()
        .describe('Send each line of payload as its own message in one batch packet. Keep a JSON message on one line'),
    }),
    execute: async ({ connectionId, topic, payload, qos, retain, payloadType, intervalSeconds, batch }) => {
      if (batch && !deps.store.getters.batchPublishEnabled) {
        throw new Error(
          'Batch publishing is turned off. Turn it on with update_settings({ batchPublishEnabled: true }), then publish again.',
        )
      }
      const view = await deps.bridge.open(connectionId)
      assertConnected(view)
      const message: PublishDraft = {
        out: true,
        topic,
        payload,
        qos: qos ?? 0,
        retain: retain ?? false,
        properties: {},
        ...(batch ? { batch } : {}),
      }
      const result = {
        published: true,
        topic,
        qos: qos ?? 0,
        // The model checks this against the number of messages it meant to send
        ...(batch ? { batchCount: splitBatchLines(payload).length } : {}),
      }
      if (intervalSeconds) {
        await view.startTimedPublish(message, payloadType ?? 'Plaintext', intervalSeconds)
        if (!view.isTimedPublishing()) {
          throw new Error('The message was rejected, so timed publishing did not start. Publish it once to see why.')
        }
        return {
          ...result,
          timedPublishing: true,
          intervalSeconds,
          hint: 'Call stop_timed_publish with the connectionId to stop it.',
        }
      }
      await view.publish(message, payloadType ?? 'Plaintext')
      return result
    },
  }),

  stop_timed_publish: tool({
    title: 'Stop timed publish',
    description: 'Stop the timed publishing that was started with publish intervalSeconds.',
    inputSchema: z.object({ connectionId: z.string() }),
    execute: async ({ connectionId }) => {
      const view = await deps.bridge.open(connectionId)
      view.stopTimedPublish()
      return { stopped: true }
    },
  }),

  clear_messages: tool({
    title: 'Clear messages',
    description:
      'Delete every stored message of a connection and its topic tree nodes, like the "clear messages" action on the connection page.',
    inputSchema: z.object({ connectionId: z.string() }),
    execute: async ({ connectionId }) => {
      const record = await deps.services.connectionService.get(connectionId)
      if (!record) throw new Error(`Connection ${connectionId} not found`)
      await Promise.all([
        deps.services.topicNodeService.deleteTopicNodesForConnection(connectionId),
        deps.services.messageService.cleanInConnection(connectionId),
      ])
      emitAgentDataChanged('messages', connectionId)
      return { cleared: true, name: record.name }
    },
  }),

  get_messages: tool({
    title: 'Read messages',
    description:
      'Read stored messages of a connection, newest last. Incoming messages are saved once per second and only ' +
      'while the connection is open in MQTTX. The topic may contain MQTT wildcards. A message with batch is one ' +
      'packet that carries batch.count messages: its payload is a JSON array of them when received, one per line ' +
      'when published, and a hex preview when batch.error is set. With batch.summary only the first messages were kept.',
    inputSchema: z.object({
      connectionId: z.string(),
      topic: z.string().optional().describe('Topic filter, supports + and #'),
      direction: z.enum(['all', 'received', 'published']).optional().describe('Default all'),
      limit: z.number().int().min(1).max(50).optional().describe('Default 20'),
    }),
    execute: async ({ connectionId, topic, direction, limit }) => {
      const msgType: MessageType = direction === 'published' ? 'publish' : direction === 'received' ? 'received' : 'all'
      const result = await deps.services.messageService.get(connectionId, {
        limit: limit ?? 20,
        msgType,
        topic,
      })
      return {
        total: result.total,
        messages: result.list.map((message) => ({
          topic: message.topic,
          ...truncatePayload(message.payload),
          qos: message.qos,
          retain: message.retain,
          direction: message.out ? 'published' : 'received',
          createAt: message.createAt,
          ...storedBatch(message.meta),
        })),
      }
    },
  }),

  wait_for_messages: tool({
    title: 'Wait for messages',
    description:
      'Wait for incoming messages on a connected connection. Returns as soon as count messages arrived or after ' +
      'timeoutSeconds. The connection must already be open in MQTTX (call connect or open_connection first). ' +
      'A batch counts as one message and is returned like in get_messages.',
    inputSchema: z.object({
      connectionId: z.string(),
      topic: z.string().optional().describe('Topic filter, supports + and #'),
      count: z.number().int().min(1).max(20).optional().describe('Default 1'),
      timeoutSeconds: z.number().int().min(1).max(120).optional().describe('Default 15'),
    }),
    // The listener must be attached synchronously so a publish in the same step is not missed
    execute: (input, options) => {
      const view = deps.bridge.current()
      if (!view || view.connectionId !== input.connectionId) {
        throw new Error(`Connection ${input.connectionId} is not open in MQTTX. Call connect or open_connection first.`)
      }
      const client = view.getClient()
      if (!client.connected || !client.on || !client.removeListener) {
        throw new Error(`Connection "${view.record.name}" is not connected. Call connect first.`)
      }

      const { batchMaxItems, batchMaxBytes } = deps.store.getters
      const decodeMessage = (topic: string, payload: Buffer, packet?: Partial<IPublishPacket>) => {
        const batch = decodeBatch(
          { topic, payload, qos: packet?.qos, retain: packet?.retain, properties: packet?.properties },
          mqttVersionDict[view.record.mqttVersion] ?? 4,
          { maxItems: batchMaxItems, maxBytes: batchMaxBytes },
        )
        if (!batch) return decodePayload(payload)
        const { items, count = 0, logicalTopic, error } = batch
        if (!items) {
          return {
            payload: batchHexPreview(payload, PAYLOAD_LIMIT),
            encoding: 'hex' as const,
            batch: { count, logicalTopic, error },
          }
        }
        return {
          payload: JSON.stringify(storeBatchItems(items, 'full', 'Plaintext').items),
          batch: { count, logicalTopic },
        }
      }

      const count = input.count ?? 1
      const timeoutMs = (input.timeoutSeconds ?? 15) * 1000
      const messages: ReceivedMessage[] = []

      return new Promise<{ messages: ReceivedMessage[]; timedOut: boolean }>((resolve) => {
        const finish = (timedOut: boolean) => {
          client.removeListener?.('message', handler)
          clearTimeout(timer)
          options.abortSignal?.removeEventListener?.('abort', onAbort)
          resolve({ messages, timedOut })
        }
        const handler = (topic: string, payload: Buffer, packet?: Partial<IPublishPacket>) => {
          if (input.topic && !matchTopicMethod(input.topic, topic)) return
          const decoded = decodeMessage(topic, payload, packet)
          messages.push({
            topic,
            ...decoded,
            ...truncatePayload(decoded.payload),
            qos: (packet?.qos ?? 0) as QoS,
            retain: packet?.retain ?? false,
            direction: 'received',
            createAt: now(),
          })
          if (messages.length >= count) finish(false)
        }
        const onAbort = () => finish(false)
        const timer = setTimeout(() => finish(true), timeoutMs)

        client.on!('message', handler)
        if (options.abortSignal?.aborted) {
          finish(false)
          return
        }
        options.abortSignal?.addEventListener?.('abort', onAbort)
      })
    },
  }),
})
