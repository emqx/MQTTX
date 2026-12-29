import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { EventEmitter } from 'events'
import { Container } from 'typedi'
import mqtt from 'mqtt'
import app from '@/store/modules/app'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import SubscriptionsList from '@/components/SubscriptionsList.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

const page = (ConnectionsDetail as any).options
const list = (SubscriptionsList as any).options
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Saved topics of a connection', () => {
  const originalGet = Container.get
  const originalConnect = mqtt.connect
  let saved: Record<string, SubscriptionModel[]>
  let clients: Record<string, any>
  let context: any
  let subList: any
  let asked: string[]
  let whileSaving: () => void

  const sub = (topic: string, disabled = false) =>
    ({ id: topic, topic, qos: 0, disabled, color: '#34c388', createAt: '2026' } as SubscriptionModel)
  const load = (id: string) => ({
    ...getDefaultRecord(),
    id,
    name: id,
    host: 'unreachable.invalid',
    mqttVersion: '5.0',
    subscriptions: saved[id].map((item) => ({ ...item })),
  })
  const savedTopics = (id: string) => saved[id].map(({ topic }) => topic)

  const createClient = (resubscribe: boolean) => {
    const client: any = new EventEmitter()
    const request =
      (type: string) =>
      (topics: string | string[], ...args: any[]) => {
        const topic = String(topics)
        const callback = args.pop()
        const answer = (code = 0) =>
          type === 'subscribe' ? callback(null, [{ topic, qos: 0 }], { granted: [code] }) : callback()
        client.requests.push(`${type} ${topic}`)
        client.answers.push(answer)
      }
    return Object.assign(client, {
      connected: false,
      options: { protocol: 'mqtt', resubscribe },
      requests: [],
      answers: [],
      subscribe: request('subscribe'),
      unsubscribe: request('unsubscribe'),
      end: (_force: boolean, callback?: () => void) => callback?.(),
    })
  }
  const show = (id: string) => {
    context.record = load(id)
    context.curConnectionId = id
  }
  const start = async (id: string, resubscribe = true) => {
    show(id)
    const client = (clients[id] = createClient(resubscribe))
    mqtt.connect = (() => client) as typeof mqtt.connect
    await context.connect()
    return client
  }
  const accept = (client: any) => {
    client.connected = true
    client.emit('connect', { properties: {} })
  }
  const answerAll = async (client: any) => {
    await wait()
    while (client.answers.length) {
      client.answers.shift()()
      await wait()
    }
  }
  const establish = async (id: string) => {
    const client = await start(id)
    accept(client)
    await answerAll(client)
    client.requests.length = 0
    return client
  }

  beforeEach(() => {
    saved = { a: [sub('a/1'), sub('a/off', true), sub('a/2')], b: [sub('b/1'), sub('a/1')] }
    clients = {}
    asked = []
    whileSaving = () => {}
    const state = Vue.observable({ ...app.state, activeConnection: {}, showClientInfo: {} } as App)
    const services: Record<string, unknown> = {
      ConnectionService: { get: async (id: string) => load(id) },
      SubscriptionService: {
        updateSubscriptions: async (id: string, subscriptions: SubscriptionModel[]) => {
          whileSaving()
          saved[id] = subscriptions.map((item) => ({ ...item }))
        },
      },
    }
    ;(Container as any).get = (type: { name: string }) => services[type.name] ?? {}
    context = new Vue({
      data: () => ({
        pendingClients: Object.freeze({}),
        activeConnection: state.activeConnection,
        curConnectionId: 'a',
        record: load('a'),
        connecting: {},
        maxReconnectTimes: 10,
        showClientInfo: false,
      }),
      computed: {
        client: page.computed.client,
        connectLoading: page.computed.connectLoading,
        subListRef: () => subList,
      },
      methods: {
        ...page.methods,
        changeActiveConnection: (payload: Client) => app.mutations.CHANGE_ACTIVE_CONNECTION(state, payload),
        setShowClientInfo() {},
        onMessageArrived() {},
        notifyMsgWithAgent: (message: string, { connection }: { connection: ConnectionModel }) =>
          asked.push(`${connection.id}: ${message}`),
      },
    })
    subList = new Vue({
      data: () => ({
        subRecord: sub('draft'),
        selectedTopic: null,
        multiTopics: true,
        activeConnection: state.activeConnection,
      }),
      computed: { record: () => context.record, client: list.computed.client, subsList: list.computed.subsList },
      methods: {
        ...list.methods,
        changeSubs: (payload: Subscriptions) => app.mutations.CHANGE_SUBSCRIPTIONS(state, payload),
      },
    })
    for (const vm of [context, subList]) {
      vm.$log = { info() {}, warn() {}, error() {} }
      vm.$t = vm.$tc = (key: string) => key
      vm.$notify = () => {}
    }
    // The connections page loads the shown connection again
    context.$on('reload', () => (context.record = load(context.curConnectionId)))
  })

  afterEach(() => {
    for (const client of Object.values(clients)) {
      tearDownMessagePipeline(client)
      client.removeAllListeners()
    }
    context.$destroy()
    subList.$destroy()
    mqtt.connect = originalConnect
    Container.get = originalGet
  })

  it('are subscribed one after the other when it connects, without the disabled ones', async () => {
    const a = await start('a')
    accept(a)
    await wait()
    expect(a.requests).to.deep.equal(['subscribe a/1'])
    await answerAll(a)
    expect(a.requests).to.deep.equal(['subscribe a/1', 'subscribe a/2'])
    expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off', 'a/2'])
  })

  it('are not subscribed when the setting is off', async () => {
    const a = await start('a', false)
    accept(a)
    await wait()
    expect(a.requests).to.deep.equal([])
  })

  for (const [moment, open] of [
    ['before it is connected', (a: any) => (show('b'), accept(a))],
    ['right after it connected', (a: any) => (accept(a), show('b'))],
    ['before the first answer of the broker', async (a: any) => (accept(a), await wait(), show('b'))],
  ] as [string, (a: any) => unknown][]) {
    it(`are subscribed on its own client when another connection is opened ${moment}`, async () => {
      const b = await establish('b')
      const a = await start('a')
      await open(a)
      await answerAll(a)
      await answerAll(b)
      expect(a.requests).to.deep.equal(['subscribe a/1', 'subscribe a/2'])
      expect(b.requests).to.deep.equal([])
      expect(savedTopics('b')).to.deep.equal(['b/1', 'a/1'])
    })
  }

  it('are subscribed when the page is closed before it is connected', async () => {
    const a = await start('a')
    context.$destroy()
    accept(a)
    await answerAll(a)
    expect(a.requests).to.deep.equal(['subscribe a/1', 'subscribe a/2'])
  })

  it('name their own connection when the broker rejects one', async () => {
    const a = await start('a')
    show('b')
    accept(a)
    await wait()
    a.answers.shift()(135)
    await answerAll(a)
    expect(asked).to.deep.equal(['a: connections.subFailed. connections.aclSubFailed'])
    expect(a.requests).to.deep.equal(['subscribe a/1', 'subscribe a/2'])
  })

  describe('when another connection is opened before the broker answers', () => {
    const changeAndOpenB = async (change: () => unknown) => {
      await establish('b')
      const a = await establish('a')
      change()
      show('b')
      await answerAll(a)
      expect(savedTopics('b')).to.deep.equal(['b/1', 'a/1'])
      expect(clients.b.requests).to.deep.equal([])
      return a
    }

    it('keep a new topic', async () => {
      await changeAndOpenB(() => context.createConnectionView().subscribe({ topic: 'a/new', qos: 0 }))
      expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off', 'a/2', 'a/new'])
    })

    it('lose a removed topic', async () => {
      await changeAndOpenB(() => context.createConnectionView().unsubscribe('a/1'))
      expect(savedTopics('a')).to.deep.equal(['a/off', 'a/2'])
    })

    it('keep a changed topic', async () => {
      const a = await changeAndOpenB(() => {
        subList.selectedTopic = context.record.subscriptions[2]
        subList.subRecord = sub('a/changed')
        subList.updateSub()
      })
      expect(a.requests).to.deep.equal(['unsubscribe a/2', 'subscribe a/changed'])
      expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off', 'a/changed'])
    })
  })

  it('show a new topic when the same connection is loaded again before the broker answers', async () => {
    const a = await establish('a')
    context.createConnectionView().subscribe({ topic: 'a/new', qos: 0 })
    show('a')
    await answerAll(a)
    expect(subList.subsList.map(({ topic }: SubscriptionModel) => topic)).to.include('a/new')
    expect(savedTopics('a')).to.include('a/new')
  })

  it('keep a topic that is added while the connection is loaded again', async () => {
    const a = await establish('a')
    const loadedBefore = load('a')
    whileSaving = () => (context.record = loadedBefore)
    context.createConnectionView().subscribe({ topic: 'a/new', qos: 0 })
    await answerAll(a)
    whileSaving = () => {}
    context.createConnectionView().subscribe({ topic: 'a/next', qos: 0 })
    await answerAll(a)
    expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off', 'a/2', 'a/new', 'a/next'])
  })
})
