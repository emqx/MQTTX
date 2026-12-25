import { z } from 'zod/v4'
import { tool, ToolSet } from 'ai'
import type { IPublishPacket } from 'mqtt'
import { pick } from 'lodash'
import { BatchMetadata, decodeBatch } from '@/utils/batchPublishing'
import { batchHexPreview, splitBatchLines, StoredBatchItem, storeBatchItems } from '@/utils/batchPayload'
import { mqttVersionDict } from '@/utils/constant'
import { AgentToolDeps } from './types'
import { PAYLOAD_LIMIT, truncatePayload } from './helpers'
import { publishInput, publishMessage } from './publish'

/* Everything the Agent knows about Batch publishing, an experimental feature that is off by default */

/** `logicalTopic` is the topic without the `$batch/{count}/` prefix of MQTT 3.1.1 */
export interface BatchSummary extends Omit<BatchMetadata, 'carrier'> {
  error?: string
  /** Only the first messages were stored (batch storage mode "summary") */
  summary?: boolean
  /** The format in which the published messages were written */
  payloadType?: PayloadType
  /** Only for a received batch: the format that the user had selected for incoming messages, not one of the batch */
  selectedReceiveFormat?: PayloadType
  /** By position, such as `2/3`, so that the model can tell them apart */
  messages?: Record<string, StoredBatchItem>
}

/** What takes the place of the payload when a message is a batch */
export interface BatchContent {
  batch: BatchSummary
  /** Only for a batch that cannot be decoded */
  payload?: string
  encoding?: 'hex'
  truncated?: boolean
}

/** The model only sees it while Batch publishing is on, see `EXPERIMENTAL_TOOLS` */
export const createBatchTools = (deps: AgentToolDeps): ToolSet => ({
  publish_batch: tool({
    title: 'Publish batch',
    description:
      'Publish several messages to one topic in a single MQTT packet. Only when the user asks for a batch. ' +
      'On MQTT 3.1.1 receivers subscribe to $batch/+/{topic}. Applied scripts and schemas do not change batches.',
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

/** All messages of a batch together are cut at the length limit of one payload */
const readableBatch = (items: StoredBatchItem[], batch: BatchSummary): BatchContent => {
  const messages: Record<string, StoredBatchItem> = {}
  const content: BatchContent = { batch: { ...batch, messages } }
  let left = PAYLOAD_LIMIT
  for (const [index, item] of items.entries()) {
    const position = `${index + 1}/${batch.count}`
    const text = typeof item === 'string' ? item : item.b64
    left -= position.length
    if (left <= 0) return { ...content, truncated: true }
    messages[position] = typeof item === 'string' ? text.slice(0, left) : { b64: text.slice(0, left) }
    left -= text.length
    if (left < 0) return { ...content, truncated: true }
  }
  return content
}

/** The batch of a stored message, without the meta fields that only the message list needs */
export const storedBatch = (
  { payload, out }: Pick<MessageModel, 'payload' | 'out'>,
  { batch, msgType }: Record<string, any>,
): BatchContent | undefined => {
  if (!batch) return undefined
  const summary: BatchSummary = pick(batch, ['count', 'logicalTopic', 'error', 'summary'])
  // A batch that could not be decoded is stored as a hex preview
  if (batch.error) return { ...truncatePayload(payload), encoding: 'hex', batch: summary }
  const format = batch.payloadType ?? msgType
  if (format) summary[out ? 'payloadType' : 'selectedReceiveFormat'] = format
  try {
    return readableBatch(out ? splitBatchLines(payload) : JSON.parse(payload), summary)
  } catch {
    // Imported messages can have any text here
    return { ...truncatePayload(payload), batch: summary }
  }
}

/** The messages of a received batch, or a hex preview when it cannot be decoded; undefined for any other message */
export const receivedBatch = (
  { store }: AgentToolDeps,
  mqttVersion: string,
  topic: string,
  payload: Buffer,
  packet?: Partial<IPublishPacket>,
): BatchContent | undefined => {
  const batch = decodeBatch(
    { topic, payload, qos: packet?.qos, retain: packet?.retain, properties: packet?.properties },
    mqttVersionDict[mqttVersion] ?? 4,
    { maxItems: store.getters.batchMaxItems, maxBytes: store.getters.batchMaxBytes },
  )
  if (!batch) return undefined
  const { items, count = 0, logicalTopic, error } = batch
  return items
    ? readableBatch(storeBatchItems(items, 'full', 'Plaintext').items, { count, logicalTopic })
    : { payload: batchHexPreview(payload, PAYLOAD_LIMIT), encoding: 'hex', batch: { count, logicalTopic, error } }
}
