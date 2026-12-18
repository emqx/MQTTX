import 'reflect-metadata'
import { expect } from 'chai'
import { Connection, createConnection, MigrationInterface, Repository } from 'typeorm'
import MessageService from '@/database/services/MessageService'
import MessageEntity from '@/database/models/MessageEntity'
import ConnectionEntity from '@/database/models/ConnectionEntity'
import CollectionEntity from '@/database/models/CollectionEntity'
import WillEntity from '@/database/models/WillEntity'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'
import TopicNodeEntity from '@/database/models/TopicNodeEntity'
import { messageIndexes1796515200000 } from '@/database/migration/1796515200000-messageIndexes'

const entities = [ConnectionEntity, CollectionEntity, WillEntity, MessageEntity, SubscriptionEntity, TopicNodeEntity]
const indexNames = ['IDX_MessageEntity_connection_createAt', 'IDX_MessageEntity_connection_topic']

describe('Message indexes (SQLite)', () => {
  let database: Connection
  let service: MessageService
  let repository: Repository<MessageEntity>
  const statements: Array<{ sql: string; parameters?: any[] }> = []

  beforeEach(async () => {
    const context = require.context('@/database/migration', false, /\.ts$/)
    const migrations = context
      .keys()
      .flatMap((key) => Object.values(context(key)) as Array<new () => MigrationInterface>)
    database = await createConnection({
      name: 'message-indexes',
      type: 'sqlite',
      database: ':memory:',
      entities,
      migrations,
      logger: {
        logQuery: (sql, parameters) => {
          statements.push({ sql, parameters })
        },
        logQueryError: () => {},
        logQuerySlow: () => {},
        logSchemaBuild: () => {},
        logMigration: () => {},
        log: () => {},
      },
    })
    await database.runMigrations()
    repository = database.getRepository(MessageEntity)
    service = new MessageService(repository, database.getRepository(ConnectionEntity))
    await database.query(`INSERT INTO WillEntity (id) VALUES ('will')`)
    await database.query(`INSERT INTO ConnectionEntity (id, client_id, name, host, port, connectTimeout, reconnect,
      ssl, mqttVersion, unreadMessageCount, ca, cert, key, willId)
      VALUES ('conn', 'client', 'broker', 'localhost', 1883, 10, 0, 0, '5.0', 0, '', '', '', 'will')`)
    await service.pushMsgsToConnection(
      Array.from({ length: 12 }, (_, i) => ({
        id: `m${i}`,
        createAt: `2026-01-01 00:00:0${Math.floor(i / 2)}`,
        out: i % 4 === 0,
        payload: `payload-${i}`,
        qos: 0,
        retain: false,
        topic: ['a', 'b', 'c'][i % 3],
      })),
      'conn',
    )
    statements.length = 0
  })

  afterEach(async () => {
    if (database?.isConnected) await database.close()
  })

  it('keeps history and export readable when the old SQLite driver lost overlapping IDs', async () => {
    await database.query("UPDATE MessageEntity SET subscriptionIdentifier = '[object Object]' WHERE id = 'm3'")
    const { list } = await service.get('conn')
    const exported: MessageModel[] = []
    for await (const batch of service.streamMessagesForExport('conn', 5)) exported.push(...batch)
    for (const messages of [list, exported]) {
      expect(messages).to.have.length(12)
      const legacy = messages.find((message) => message.id === 'm3')
      expect(legacy?.payload).to.equal('payload-3')
      expect(legacy?.properties?.subscriptionIdentifier).to.equal(undefined)
    }
  })

  it('round-trips single and overlapping subscription identifiers in message history', async () => {
    for (const subscriptionIdentifier of [7, [7, 42]]) {
      await service.pushMsgsToConnection(
        {
          id: 'overlap-' + subscriptionIdentifier,
          createAt: '2026-01-02 00:00:00',
          out: false,
          payload: 'hello',
          qos: 1,
          retain: false,
          topic: 'a/b',
          properties: { subscriptionIdentifier },
        },
        'conn',
      )
      const saved = await repository.findOneOrFail('overlap-' + subscriptionIdentifier)
      expect(MessageService.entityToModel(saved).properties?.subscriptionIdentifier).to.deep.equal(
        subscriptionIdentifier,
      )
    }
  })

  it('migrates both indexes with matching metadata, and reverts idempotently', async () => {
    const indexes = await database.query(`PRAGMA index_list('MessageEntity')`)
    expect(indexes.map((index: any) => index.name)).to.include.members(indexNames)
    for (const index of database.getMetadata(MessageEntity).indices) {
      const columns = await database.query(`PRAGMA index_info('${index.name}')`)
      expect(columns.map((column: any) => column.name)).to.deep.equal(
        index.columns.map((column) => column.databaseName),
      )
    }
    const migration = new messageIndexes1796515200000()
    await migration.up(database.createQueryRunner())
    await migration.down(database.createQueryRunner())
    await migration.down(database.createQueryRunner())
    expect(
      (await database.query(`PRAGMA index_list('MessageEntity')`)).map((index: any) => index.name),
    ).not.to.include.members(indexNames)
  })

  it('upgrades an existing database without changing messages and runs the index migration only once', async () => {
    // Roll back through the index migration even when later migrations have been added.
    const migrations = await database.query('SELECT name FROM migrations ORDER BY id DESC')
    for (const { name } of migrations) {
      await database.undoLastMigration()
      if (name === 'messageIndexes1796515200000') break
    }
    const before = await repository.find({ order: { id: 'ASC' } })
    expect(before).to.have.length(12)
    expect(
      (await database.query(`PRAGMA index_list('MessageEntity')`)).map((index: any) => index.name),
    ).not.to.include.members(indexNames)

    const applied = await database.runMigrations()
    expect(applied[0].name).to.equal('messageIndexes1796515200000')
    expect(await repository.find({ order: { id: 'ASC' } })).to.deep.equal(before)
    expect(
      (await database.query(`PRAGMA index_list('MessageEntity')`)).map((index: any) => index.name),
    ).to.include.members(indexNames)

    statements.length = 0
    expect(await database.runMigrations()).to.deep.equal([])
    expect(statements.filter(({ sql }) => /CREATE INDEX|DROP INDEX/.test(sql))).to.deep.equal([])
    expect(await repository.find({ order: { id: 'ASC' } })).to.deep.equal(before)
  })

  it('uses the indexes for the actual service SQL', async () => {
    await service.get('conn')
    await service.loadMore('conn', '2026-01-01 00:00:05')
    await service.getMessagesByTopicPattern('conn', 'a', { startTime: '2026-01-01', endTime: '2026-01-02' })
    await service.getAllTopicsFromConnection('conn')
    await service.getMessageTopicNodeStats('conn')
    const queries = statements.filter(({ sql }) => sql.startsWith('SELECT') && sql.includes('"MessageEntity"'))
    expect(queries).to.have.length(7)
    for (const { sql, parameters } of queries) {
      const plan = await database.query(`EXPLAIN QUERY PLAN ${sql}`, parameters)
      expect(plan.map((row: any) => row.detail).join(' ')).to.match(/IDX_MessageEntity_connection_(createAt|topic)/)
    }
    for (const { sql, parameters } of queries.slice(0, 2)) {
      const plan = await database.query(`EXPLAIN QUERY PLAN ${sql}`, parameters)
      expect(plan.map((row: any) => row.detail).join(' ')).to.include(indexNames[0])
    }
  })

  it('preserves the previous topic stats values and order, including ties', async () => {
    const result = (await service.getMessageTopicNodeStats('conn'))!
    const stats = await repository
      .createQueryBuilder('msg')
      .select(['msg.topic as msgTopic', 'COUNT(msg.id) as msgCount', 'MAX(msg.createAt) as lastTime'])
      .where('msg.connectionId = :connectionId', { connectionId: 'conn' })
      .andWhere('msg.out = :out', { out: false })
      .groupBy('msg.topic')
      .orderBy('lastTime', 'DESC')
      .getRawMany()
    const received = (
      await repository
        .createQueryBuilder('msg')
        .where('msg.connectionId = :connectionId', { connectionId: 'conn' })
        .andWhere('msg.out = :out', { out: false })
        .getMany()
    ).map(MessageService.entityToModel)
    const expected = stats.map((stat) => ({
      ...stat,
      latestMessage: received.find((msg) => msg.topic === stat.msgTopic && msg.createAt === stat.lastTime),
    }))
    expect(result.topicStats).to.deep.equal(expected)
  })
})
