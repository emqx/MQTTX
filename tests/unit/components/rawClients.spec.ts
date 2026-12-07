import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { EventEmitter } from 'events'
import app from '@/store/modules/app'
import mqtt from 'mqtt'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'

const client = () => Object.assign(new EventEmitter(), { connected: false, socket: { bytes: 0 } })

describe('raw active MQTT clients', () => {
  it('updates the reactive status on connect, close, offline and reconnect without a mounted view', async () => {
    const state = Vue.observable({ ...app.state, activeConnection: {} } as App)
    const fake = Object.assign(client(), { options: { protocol: 'mqtt' } })
    const originalConnect = mqtt.connect
    mqtt.connect = (() => fake) as unknown as typeof mqtt.connect
    const noop = () => {}
    const context = {
      client: { connected: false },
      connectLoading: false,
      record: { ...getDefaultRecord(), id: 'a' },
      activeConnection: state.activeConnection,
      changeActiveConnection: (payload: Client) => app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload),
      onConnect: noop,
      onError: noop,
      onReConnect: noop,
      onDisconnect: noop,
      onOffline: noop,
      onMessageArrived: noop,
      onPacketSent: noop,
      onPacketReceived: noop,
      $log: { info: noop },
      notifyMsgWithAgent: (error: string) => {
        throw new Error(error)
      },
    }
    try {
      await (ConnectionsDetail as any).options.methods.connect.call(context)
      expect(fake).not.to.have.property('__ob__')
      expect(state.activeConnection.a.connected).to.equal(false)
      for (const event of ['connect', 'close', 'connect', 'offline', 'connect', 'reconnect']) {
        fake.connected = event === 'connect'
        fake.emit(event, {})
        expect(state.activeConnection.a.connected).to.equal(event === 'connect')
      }
      const replacement = client()
      context.changeActiveConnection({ id: 'a', client: replacement as any })
      fake.emit('connect', {})
      expect(state.activeConnection.a.client).to.equal(replacement)
      expect(state.activeConnection.a.connected).to.equal(false)
    } finally {
      mqtt.connect = originalConnect
      fake.removeAllListeners()
    }
  })

  it('keeps the live client mutable and unobserved while its handle and status stay reactive', async () => {
    const state = Vue.observable({ ...app.state, activeConnection: {} } as App)
    const first = client()
    const change = (value: any, connected = value.connected) =>
      app.mutations.CHANGE_ACTIVE_CONNECTION(state, { id: 'a', client: value, connected })
    change(first)
    const connection = state.activeConnection.a
    const subscriptions: SubscriptionModel[] = []
    Vue.set(connection, 'subscriptions', subscriptions)
    const vm = new Vue({
      computed: {
        liveClient: () => state.activeConnection.a.client,
        online: () => isConnectionConnected(state.activeConnection, 'a'),
      },
    }) as Vue & { liveClient: unknown; online: boolean }
    try {
      expect(vm.liveClient).to.equal(first)
      expect(vm.online).to.equal(false)
      expect(first).not.to.have.property('__ob__')
      expect(first.socket).not.to.have.property('__ob__')
      expect(Object.isFrozen(first)).to.equal(false)
      first.socket.bytes++
      first.connected = true
      change(first, true)
      await Vue.nextTick()
      expect(vm.online).to.equal(true)
      const replacement = client()
      change(replacement)
      expect(vm.liveClient).to.equal(replacement)
      expect(vm.online).to.equal(false)
      expect(state.activeConnection.a).to.equal(connection)
      expect(state.activeConnection.a.subscriptions).to.equal(subscriptions)
      expect(replacement).not.to.have.property('__ob__')
      expect(replacement.socket).not.to.have.property('__ob__')
    } finally {
      vm.$destroy()
    }
  })
})
