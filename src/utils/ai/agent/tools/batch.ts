import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import type { IPublishPacket } from 'mqtt'
import { pick } from 'lodash'
import { BatchMetadata, decodeBatch } from '@/utils/batchPublishing'
import { batchHexPreview, storeBatchItems } from '@/utils/batchPayload'
import { mqttVersionDict } from '@/utils/constant'
import { AgentToolDeps } from './types'
import { PAYLOAD_LIMIT } from './helpers'
import { publishInput, publishMessage } from './publish'

/* Everything the Agent knows about Batch publishing, an experimental feature that is off by default */

/** `logicalTopic` is the topic without the `$batch/{count}/` prefix of MQTT 3.1.1 */
export interface BatchSummary extends Omit<BatchMetadata, 'carrier'> {
  error?: string
  /** Only the first messages were stored (batch storage mode "summary") */
  summary?: boolean
  /** The format in which the stored messages are written */
  payloadType?: PayloadType
}

/** The model only sees it while Batch publishing is on, see `EXPERIMENTAL_TOOLS` */
export const createBatchTools = (deps: AgentToolDeps): ToolSet => ({
  publish_batch: tool({
    title: 'Publish batch',
    description:
      'Publish several messages to one topic in a single MQTT packet. Only when the user asks for a batch. ' +
      'On MQTT 3.1.1 receivers subscribe to $batch/+/{topic}.',
    inputSchema: publishInput.omit({ payload: true }).extend({
      messages: z.array(z.string()).min(1).describe('One entry per message, each on a single line'),
      qos: z
        .union([z.literal(0), z.literal(1)])
        .optional()
        .describe('Default 0'),
    }),
    execute: async ({ messages, ...input }) => {
      // The connection page takes one message per line, so these would change the number of messages
      if (messages.some((message) => !message || /[\r\n]/.test(message))) {
        throw new Error('Every message must be a single line that is not empty.')
      }
      const result = await publishMessage(deps, { ...input, payload: messages.join('\n') }, { batch: true })
      return { ...result, count: messages.length }
    },
  }),
})

/** The batch of a stored message, without the meta fields that only the message list needs */
export const storedBatch = (meta?: string): { batch?: BatchSummary; encoding?: 'hex' } => {
  let parsed
  try {
    parsed = JSON.parse(meta || '{}')
  } catch {
    // Imported messages can have any text here
  }
  const batch = parsed?.batch
  if (!batch) return {}
  const summary: BatchSummary = pick(batch, ['count', 'logicalTopic', 'error', 'summary'])
  // A batch that could not be decoded is stored as a hex preview
  if (batch.error) return { batch: summary, encoding: 'hex' }
  const payloadType = batch.payloadType ?? parsed.msgType
  return { batch: payloadType ? { ...summary, payloadType } : summary }
}

/** The messages of a received batch, or a hex preview when it cannot be decoded; undefined for any other message */
export const receivedBatch = (
  { store }: AgentToolDeps,
  mqttVersion: string,
  topic: string,
  payload: Buffer,
  packet?: Partial<IPublishPacket>,
): { payload: string; encoding?: 'hex'; batch: BatchSummary } | undefined => {
  const batch = decodeBatch(
    { topic, payload, qos: packet?.qos, retain: packet?.retain, properties: packet?.properties },
    mqttVersionDict[mqttVersion] ?? 4,
    { maxItems: store.getters.batchMaxItems, maxBytes: store.getters.batchMaxBytes },
  )
  if (!batch) return undefined
  const { items, count = 0, logicalTopic, error } = batch
  return items
    ? { payload: JSON.stringify(storeBatchItems(items, 'full', 'Plaintext').items), batch: { count, logicalTopic } }
    : { payload: batchHexPreview(payload, PAYLOAD_LIMIT), encoding: 'hex', batch: { count, logicalTopic, error } }
}
