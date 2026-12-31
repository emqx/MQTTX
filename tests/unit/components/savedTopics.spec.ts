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
import SubscriptionService from '@/database/services/SubscriptionService'
import { createMessagingTools } from '@/utils/ai/agent/tools/messaging'

const page = (ConnectionsDetail as any).options
const list = (SubscriptionsList as any).options
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

describe('Saved topics of a connection', () => {
  const originalGet = Container.get
  const originalConnect = mqtt.connect
  /** The rows of the database: a row that is saved with the ID of another one takes its place */
  let rows: (SubscriptionModel & { connectionId: string })[]
  let clients: Record<string, any>
  let context: any
  let subList: any
  let asked: string[]
  let whileSaving: () => void

  const sub = (topic: string, options: Partial<SubscriptionModel> = {}) =>
    ({ id: topic, topic, qos: 0, disabled: false, color: '#34c388', createAt: '2026', ...options } as SubscriptionModel)
  const saved = (id: string) => rows.filter(({ connectionId }) => connectionId === id).map((row) => ({ ...row }))
  const load = (id: string) => ({
    ...getDefaultRecord(),
    id,
    name: id,
    host: 'unreachable.invalid',
    mqttVersion: '5.0',
    subscriptions: saved(id),
  })
  const savedTopics = (id: string) => saved(id).map(({ topic }) => topic)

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
    rows = [
      ...[sub('a/1'), sub('a/off', { disabled: true }), sub('a/2')].map((item) => ({ ...item, connectionId: 'a' })),
      ...[sub('b/1', { qos: 2, alias: 'B' }), sub('a/1', { id: 'b/2' })].map((item) => ({
        ...item,
        connectionId: 'b',
      })),
    ]
    clients = {}
    asked = []
    whileSaving = () => {}
    const state = Vue.observable({ ...app.state, activeConnection: {}, showClientInfo: {} } as App)
    const services: Record<string, unknown> = {
      ConnectionService: { get: async (id: string) => load(id) },
      SubscriptionService: new SubscriptionService({
        find: async ({ connectionId }: { connectionId: string }) => saved(connectionId),
        delete: async (ids: string[]) => {
          rows = rows.filter(({ id }) => !ids.includes(id!))
        },
        save: async (entities: typeof rows) => {
          whileSaving()
          rows = [...rows.filter(({ id }) => !entities.some((entity) => entity.id === id)), ...entities]
        },
      } as any),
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

  it('are subscribed at once when it connects, without the disabled ones', async () => {
    const a = await start('a')
    accept(a)
    await wait()
    expect(a.requests).to.deep.equal(['subscribe a/1', 'subscribe a/2'])
    await answerAll(a)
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

  describe('while the Agent waits for the broker', () => {
    const subscribe = (topic: string) => {
      const view = context.createConnectionView()
      const tools = createMessagingTools({ bridge: { open: async () => view } } as any)
      return (tools.subscribe.execute as any)({ connectionId: 'a', topic, qos: 0 }).then(
        () => 'subscribed',
        (error: Error) => error.message,
      )
    }

    it('are not mixed with the topic that is edited on another connection', async () => {
      await establish('b')
      const a = await establish('a')
      const before = saved('b')
      const result = subscribe('a/new')
      await wait()
      show('b')
      subList.selectedTopic = context.record.subscriptions[0]
      subList.handleTopicEdit()
      await answerAll(a)
      expect(saved('b')).to.deep.equal(before)
      const added = saved('a').find(({ topic }) => topic === 'a/new')!
      expect([added.qos, added.alias]).to.deep.equal([0, null])
      expect(subList.subRecord.topic).to.equal('b/1')
      expect(subList.showDialog).to.equal(true)
      expect(await result).to.equal('subscribed')
    })

    it('leave the topic that is typed in the dialog of the same connection alone', async () => {
      const a = await establish('a')
      subList.showDialog = true
      subList.subRecord.topic = 'typed/by/the/user'
      const result = subscribe('a/new')
      await answerAll(a)
      expect(await result).to.equal('subscribed')
      expect([subList.subRecord.topic, subList.showDialog]).to.deep.equal(['typed/by/the/user', true])
    })

    for (const [answer, code, topic, expected] of [
      ['accepts a topic that the other connection does not have', 0, 'a/new', 'subscribed'],
      ['rejects a topic that the other connection has', 135, 'b/1', 'The broker rejected the subscription to b/1'],
    ] as [string, number, string, string][]) {
      it(`report the answer when the broker ${answer}`, async () => {
        await establish('b')
        const a = await establish('a')
        const result = subscribe(topic)
        await wait()
        show('b')
        a.answers.shift()(code)
        expect(await result).to.equal(expected)
      })
    }

    it('do not bring back a topic that was removed after the connection was loaded again', async () => {
      await establish('b')
      const a = await establish('a')
      const result = subscribe('a/new')
      await wait()
      show('a')
      const removed = context.createConnectionView().unsubscribe('a/2')
      a.answers.pop()()
      expect(await removed).to.equal(true)
      expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off'])
      show('b')
      await answerAll(a)
      expect(savedTopics('a')).to.deep.equal(['a/1', 'a/off', 'a/new'])
      expect(savedTopics('b')).to.deep.equal(['b/1', 'a/1'])
      expect(await result).to.equal('subscribed')
    })
  })

  for (const change of ['disabled', 'removed']) {
    it(`stay unsubscribed when one is ${change} while the topics are subscribed again`, async () => {
      const a = await start('a')
      accept(a)
      await wait()
      const row = { ...context.record.subscriptions[2], disabled: change === 'disabled' }
      const done = subList.removeSubscription(row, change === 'disabled')
      // The broker answers this one first, or in the order of the requests
      a.answers.pop()()
      expect(await done).to.equal(true)
      await answerAll(a)
      expect(a.requests.filter((request: string) => request.endsWith('a/2')).pop()).to.equal('unsubscribe a/2')
      expect(saved('a').some(({ topic, disabled }) => topic === 'a/2' && !disabled)).to.equal(false)
    })
  }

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
