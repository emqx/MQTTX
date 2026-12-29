import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { EventEmitter } from 'events'
import app from '@/store/modules/app'
import mqtt from 'mqtt'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { Container } from 'typedi'
import ConnectionSelect from '@/components/ConnectionSelect.vue'
import ConnectionsList from '@/views/connections/ConnectionsList.vue'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import { createConnectionTools } from '@/utils/ai/agent/tools/connections'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'
import { connectionBridge } from '@/utils/ai/agent/connectionBridge'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import Script from '@/views/script/index.vue'

const client = () => Object.assign(new EventEmitter(), { connected: false, socket: { bytes: 0 } })

describe('raw active MQTT clients', () => {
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

describe('pending and established client lifecycle', () => {
  const options = (ConnectionsDetail as any).options
  const originalGet = Container.get
  const originalConnect = mqtt.connect
  let state: App
  let fake: any
  let context: any
  let routes: unknown[]
  let errors: string[]
  let deleted: string[]
  let topicsDeleted: string[]
  let tools: ReturnType<typeof createConnectionTools>

  beforeEach(() => {
    state = Vue.observable({ ...app.state, activeConnection: {} } as App)
    routes = []
    errors = []
    deleted = []
    topicsDeleted = []
    fake = Object.assign(client(), {
      options: { protocol: 'mqtt' },
      reconnecting: false,
      end(this: any, _force: boolean, callback: () => void) {
        this.connected = false
        this.disconnecting = true
        this.emit('close')
        callback?.()
      },
    })
    mqtt.connect = (() => fake) as typeof mqtt.connect
    const record = { ...getDefaultRecord(), id: 'a', host: 'unreachable.invalid' }
    const connectionService = {
      getAll: async () => [record],
      delete: async (id: string) => {
        deleted.push(id)
        return record
      },
    }
    const topicNodeService = { deleteTopicNodesForConnection: async (id: string) => topicsDeleted.push(id) }
    ;(Container as any).get = (type: any) =>
      type.name === 'ConnectionService' ? connectionService : type.name === 'TopicNodeService' ? topicNodeService : {}
    context = new Vue({
      data: () => ({
        clientReference: Object.freeze({ client: { connected: false, options: {} } }),
        activeConnection: state.activeConnection,
        curConnectionId: 'a',
        record,
        connectLoading: false,
        disconnectLoding: false,
        maxReconnectTimes: 10,
        showClientInfo: false,
      }),
      computed: { client: options.computed.client, clientConnected: options.computed.clientConnected },
      methods: {
        ...Object.fromEntries(
          [
            'connect',
            'onConnect',
            'onError',
            'onReConnect',
            'onDisconnect',
            'onOffline',
            'onClose',
            'onMessageArrived',
            'forceCloseTheConnection',
            'cancel',
            'disconnect',
            'deleteConnection',
            'handleEdit',
          ].map((name) => [name, options.methods[name]]),
        ),
        changeActiveConnection: (payload: Client) => app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload),
        removeActiveConnection: ({ id }: { id: string }) => app.mutations.REMOVE_ACTIVE_CONNECTION(state, id),
        stopTimedSend() {},
        setShowClientInfo() {},
        onPacketSent() {},
        onPacketReceived() {},
        notifyMsgWithAgent: (message: string) => errors.push(message),
      },
    })
    context.$log = { info() {}, warn() {}, error() {} }
    context.$tc = (key: string) => key
    context.$notify = () => {}
    context.$message = { success() {}, warning() {} }
    const router = {
      currentRoute: { query: {}, params: { id: 'a' }, path: '/recent_connections/a' },
      push: async (route: unknown) => {
        routes.push(route)
      },
    }
    Object.defineProperty(context, '$router', { value: router })
    const view = options.methods.createConnectionView.call(context)
    tools = createConnectionTools({
      bridge: { open: async () => view, current: () => view },
      services: { connectionService, topicNodeService, collectionService: { getAll: async () => [] } },
      store: { getters: { activeConnection: state.activeConnection }, dispatch: async () => {} },
      router,
    } as any)
  })

  afterEach(() => {
    tearDownMessagePipeline(fake)
    fake.removeAllListeners()
    context.$destroy()
    mqtt.connect = originalConnect
    Container.get = originalGet
  })

  const establish = async () => {
    await context.connect()
    expect(state.activeConnection).not.to.have.property('a')
    fake.connected = true
    fake.emit('connect', { properties: {} })
    expect(state.activeConnection.a.client).to.equal(fake)
    expect(context.clientConnected).to.equal(true)
  }

  it('retires the automatic retry before a manual connection replaces it', async () => {
    await establish()
    const old = fake
    Object.assign(old, { connected: false, reconnecting: true })
    old.options.reconnectPeriod = 4000
    old.emit('close')
    expect(old.listenerCount('message')).to.equal(1)
    fake = Object.assign(client(), { options: { protocol: 'mqtt' } })
    try {
      await context.connect()
      fake.connected = true
      fake.emit('connect', { properties: {} })
      old.emit('connect', { properties: {} })
      expect(old.disconnecting).to.equal(true)
      expect(old.listenerCount('message')).to.equal(0)
      expect(fake.listenerCount('message')).to.equal(1)
      expect(state.activeConnection.a.client).to.equal(fake)
    } finally {
      tearDownMessagePipeline(old)
    }
  })

  it('keeps background errors, retries and closes on the originating client', async () => {
    await establish()
    fake.options.reconnectPeriod = 4000
    context.curConnectionId = 'b'
    context.record = { ...context.record, id: 'b', reconnect: false }
    const other = {
      connected: true,
      end: () => {
        throw new Error('closed the active client')
      },
    }
    context.client = other
    context.connectLoading = true
    fake.emit('error', Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    fake.emit('close')
    expect(context.connectLoading).to.equal(true)
    context.connectLoading = false
    fake.emit('reconnect')
    expect(context.connectLoading).to.equal(false)
    expect(fake.disconnecting).not.to.equal(true)
    fake.emit('error', new Error('Not authorized'))
    expect(fake.disconnecting).to.equal(true)
    expect(errors).to.deep.equal([])
  })

  it('discards client creation failures after switching connections', async () => {
    mqtt.connect = () => {
      throw new Error('invalid settings')
    }
    const pending = context.connect()
    context.curConnectionId = 'b'
    context.record = { ...context.record, id: 'b' }
    await pending
    expect(errors).to.deep.equal([])
  })

  it('keeps a pending client available to cancel and the Agent bridge without creating an active entry', async () => {
    await context.connect()
    expect(state.activeConnection).not.to.have.property('a')
    expect(context.client).to.equal(fake)
    expect(options.methods.createConnectionView.call(context).getClient()).to.equal(fake)
    expect(fake).not.to.have.property('__ob__')
    context.cancel()
    expect(fake.disconnecting).to.equal(true)
    expect(context.connectLoading).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection).not.to.have.property('a')
  })

  it('shows a failed connection as disconnected, allows editing/deletion, and reports it disconnected to Agent tools', async () => {
    await context.connect()
    fake.emit('error', new Error('connect ECONNREFUSED unreachable.invalid'))
    expect(context.connectLoading).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection).not.to.have.property('a')
    expect(errors[0]).to.include('ECONNREFUSED')
    expect(
      (ConnectionSelect as any).options.methods.getConnectionStatus.call(
        { activeConnection: state.activeConnection },
        'a',
      ),
    ).to.equal(false)
    expect(
      (ConnectionsList as any).options.methods.getDisabledStatus.call({
        activeConnection: state.activeConnection,
        selectedConnection: context.record,
      }),
    ).to.equal(false)
    const result: any = await tools.list_connections.execute!({} as any, {} as any)
    expect(result.connections[0].connected).to.equal(false)
    context.handleEdit('a')
    expect(routes).to.deep.equal([{ path: '/recent_connections/a', query: { oper: 'edit' } }])
    await context.deleteConnection(context.record)
    expect(deleted).to.deep.equal(['a'])
    expect(topicsDeleted).to.deep.equal(['a'])
  })

  it('updates only established entries on close/offline/reconnect and keeps disconnected entries as before', async () => {
    await establish()
    const entry = state.activeConnection.a
    for (const event of ['close', 'connect', 'offline', 'connect', 'reconnect']) {
      fake.connected = event === 'connect'
      fake.emit(event, { properties: {} })
      expect(context.clientConnected).to.equal(event === 'connect')
      expect(state.activeConnection.a).to.equal(entry)
    }
    fake.connected = true
    fake.emit('connect', { properties: {} })
    context.disconnect()
    expect(fake.connected).to.equal(false)
    expect(context.clientConnected).to.equal(false)
    expect(state.activeConnection.a).to.equal(entry)
  })

  it('disconnects and deletes an established connection through the real Agent/view path', async () => {
    await establish()
    const result: any = await tools.delete_connection.execute!({ connectionId: 'a' } as any, {} as any)
    expect(result.deleted).to.equal(true)
    expect(fake.disconnecting).to.equal(true)
    expect(fake.connected).to.equal(false)
    expect(state.activeConnection).not.to.have.property('a')
    expect(deleted).to.deep.equal(['a'])
    expect(topicsDeleted).to.deep.equal(['a'])
    expect(fake.listenerCount('message')).to.equal(0)
    expect(routes).to.deep.equal(['/recent_connections'])
  })

  it('keeps AgentPanel currentConnected reactive when a raw client connects and disconnects', async () => {
    const panelOptions = (AgentPanel as any).options
    const view = options.methods.createConnectionView.call(context)
    connectionBridge.configure({
      router: {
        push: async () => undefined,
        currentRoute: { path: '/recent_connections/a', query: {}, params: { id: 'a' } },
      },
      connectionExists: async () => true,
    })
    connectionBridge.register(view)
    const panelVm = new Vue({
      data: () => ({ activeConnection: state.activeConnection }),
      computed: {
        currentConnectionId: panelOptions.computed.currentConnectionId,
        currentConnected: panelOptions.computed.currentConnected,
      },
    }) as Vue & { currentConnected: boolean }
    try {
      expect(panelVm.currentConnected).to.equal(false)
      await establish()
      await Vue.nextTick()
      expect(panelVm.currentConnected).to.equal(true)
      fake.connected = false
      fake.emit('close')
      await Vue.nextTick()
      expect(panelVm.currentConnected).to.equal(false)
      fake.connected = true
      fake.emit('connect', { properties: {} })
      await Vue.nextTick()
      expect(panelVm.currentConnected).to.equal(true)
    } finally {
      panelVm.$destroy()
      connectionBridge.unregister(view)
    }
  })

  it('ignores toggleAgent and askAgent safely before the async AgentPanel mounts', () => {
    const scriptMethods = (Script as any).options.methods
    const parent = { $refs: {}, $parent: null }
    const detailContext = {
      $parent: parent,
      record: { id: 'a', name: 'Test' },
      getAncestorRef: options.methods.getAncestorRef,
      toggleAgent: options.methods.toggleAgent,
      askAgent: options.methods.askAgent,
    }
    const scriptContext = {
      $parent: parent,
      getAncestorRef: scriptMethods.getAncestorRef,
      toggleAgent: scriptMethods.toggleAgent,
    }
    expect(detailContext.toggleAgent()).to.equal(null)
    expect(() => detailContext.askAgent('help')).not.to.throw()
    expect(scriptContext.toggleAgent()).to.equal(null)
  })
})
