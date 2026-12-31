import '../mocks/browserStorage'
import { expect } from 'chai'
import { MqttClient } from 'mqtt'
import { Duplex } from 'stream'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import Connections from '@/views/connections/index.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'

const detailOptions = (ConnectionsDetail as any).options
const connectionsOptions = (Connections as any).options

function createMemoryClient(reconnectPeriod = 0): MqttClient {
  return new MqttClient(
    () =>
      new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback()
        },
      }),
    { clientId: 'edit-stops-reconnect-unit-test', keepalive: 0, reconnectPeriod },
  )
}

function createDetailContext(client: MqttClient) {
  const context: any = {
    client,
    record: {
      ...getDefaultRecord(),
      id: 'reconnecting',
      name: 'Reconnecting',
      host: '127.0.0.1',
      clientId: 'edit-stops-reconnect-unit-test',
    },
    connecting: { reconnecting: true },
    $log: { warn: () => {}, info: () => {} },
  }
  context.setConnecting = detailOptions.methods.setConnecting.bind(context)
  context.forceStopToReconnect = detailOptions.methods.forceStopToReconnect.bind(context)
  context.forceCloseTheConnection = detailOptions.methods.forceCloseTheConnection.bind(context)
  return context
}

function endClient(client: MqttClient): Promise<void> {
  return new Promise<void>((resolve) => client.end(true, {}, () => resolve()))
}

describe('Desktop connection errors', () => {
  it('lets MQTT.js reconnect after a socket timeout', async () => {
    const client = createMemoryClient(10)
    const context = createDetailContext(client)
    client.on('error', (error) => detailOptions.methods.onError.call(context, error, context))
    try {
      const reconnect = new Promise<void>((resolve, reject) => {
        client.once('reconnect', () => resolve())
        client.once('end', () => reject(new Error('Client ended before reconnecting')))
      })
      client.stream.destroy(Object.assign(new Error('Socket timeout'), { code: 'ETIMEDOUT' }))
      await reconnect
    } finally {
      await endClient(client)
    }
  })

  for (const [code, period] of [
    [135, 1000],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 1000],
    ['ETIMEDOUT', 0],
  ] as const) {
    it(`ends the client for ${code} with reconnect period ${period}`, async () => {
      const client = createMemoryClient(period)
      const context = createDetailContext(client)
      context.notifyMsgWithAgent = () => {}
      context.$emit = () => {}
      context.$log.error = () => {}
      const ended = new Promise<void>((resolve) => client.once('end', () => resolve()))
      detailOptions.methods.onError.call(context, Object.assign(new Error('Connection error'), { code }), context)
      await ended
    })
  }
})

describe('Desktop editing a connection stops its background reconnect', () => {
  it('stops the reconnecting client when oper changes to edit', async () => {
    const client = createMemoryClient()
    // Simulate a client that failed to connect and keeps auto-reconnecting with a stale config
    client.connected = false
    client.reconnecting = true
    const detailContext = createDetailContext(client)
    const ended = new Promise<void>((resolve) => client.once('end', () => resolve()))

    connectionsOptions.methods.handleOperChange.call({ $refs: { connectionsDetail: detailContext } }, 'edit')

    expect(client.disconnecting).to.equal(true)
    expect(client.reconnecting).to.equal(false)
    await ended
    expect(detailContext.connecting.reconnecting).to.equal(false)
  })

  it('does not stop the client when oper changes to create', async () => {
    const client = createMemoryClient()
    client.connected = false
    client.reconnecting = true
    const detailContext = createDetailContext(client)

    connectionsOptions.methods.handleOperChange.call({ $refs: { connectionsDetail: detailContext } }, 'create')

    expect(client.disconnecting).to.equal(false)
    expect(client.reconnecting).to.equal(true)

    await endClient(client)
  })
})
