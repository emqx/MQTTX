import 'reflect-metadata'
import { expect } from 'chai'
import { Connection, createConnection, Repository, TreeRepository } from 'typeorm'
import TopicNodeService from '@/database/services/TopicNodeService'
import MessageService from '@/database/services/MessageService'
import { getSavedTopicNodes, updateTopicTreeNode } from '@/utils/topicTree'
import TopicNodeEntity from '@/database/models/TopicNodeEntity'
import MessageEntity from '@/database/models/MessageEntity'
import ConnectionEntity from '@/database/models/ConnectionEntity'
import CollectionEntity from '@/database/models/CollectionEntity'
import WillEntity from '@/database/models/WillEntity'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'

const entities = [ConnectionEntity, CollectionEntity, WillEntity, MessageEntity, SubscriptionEntity, TopicNodeEntity]

const CONNECTION_ID = 'conn1'

let messageCount = 0
const received = (topic: string, payload: string): MessageModel => ({
  id: `message-${messageCount++}`,
  createAt: '2026-01-01 00:00:00:000',
  out: false,
  payload,
  qos: 1,
  retain: false,
  topic,
})

describe('TopicNodeService batch save (SQLite)', () => {
  let database: Connection
  let messageService: MessageService
  let service: TopicNodeService
  let topicNodeRepository: TreeRepository<TopicNodeEntity>
  let messageRepository: Repository<MessageEntity>

  beforeEach(async () => {
    database = await createConnection({
      name: 'topic-node-save',
      type: 'sqlite',
      database: ':memory:',
      entities,
      synchronize: true,
    })
    topicNodeRepository = database.getTreeRepository(TopicNodeEntity)
    messageRepository = database.getRepository(MessageEntity)
    const connectionRepository = database.getRepository(ConnectionEntity)
    messageService = new MessageService(messageRepository, connectionRepository)
    service = new TopicNodeService(topicNodeRepository, connectionRepository)

    await connectionRepository.save({
      id: CONNECTION_ID,
      clientId: 'client',
      name: 'test',
      clean: true,
      protocol: 'mqtt',
      host: 'localhost',
      port: 1883,
      keepalive: 60,
      connectTimeout: 10,
      reconnect: false,
      reconnectPeriod: 4000,
      username: '',
      password: '',
      path: '',
      certType: '',
      ssl: false,
      mqttVersion: '5.0',
      unreadMessageCount: 0,
      ca: '',
      cert: '',
      key: '',
      isCollection: false,
    } as ConnectionEntity)
  })

  afterEach(async () => {
    if (database?.isConnected) await database.close()
  })

  /** Mirrors the page: the packet updates the tree, then the connection saves the message. */
  const receive = async (tree: TopicTreeNode[], ...messages: MessageModel[]) => {
    for (const { topic, payload, qos, retain } of messages) {
      const packet: any = { cmd: 'publish', topic, payload: Buffer.from(payload), qos, retain, dup: false }
      updateTopicTreeNode(tree, { packet, connectionInfo: { id: CONNECTION_ID, host: 'broker' } as ConnectionModel })
    }
    await messageService.pushMsgsToConnection(messages, CONNECTION_ID)
    return getSavedTopicNodes(tree, CONNECTION_ID, messages)
  }

  const findNode = (topic: string) => {
    const label = topic.split('/').pop()
    return topicNodeRepository.findOneOrFail({ where: { label }, relations: ['message', 'parent'] })
  }

  it('links each node to the saved message without storing another copy', async () => {
    const tree: TopicTreeNode[] = []
    const topic = 'uns/site1/line1'
    const nodes = [
      ...(await receive(tree, received(topic, 'first'), received(topic, 'second'))),
      ...(await receive(tree, received(topic, 'third'))),
    ]

    expect(await service.saveTopicNodes(nodes)).to.equal(4)
    expect(await topicNodeRepository.count()).to.equal(4)
    expect((await messageRepository.find()).map((message) => message.payload).sort()).to.deep.equal([
      'first',
      'second',
      'third',
    ])

    expect((await findNode('uns')).messageCount).to.equal(3)
    const leaf = await findNode(topic)
    expect(leaf).to.include({ messageCount: 3, subTopicCount: 0 })
    expect(leaf.message!.payload).to.equal('third')
    expect(leaf.parent!.id).to.equal(`${CONNECTION_ID}_0_0`)
  })

  it('keeps the message of a parent topic when only its subtopic receives messages', async () => {
    const tree: TopicTreeNode[] = []
    const nodes = [
      ...(await receive(tree, received('plant', 'parent'))),
      ...(await receive(tree, received('plant/line', 'child 1'))),
    ]
    await service.saveTopicNodes(nodes)
    await service.saveTopicNodes(await receive(tree, received('plant/line', 'child 2')))

    expect(await messageRepository.count()).to.equal(3)
    expect((await findNode('plant')).message!.payload).to.equal('parent')
    expect((await findNode('plant')).messageCount).to.equal(3)
    expect((await findNode('plant/line')).message!.payload).to.equal('child 2')
  })

  it('keeps updating nodes after the tree is loaded again', async () => {
    const tree: TopicTreeNode[] = []
    await service.saveTopicNodes(await receive(tree, received('plant/line', 'before')))

    const reloaded = await service.getTree()
    await service.saveTopicNodes(await receive(reloaded, received('plant/line', 'after'), received('plant/new', 'new')))

    const [host] = await service.getTree()
    expect(host.children!.map((node) => node.label)).to.deep.equal(['plant'])
    expect(
      host.children![0].children!.map((node) => [node.label, node.messageCount, node.message!.payload]),
    ).to.deep.equal([
      ['line', 2, 'after'],
      ['new', 1, 'new'],
    ])
    expect(await messageRepository.count()).to.equal(3)
  })

  it('skips sent messages and topics missing from the tree', async () => {
    const tree: TopicTreeNode[] = []
    await receive(tree, received('plant', 'known'))
    expect(getSavedTopicNodes(tree, CONNECTION_ID, [{ ...received('plant', 'sent'), out: true }])).to.deep.equal([])
    expect(getSavedTopicNodes(tree, CONNECTION_ID, [received('plant/unknown', 'x')])).to.deep.equal([])
    expect(getSavedTopicNodes(tree, 'other', [received('plant', 'x')])).to.deep.equal([])
  })

  describe('MessageService inserts', () => {
    const message = (id?: string): MessageModel => ({
      id,
      createAt: '2026-01-01 00:00:00',
      out: false,
      payload: 'reading',
      qos: 1,
      retain: false,
      topic: 'sensor/readings',
      meta: JSON.stringify({ batch: { carrier: 'property', logicalTopic: 'sensor/readings', count: 1 } }),
      properties: {
        payloadFormatIndicator: false,
        messageExpiryInterval: 10,
        topicAlias: 1,
        responseTopic: 'reply',
        correlationData: 'correlation',
        userProperties: { key: ['one', 'two'] },
        subscriptionIdentifier: 1,
        contentType: 'text/plain',
      },
    })

    it('returns an entity array with a generated id for a new message', async () => {
      const result = (await messageService.pushMsgsToConnection(message(), CONNECTION_ID)) as MessageEntity[]
      expect(result).to.have.length(1)
      expect(result[0].id).to.be.a('string').and.not.equal('')
      expect(await messageRepository.findOne(result[0].id)).to.include({
        payload: 'reading',
        connectionId: CONNECTION_ID,
      })
    })

    it('preserves MQTT properties and batch metadata', async () => {
      const input = message('properties')
      const result = (await messageService.pushMsgsToConnection(input, CONNECTION_ID)) as MessageEntity[]
      const stored = await messageRepository.findOneOrFail('properties')
      expect(stored).to.include({
        meta: input.meta,
        correlationData: 'correlation',
        userProperties: '{"key":["one","two"]}',
        contentType: 'text/plain',
      })
      expect(result[0]).to.include({ meta: stored.meta, userProperties: stored.userProperties })
    })

    it("inserts messages in order within SQLite's parameter limit", async () => {
      const messages = Array.from({ length: 130 }, (_, index) => message(`chunk-${index}`))
      const runner = database.createQueryRunner()
      const query = runner.query
      let maxParameters = 0
      let inserts = 0
      runner.query = function (sql: string, parameters?: any[]) {
        maxParameters = Math.max(maxParameters, parameters?.length || 0)
        if (sql.startsWith('INSERT')) inserts++
        return query.call(this, sql, parameters)
      }
      try {
        const result = (await messageService.pushMsgsToConnection(messages, CONNECTION_ID)) as MessageEntity[]
        expect(result.map(({ id }) => id)).to.deep.equal(messages.map(({ id }) => id))
        expect(
          (await database.query('SELECT id FROM MessageEntity ORDER BY rowid')).map((row: MessageEntity) => row.id),
        ).to.deep.equal(messages.map(({ id }) => id))
        expect(maxParameters).to.be.at.most(999)
        expect(inserts).to.be.lessThan(messages.length)
      } finally {
        runner.query = query
      }
    })

    it('runs only INSERTs for a batch push and never SELECTs', async () => {
      const messages = Array.from({ length: 130 }, (_, index) => message(`insert-${index}`))
      const runner = database.createQueryRunner()
      const query = runner.query
      const statements: string[] = []
      runner.query = function (sql: string, parameters?: any[]) {
        statements.push(sql.trim().split(/\s+/)[0].toUpperCase())
        return query.call(this, sql, parameters)
      }
      try {
        await messageService.pushMsgsToConnection(messages, CONNECTION_ID)
        expect(statements.filter((keyword) => keyword === 'INSERT').length).to.be.greaterThan(0)
        expect(statements.filter((keyword) => keyword === 'SELECT')).to.deep.equal([])
      } finally {
        runner.query = query
      }
    })

    it('resolves a concurrent batch and single-message push and stores every row', async () => {
      const messages = Array.from({ length: 130 }, (_, index) => message(`concurrent-${index}`))
      const [batch, single] = await Promise.all([
        messageService.pushMsgsToConnection(messages, CONNECTION_ID),
        messageService.pushMsgsToConnection(message('concurrent-single'), CONNECTION_ID),
      ])
      expect(batch).to.have.length(messages.length)
      expect(single).to.have.length(1)
      expect(await messageRepository.count()).to.equal(131)
    })

    it('rolls back earlier chunks when a later insert fails', async () => {
      const messages = Array.from({ length: 130 }, (_, index) => message(`rollback-${index}`))
      messages[129].payload = undefined as any
      let failed = false
      try {
        await messageService.pushMsgsToConnection(messages, CONNECTION_ID)
      } catch {
        failed = true
      }
      expect(failed).to.equal(true)
      expect(await messageRepository.count()).to.equal(0)
    })

    it('joins the caller transaction without starting another SQLite transaction', async () => {
      await database.transaction(async (manager) => {
        const service = new MessageService(
          manager.getRepository(MessageEntity),
          manager.getRepository(ConnectionEntity),
        )
        await service.pushMsgsToConnection(message('outer-transaction'), CONNECTION_ID)
      })
      expect(await messageRepository.count()).to.equal(1)
    })

    it('keeps import upserts for existing message ids', async () => {
      await messageService.pushMsgsToConnection(message('imported'), CONNECTION_ID)
      await messageService.importMsgsToConnection({ ...message('imported'), payload: 'updated' }, CONNECTION_ID)
      expect(await messageRepository.count()).to.equal(1)
      expect((await messageRepository.findOneOrFail('imported')).payload).to.equal('updated')
    })
  })
})
