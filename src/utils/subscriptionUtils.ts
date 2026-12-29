import type { IClientSubscribeOptions, MqttClient } from 'mqtt'
import { setMQTT5Properties } from './mqtt5Properties'

/**
 * Build MQTT 5.0 properties for the SUBSCRIBE packet.
 * Returns undefined when neither subscriptionIdentifier nor userProperties is set.
 */
export const setSubscribeMQTT5Properties = (
  option: Pick<SubscriptionModel, 'subscriptionIdentifier' | 'userProperties'>,
): IClientSubscribeOptions['properties'] => {
  const { subscriptionIdentifier, userProperties } = option
  const properties: NonNullable<IClientSubscribeOptions['properties']> = {}
  if (subscriptionIdentifier) {
    properties.subscriptionIdentifier = subscriptionIdentifier
  }
  if (userProperties && Object.keys(userProperties).length > 0) {
    properties.userProperties = { ...userProperties }
  }
  return Object.keys(properties).length > 0 ? properties : undefined
}

type SubscribeOptions = Pick<
  SubscriptionModel,
  'qos' | 'nl' | 'rap' | 'rh' | 'subscriptionIdentifier' | 'userProperties'
>

export interface SubscribeResult {
  /** Set when nothing was subscribed because the request itself failed */
  error?: Error
  accepted: string[]
  /** The topics that the broker rejected, with their reason codes */
  rejected: { topic: string; code: number }[]
}

/** Send a SUBSCRIBE and wait for the answer of the broker */
export const subscribeTopics = (
  client: Pick<MqttClient, 'subscribe'>,
  topics: string | string[],
  { qos, nl, rap, rh, subscriptionIdentifier, userProperties }: SubscribeOptions,
  mqttVersion: string,
): Promise<SubscribeResult> =>
  new Promise((resolve) => {
    const options: IClientSubscribeOptions =
      mqttVersion === '5.0'
        ? { qos, nl, rap, rh, properties: setSubscribeMQTT5Properties({ subscriptionIdentifier, userProperties }) }
        : { qos }
    client.subscribe(topics, options, (error, granted, packet) => {
      const result: SubscribeResult = { accepted: [], rejected: [] }
      // MQTT.js leaves requested QoS in granted when any topic is rejected.
      if (error && (!packet || packet.granted.length !== granted?.length)) {
        resolve({ ...result, error })
        return
      }
      granted?.forEach((grant, index) => {
        const code = packet?.granted[index] ?? grant.qos
        if (typeof code !== 'number') return
        if ([0, 1, 2].includes(code)) result.accepted.push(grant.topic)
        else result.rejected.push({ topic: grant.topic, code })
      })
      resolve(result)
    })
  })

/**
 * Whether subscriptions survive a reconnect: the broker keeps the session after the client
 * disconnects and the client resumes it instead of starting clean. Subscriptions removed
 * while offline would then still be active on the broker after reconnecting.
 */
export const hasPersistentSession = (
  connection: Pick<ConnectionModel, 'clean' | 'mqttVersion' | 'properties'>,
): boolean => {
  if (connection.clean) {
    return false
  }
  if (connection.mqttVersion !== '5.0') {
    return true
  }
  // MQTT 5.0 ends the session on disconnect unless the Session Expiry Interval sent in CONNECT is set
  return Number(setMQTT5Properties(connection)?.sessionExpiryInterval) > 0
}
