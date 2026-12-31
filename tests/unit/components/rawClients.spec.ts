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
import { bindMessagePipeline, tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import { ConnectionBridge } from '@/utils/ai/agent/connectionBridge'
import { createConnectionTools } from '@/utils/ai/agent/tools/connections'
import { isConnectionConnected } from '@/utils/ai/agent/mentions'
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
        pendingClients: Object.freeze({}),
        activeConnection: state.activeConnection,
        curConnectionId: 'a',
        record,
        connecting: {},
        disconnectLoding: false,
        maxReconnectTimes: 10,
        showClientInfo: false,
      }),
      computed: {
        client: options.computed.client,
        clientConnected: options.computed.clientConnected,
        connectLoading: options.computed.connectLoading,
      },
      methods: {
        ...Object.fromEntries(
          [
            'setPendingClient',
            'clientOf',
            'setConnecting',
            'isConnecting',
            'connect',
            'onConnect',
            'onError',
            'onReConnect',
            'onDisconnect',
            'onOffline',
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
        resubscribe: async () => {},
        onPacketSent() {},
        onPacketReceived() {},
        notifyMsgWithAgent: (message: string) => errors.push(message),
      },
    })
    context.$log = { info() {}, warn() {}, error() {} }
    context.$t = context.$tc = (key: string) => key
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

  it('finds the pending client of a connection again after another one was shown', async () => {
    await context.connect()
    const shown = context.record
    context.record = { ...shown, id: 'b' }
    expect(context.client.connected).to.equal(false)
    expect(context.client).not.to.equal(fake)
    context.record = shown
    expect(context.client).to.equal(fake)
  })

  it('takes the client from the store once it connected, also on a page that was opened meanwhile', async () => {
    await context.connect()
    const page: any = new Vue({
      data: () => ({ pendingClients: {}, activeConnection: state.activeConnection, record: context.record }),
      computed: { client: options.computed.client },
      methods: { clientOf: options.methods.clientOf },
    })
    try {
      expect(page.client).not.to.equal(fake)
      fake.connected = true
      fake.emit('connect', { properties: {} })
      expect(page.client).to.equal(fake)
      expect(context.pendingClients.a).to.equal(undefined)
      expect(context.client).to.equal(fake)
    } finally {
      page.$destroy()
    }
  })

  it('closes only its own connection when another one is shown before the disconnect is complete', async () => {
    await establish()
    let closed!: () => void
    fake.end = (_force: boolean, callback: () => void) => (closed = callback)
    const other = Object.assign(client(), { connected: true, options: {} })
    const stopped: string[] = []
    bindMessagePipeline(fake, () => stopped.push('a'))
    bindMessagePipeline(other as any, () => stopped.push('b'))
    context.disconnect()
    app.mutations.CHANGE_ACTIVE_CONNECTION(state, { id: 'b', client: other as any })
    context.record = { ...context.record, id: 'b' }
    context.curConnectionId = 'b'
    fake.connected = false
    closed()
    expect(stopped).to.deep.equal(['a'])
    expect(state.activeConnection.a).to.include({ client: fake, connected: false })
    expect(state.activeConnection.b).to.include({ client: other, connected: true })
  })

  describe('events of a connection that is not shown', () => {
    let a: any
    let b: any
    let asked: string[]
    let touched: string[]
    const show = (id: string) => {
      context.record = { ...context.record, id, name: id, reconnect: true }
      context.curConnectionId = id
    }
    const start = async (id: string) => {
      show(id)
      fake = Object.assign(client(), { options: { protocol: 'mqtt', reconnectPeriod: 4000 }, end: fake.end })
      await context.connect()
      return fake
    }
    const establish = async (id: string) => {
      const opened = await start(id)
      opened.connected = true
      opened.emit('connect', { properties: {} })
      return opened
    }
    const interrupt = (target: any) => {
      target.connected = false
      target.emit('close')
      target.emit('reconnect')
    }

    beforeEach(async () => {
      asked = []
      touched = []
      context.notifyMsgWithAgent = (_: string, { connection }: any) => asked.push(connection.id)
      context.setShowClientInfo = (_: boolean, id: string) => touched.push(`panel ${id}`)
      context.resubscribe = async ({ record }: any) => touched.push(`topics ${record.id}`)
      context.$on('reload', () => touched.push(`reload ${context.record.id}`))
      a = await establish('a')
      b = await establish('b')
      touched.length = 0
    })

    afterEach(() => {
      for (const opened of [a, b]) {
        tearDownMessagePipeline(opened)
        opened.removeAllListeners()
      }
    })

    it('closes only the connection that failed, and asks the Agent about that one', () => {
      a.emit('error', new Error('Connection refused: Not authorized'))
      expect({ a: a.connected, b: b.connected }).to.deep.equal({ a: false, b: true })
      b.emit('disconnect', { reasonCode: 139 })
      show('a')
      b.emit('disconnect', { reasonCode: 139 })
      expect(asked).to.deep.equal(['a', 'b', 'b'])
    })

    it('closes the info panel and subscribes the topics of the connection that reconnected', () => {
      interrupt(a)
      a.connected = true
      a.emit('connect', { properties: {} })
      expect(touched).to.deep.equal(['panel a', 'topics a'])
      expect(state.activeConnection.a.connected).to.equal(true)
      interrupt(b)
      b.connected = true
      b.emit('connect', { properties: {} })
      expect(touched).to.deep.equal(['panel a', 'topics a', 'panel b', 'reload b', 'topics b'])
    })

    it('closes the info panel of the connection that connected, and opens that of the one that disconnected', async () => {
      Object.assign(context, {
        setShowClientInfo: options.methods.setShowClientInfo,
        changeShowClientInfo: (payload: ClientInfo) => app.mutations.SHOW_CLIENT_INFO(state, payload),
      })
      state.showClientInfo = {}
      show('a')
      a.emit('connect', { properties: {} })
      show('b')
      context.disconnect()
      show('c')
      const panel = context.showClientInfo
      await new Promise((resolve) => setTimeout(resolve, 550))
      expect(state.showClientInfo).to.deep.equal({ a: false, b: true })
      expect(context.showClientInfo).to.equal(panel)
    })

    it('lets the shown connection connect while the other one reconnects', async () => {
      context.disconnect()
      interrupt(a)
      expect(context.connectLoading).to.equal(false)
      b = await establish('b')
      expect(context.clientConnected).to.equal(true)
      show('a')
      expect(context.connectLoading).to.equal(true)
    })

    it('counts the reconnect attempts of each connection and gives up only the one with too many', () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        interrupt(a)
        interrupt(b)
      }
      expect({ a: a.disconnecting, b: b.disconnecting }).to.deep.equal({ a: undefined, b: undefined })
      b.connected = true
      b.emit('connect', { properties: {} })
      for (let attempt = 0; attempt < 5; attempt++) interrupt(a)
      expect({ a: a.disconnecting, b: b.connected }).to.deep.equal({ a: true, b: true })
    })

    it('cancels only its own connection when a connect of the Agent times out', async () => {
      show('c')
      const c: any = (fake = Object.assign(client(), { options: { protocol: 'mqtt' }, end: fake.end }))
      const view = options.methods.createConnectionView.call(context)
      const result = new ConnectionBridge().connect(view, 60).catch((error: Error) => error.message)
      await new Promise((resolve) => setTimeout(resolve, 20))
      show('b')
      expect(await result).to.include('timed out')
      expect({ b: b.connected, c: c.disconnecting }).to.deep.equal({ b: true, c: true })
    })

    it('deletes the connection the Agent was asked to delete when another one is opened meanwhile', async () => {
      const end = b.end
      b.end = (...args: unknown[]) => setTimeout(() => end.apply(b, args), 10)
      const result: any = tools.delete_connection.execute!({ connectionId: 'b' } as any, {} as any)
      await new Promise((resolve) => setTimeout(resolve, 5))
      show('a')
      expect((await result).deleted).to.equal(true)
      expect(deleted).to.deep.equal(['b'])
    })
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

  it('keeps the dot of a connection mention reactive when a raw client connects and disconnects', async () => {
    const panelVm = new Vue({
      data: () => ({ activeConnection: state.activeConnection, connections: [{ id: 'a', name: 'A' }] }),
      computed: { connectionMentions: (AgentPanel as any).options.computed.connectionMentions },
    }) as Vue & { connectionMentions: Array<{ connected: boolean }> }
    const connected = () => panelVm.connectionMentions[0].connected
    try {
      expect(connected()).to.equal(false)
      await establish()
      await Vue.nextTick()
      expect(connected()).to.equal(true)
      fake.connected = false
      fake.emit('close')
      await Vue.nextTick()
      expect(connected()).to.equal(false)
      fake.connected = true
      fake.emit('connect', { properties: {} })
      await Vue.nextTick()
      expect(connected()).to.equal(true)
    } finally {
      panelVm.$destroy()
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
