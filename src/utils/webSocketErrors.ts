import type { MqttClient } from 'mqtt'

// ws reports this when we stop connecting ourselves, for example on cancel or timeout.
const CLOSED_BY_CLIENT = 'WebSocket was closed before the connection was established'

/**
 * Reports why a WebSocket connection was refused, for example because of a wrong path.
 *
 * MQTT.js only emits stream errors that have an error code, and these errors have none.
 * Reconnecting is left to MQTT.js, so the same reason is reported once until a connection succeeds.
 */
export const onWebSocketRefused = (client: MqttClient, report: (reason: string) => void): void => {
  const { protocol } = client.options
  if (protocol !== 'ws' && protocol !== 'wss') return

  let reported = ''
  const watchStream = () => {
    const { stream } = client as MqttClient & { stream: NodeJS.EventEmitter }
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code || error.message === CLOSED_BY_CLIENT || error.message === reported) return
      reported = error.message
      report(reported)
    })
  }
  watchStream()
  // MQTT.js opens the next stream right after this event.
  client.on('reconnect', () => process.nextTick(watchStream))
  client.on('connect', () => (reported = ''))
}
