import '../mocks/browserStorage'
import { PassThrough } from 'stream'
import { MqttClient } from 'mqtt'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import { expect } from 'chai'
import { shallowMount, Wrapper } from '@vue/test-utils'
import { globalEventBus } from '@/utils/globalEventBus'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import TopicTree from '@/views/viewer/TopicTree.vue'
import TrafficMonitor from '@/views/viewer/TrafficMonitor.vue'
import { Container } from 'typedi'
import MessageService from '@/database/services/MessageService'
import TopicNodeService from '@/database/services/TopicNodeService'

const { saveMessage, onMessageArrived } = (ConnectionsDetail as any).options.methods
const connection = { id: 'conn', host: 'broker', name: 'broker' } as ConnectionModel
const log = { info: () => {}, debug: () => {}, error: () => {} }

describe('Viewer message storage', () => {
  const originalGet = Container.get
  let inserted: MessageModel[]
  let savedNodes: TopicTreeNode[]

  beforeEach(() => {
    inserted = []
    savedNodes = []
    const messageService = {
      pushMsgsToConnection: async (messages: MessageModel[]) => inserted.push(...messages),
      getMessagesByTopicPattern: async () => [],
    }
    const topicNodeService = {
      getTree: async () => [],
      saveTopicNodes: async (nodes: TopicTreeNode[]) => savedNodes.push(...nodes),
    }
    ;(Container as any).get = (service: unknown) => {
      if (service === MessageService) return messageService
      return service === TopicNodeService ? topicNodeService : undefined
    }
  })

  afterEach(() => {
    Container.get = originalGet
  })

  const open = async (page: any, activeConnection = {}): Promise<Wrapper<any>> => {
    const wrapper = shallowMount(page, {
      mocks: { $t: (key: string) => key, $tc: (key: string) => key, $log: log },
      computed: { theme: () => 'light', activeConnection: () => activeConnection },
      stubs: {
        'el-tooltip': true,
        TrafficStatistics: { render: (h: any) => h('div'), methods: { updateChart: () => {} } },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    return wrapper
  }

  const receive = async (id: string, topic: string, payload: string) => {
    const packet = { cmd: 'publish', topic, payload: Buffer.from(payload), qos: 1, retain: false }
    globalEventBus.emit('packetReceive', packet, connection)
    const message = { id, topic, payload, qos: 1, retain: false, out: false, createAt: '2026-01-01 00:00:00:000' }
    await saveMessage.call({ $log: log }, 'conn', [message])
  }

  it('links the topics tree to the row saved by the connection', async () => {
    const wrapper = await open(TopicTree)
    try {
      await receive('row-1', 'lab/temperature', '21')
      await receive('row-2', 'lab/temperature', '22')
      expect(inserted.map(({ id }) => id)).to.deep.equal(['row-1', 'row-2'])
      expect(savedNodes.filter((node) => node.message).map((node) => node.message!.id)).to.deep.equal([
        'row-1',
        'row-2',
      ])
      expect(wrapper.vm.data[0].messageCount).to.equal(2)
    } finally {
      wrapper.destroy()
    }
    await receive('row-3', 'lab/temperature', '23')
    expect(savedNodes.some((node) => node.message?.id === 'row-3')).to.equal(false)
  })

  it('links the last buffered message when leaving before the next batch', async () => {
    const client = new MqttClient(() => new PassThrough(), { manualConnect: true })
    const wrapper = await open(TopicTree, { conn: { client } })
    const packet = {
      cmd: 'publish',
      topic: 'lab/temperature',
      payload: Buffer.from('22'),
      qos: 1,
      retain: false,
      dup: false,
    } as const
    const page = {
      $log: log,
      processReceivedMessage: () => ({ id: 'last', topic: packet.topic, payload: '22', qos: 1, out: false }),
      printMessageLog: () => {},
      renderMessage: () => {},
      saveMessage,
    }
    const listeners = globalEventBus.listenerCount('messagesSaved')
    try {
      onMessageArrived.call(page, client, 'conn')
      globalEventBus.emit('packetReceive', packet, connection)
      client.emit('message', packet.topic, packet.payload, packet)
      expect(inserted).to.be.empty
      wrapper.destroy()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(inserted.map(({ id }) => id)).to.deep.equal(['last'])
      expect(savedNodes.find((node) => node.message)?.message?.id).to.equal('last')
      expect(globalEventBus.listenerCount('messagesSaved')).to.equal(listeners - 1)
    } finally {
      tearDownMessagePipeline(client)
    }
  })

  it('shows traffic without saving the messages again', async function () {
    this.timeout(4000)
    const wrapper = await open(TrafficMonitor)
    try {
      wrapper.vm.selectedConnectionId = 'conn'
      await receive('received', '$SYS/brokers/local/metrics/bytes/received', '1024')
      await receive('sent', '$SYS/brokers/local/metrics/bytes/sent', '2048')
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect(inserted.map(({ id }) => id)).to.deep.equal(['received', 'sent'])
      expect(wrapper.vm.receivedBytes).to.equal(1024)
      expect(wrapper.vm.sentBytes).to.equal(2048)
    } finally {
      wrapper.destroy()
    }
  })
})
