import { z } from 'zod/v4'
import type { ConnectionView } from '../connectionBridge'
import { AgentToolDeps } from './types'

export const QoS = z.union([z.literal(0), z.literal(1), z.literal(2)])
const PAYLOAD_TYPES = ['Plaintext', 'JSON', 'Base64', 'Hex'] as const

export const publishInput = z.object({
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
})

/** A disconnected connection only saves the subscription or drops the message, so the tools require a connection */
export const assertConnected = (view: ConnectionView): void => {
  if (!view.getClient().connected) {
    throw new Error(`Connection "${view.record.name}" is not connected. Call connect first.`)
  }
}

/** Publishes through the connection page, once or every intervalSeconds. `options` are the page's own extra options */
export const publishMessage = async (
  deps: AgentToolDeps,
  { connectionId, topic, payload, qos, retain, payloadType, intervalSeconds }: z.infer<typeof publishInput>,
  options: Partial<PublishDraft> = {},
) => {
  const view = await deps.bridge.open(connectionId)
  assertConnected(view)
  const message: PublishDraft = {
    out: true,
    topic,
    payload,
    qos: qos ?? 0,
    retain: retain ?? false,
    properties: {},
    ...options,
  }
  const result = { published: true, topic, qos: qos ?? 0 }
  if (!intervalSeconds) {
    await view.publish(message, payloadType ?? 'Plaintext')
    return result
  }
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
