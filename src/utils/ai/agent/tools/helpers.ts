import time from '@/utils/time'
import { BROKER_CREDENTIALS, readAgentFields, usesMqtt5 } from '../connectionFields'

export const MASKED = '***'
export const PAYLOAD_LIMIT = 2000

export const hasCredentials = (record: ConnectionModel): boolean =>
  Boolean(
    BROKER_CREDENTIALS.some((name) => record[name as keyof ConnectionModel]) ||
      record.properties?.authenticationData?.length,
  )

export const hasUserProperties = ({ properties }: Pick<ConnectionModel | WillModel, 'properties'>): boolean =>
  Object.keys(properties?.userProperties ?? {}).length > 0

/** Whether connecting sends a will with values that the model never reads */
export const hasPrivateWill = (record: ConnectionModel): boolean => {
  const { lastWillTopic, lastWillPayload, properties } = record.will ?? {}
  if (!lastWillTopic) return false
  return (
    !!lastWillPayload || (usesMqtt5(record) && !!(properties?.correlationData || hasUserProperties({ properties })))
  )
}

/** Whether connecting sends saved secrets. A WebSocket query, user properties and a will can contain them as well */
export const sendsSecrets = (record: ConnectionModel): boolean =>
  hasCredentials(record) || /[?#]/.test(record.path) || hasUserProperties(record) || hasPrivateWill(record)

/** Truncates a payload so a large message cannot flood the model context */
export const truncatePayload = (payload: string): { payload: string; truncated?: boolean } =>
  payload.length > PAYLOAD_LIMIT ? { payload: payload.slice(0, PAYLOAD_LIMIT), truncated: true } : { payload }

/** Removes secrets from a connection record before it is returned to the model */
export const sanitizeConnection = (record: ConnectionModel, connected: boolean) => ({
  id: record.id,
  ...readAgentFields(record),
  hasCredentials: hasCredentials(record),
  ssl: record.ssl,
  connected,
  subscriptions: (record.subscriptions ?? []).map((sub) => ({
    topic: sub.topic,
    qos: sub.qos,
    disabled: sub.disabled,
  })),
})

export const now = (): string => time.getNowDate()

/** Rejects with the message when the promise does not settle in time */
export const withTimeout = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
