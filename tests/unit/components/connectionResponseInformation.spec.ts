import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import mqtt, { MqttClient, IConnackPacket } from 'mqtt'
import { generate } from 'mqtt-packet'
import { Duplex } from 'stream'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import app from '@/store/modules/app'
import { getDefaultRecord } from '@/utils/mqttUtils'

const options = (ConnectionsDetail as any).options

function connack(responseInformation?: string): IConnackPacket {
  return {
    cmd: 'connack',
    sessionPresent: false,
    reasonCode: 0,
    properties: responseInformation === undefined ? undefined : { responseInformation },
  }
}

function createMemoryClient() {
  let stream: Duplex
  const client = new MqttClient(
    () => {
      stream = new Duplex({
        read() {},
        write(_chunk, _encoding, callback) {
          callback()
        },
      })
      return stream
    },
    { clientId: 'response-info-unit-test', protocolVersion: 5, keepalive: 0, reconnectPeriod: 0 },
  )
  return {
    client,
    async connect(responseInformation?: string) {
      const connected = new Promise<void>((resolve) => client.once('connect', () => resolve()))
      stream.push(generate(connack(responseInformation), { protocolVersion: 5 }))
      await connected
      await Vue.nextTick()
    },
    async close() {
      const closed = new Promise<void>((resolve) => client.once('close', () => resolve()))
      stream.destroy()
      await closed
      await Vue.nextTick()
    },
    end() {
      return new Promise<void>((resolve) => client.end(true, {}, () => resolve()))
    },
  }
}

function createContext(client: Partial<MqttClient> = { connected: true }) {
  const state = Vue.observable({ ...app.state, activeConnection: {} } as App)
  return Vue.observable({
    client,
    record: { ...getDefaultRecord(), id: 'A', mqttVersion: '5.0' },
    curConnectionId: 'A',
    activeConnection: state.activeConnection,
    connecting: {} as Record<string, boolean>,
    setConnecting: options.methods.setConnecting,
    changeActiveConnection(payload: Client) {
      app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload)
    },
    $notify: () => {},
    $tc: (key: string) => key,
    setShowClientInfo: () => {},
    resubscribe: async () => {},
    $emit: () => {},
    $log: { info: () => {} },
  })
}

function onConnect(context: ReturnType<typeof createContext>, packet: IConnackPacket) {
  options.methods.onConnect.call(context, packet, {
    client: context.client,
    record: { ...context.record, id: context.curConnectionId },
  })
}

describe('Desktop CONNACK response information', () => {
  let originalAsync: boolean

  beforeEach(() => {
    originalAsync = Vue.config.async
    Vue.config.async = true
  })

  afterEach(() => {
    Vue.config.async = originalAsync
  })

  it('uses the existing connect callback and updates reactively through disconnects and reconnects', async () => {
    const session = createMemoryClient()
    const context = createContext(session.client)
    const view = new Vue({
      computed: {
        responseInformation: () => options.computed.responseInformation.get.call(context),
      },
    }) as Vue & { responseInformation: string }
    const displayedValues: string[] = []
    view.$watch('responseInformation', (value: string) => displayedValues.push(value))
    session.client.on('connect', (packet) => onConnect(context, packet))
    const connectListenerCount = session.client.listenerCount('connect')
    const closeListenerCount = session.client.listenerCount('close')
    try {
      expect(view.responseInformation).to.equal('')
      await session.connect('responses/first')
      expect(view.responseInformation).to.equal('responses/first')
      await session.close()
      expect(view.responseInformation).to.equal('')
      session.client.reconnect()
      await session.connect('responses/reconnected')
      expect(view.responseInformation).to.equal('responses/reconnected')
      await session.close()
      session.client.reconnect()
      await session.connect()
      expect(view.responseInformation).to.equal('')
      expect(context.activeConnection.A.responseInformation).to.equal('')
      expect(displayedValues).to.deep.equal(['responses/first', '', 'responses/reconnected', ''])
      expect(session.client.listenerCount('connect')).to.equal(connectListenerCount)
      expect(session.client.listenerCount('close')).to.equal(closeListenerCount)
    } finally {
      view.$destroy()
      await session.end()
    }
  })

  it('ignores response information on MQTT 3 connections and disconnected clients', () => {
    const context = createContext()
    context.record.mqttVersion = '3.1.1'
    onConnect(context, connack('unexpected'))
    expect(context.activeConnection.A.responseInformation).to.equal('')
    expect(options.computed.responseInformation.get.call(context)).to.equal('')
    context.record.mqttVersion = '5.0'
    onConnect(context, connack('responses/A'))
    expect(options.computed.responseInformation.get.call(context)).to.equal('responses/A')
    context.client.connected = false
    expect(options.computed.responseInformation.get.call(context)).to.equal('')
  })

  it('keeps background reconnect information on the originating connection', async () => {
    const first = createMemoryClient()
    const second = createMemoryClient()
    const context = createContext({ connected: false })
    Object.assign(context, {
      pendingClients: {},
      setPendingClient: options.methods.setPendingClient.bind(context),
      onConnect: options.methods.onConnect.bind(context),
      onError: () => {},
      onReConnect: options.methods.onReConnect.bind(context),
      maxReconnectTimes: 10,
      onDisconnect: () => {},
      onOffline: () => {},
      onMessageArrived: () => {},
      onPacketSent: () => {},
      onPacketReceived: () => {},
    })
    const originalConnect = mqtt.connect
    let client = first.client
    mqtt.connect = (() => client) as typeof mqtt.connect
    try {
      await options.methods.connect.call(context)
      await first.connect('responses/A')
      context.curConnectionId = 'B'
      context.record = { ...context.record, id: 'B' }
      context.client = { connected: false }
      client = second.client
      await options.methods.connect.call(context)
      await second.connect('responses/B')
      await first.close()
      first.client.reconnect()
      expect(context.connecting).to.deep.equal({ A: true, B: false })
      await first.connect('responses/A-reconnected')
      expect(context.connecting).to.deep.equal({ A: false, B: false })
      expect(context.activeConnection.A.responseInformation).to.equal('responses/A-reconnected')
      expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
      expect(context.activeConnection.A.client).to.equal(first.client)
      expect(context.activeConnection.B.client).to.equal(second.client)
      await first.close()
      first.client.reconnect()
      expect(context.connecting).to.deep.equal({ A: true, B: false })
      await first.connect()
      expect(context.connecting).to.deep.equal({ A: false, B: false })
      expect(context.activeConnection.A.responseInformation).to.equal('')
      expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
    } finally {
      mqtt.connect = originalConnect
      await first.end()
      await second.end()
    }
  })

  it('keeps each connection response when switching pages or updating message listeners', () => {
    const context = createContext()
    onConnect(context, connack('responses/A'))
    const connection = context.activeConnection.A
    const subscriptions: SubscriptionModel[] = []
    Vue.set(connection, 'subscriptions', subscriptions)
    context.curConnectionId = 'B'
    context.client = { connected: true }
    onConnect(context, connack('responses/B'))
    expect(options.computed.responseInformation.get.call(context)).to.equal('responses/B')
    context.curConnectionId = 'A'
    context.client = context.activeConnection.A.client
    context.changeActiveConnection({ id: 'A', client: context.client })
    expect(context.activeConnection.A).to.equal(connection)
    expect(context.activeConnection.A.subscriptions).to.equal(subscriptions)
    expect(options.computed.responseInformation.get.call(context)).to.equal('responses/A')
    onConnect(context, connack())
    expect(options.computed.responseInformation.get.call(context)).to.equal('')
    expect(context.activeConnection.B.responseInformation).to.equal('responses/B')
  })
})
