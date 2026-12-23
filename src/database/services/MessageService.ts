import { Service } from 'typedi'
import { InjectRepository } from 'typeorm-typedi-extensions'
import MessageEntity from '../models/MessageEntity'
import { EntityManager, In, Repository } from 'typeorm'
import { v4 as uuidv4 } from 'uuid'
import ConnectionEntity from '../models/ConnectionEntity'
import ConnectionService from './ConnectionService'

// Keep each query within SQLite's 999 bind-parameter limit.
const SQLITE_MAX_PARAMETERS = 999

@Service()
export default class MessageService {
  constructor(
    // @ts-ignore - InjectRepository decorator typing from typeorm-typedi-extensions
    @InjectRepository(MessageEntity)
    private messageRepository: Repository<MessageEntity>,
    // @ts-ignore - InjectRepository decorator typing from typeorm-typedi-extensions
    @InjectRepository(ConnectionEntity)
    private connectionRepository: Repository<ConnectionEntity>,
  ) {}

  public static modelToEntity(model: MessageModel, connectionId: string | undefined): MessageEntity {
    const { properties, ...rest } = model
    return {
      ...rest,
      connectionId,
      payloadFormatIndicator: properties?.payloadFormatIndicator,
      messageExpiryInterval: properties?.messageExpiryInterval,
      topicAlias: properties?.topicAlias,
      responseTopic: properties?.responseTopic,
      correlationData: properties?.correlationData,
      subscriptionIdentifier: properties?.subscriptionIdentifier,
      contentType: properties?.contentType,
      userProperties: JSON.stringify(properties?.userProperties),
    } as MessageEntity
  }

  public static entityToModel(entity: MessageEntity): MessageModel {
    const {
      payloadFormatIndicator,
      messageExpiryInterval,
      topicAlias,
      responseTopic,
      correlationData,
      userProperties,
      subscriptionIdentifier,
      contentType,
      ...rest
    } = entity

    return {
      ...rest,
      properties: {
        payloadFormatIndicator,
        messageExpiryInterval,
        topicAlias,
        responseTopic,
        correlationData,
        subscriptionIdentifier,
        contentType,
        userProperties: userProperties ? JSON.parse(userProperties) : undefined,
      },
    } as MessageModel
  }

  public handleTopicQuery(query: $TSFixed, topic?: string) {
    // An empty UI filter means all history, including system topics.
    if (!topic) return query
    if (topic.startsWith('$share/')) topic = topic.split('/').slice(2).join('/')

    const levels = topic.split('/')
    if (levels[0] === '+' || levels[0] === '#') {
      query.andWhere("substr(msg.topic, 1, 1) != '$'")
    }

    if (!levels.includes('+')) {
      if (topic === '#') return query
      if (levels[levels.length - 1] === '#') {
        const baseTopic = topic.slice(0, -2)
        query.andWhere('(msg.topic = :baseTopic OR instr(msg.topic, :topicPrefix) = 1)', {
          baseTopic,
          topicPrefix: baseTopic + '/',
        })
      } else {
        query.andWhere('msg.topic = :topic', { topic })
      }
      return query
    }

    // Reject unrelated literal prefixes before walking individual levels.
    const prefix = levels.slice(0, levels.indexOf('+')).join('/')
    if (prefix) {
      query.andWhere('instr(msg.topic, :topicPrefix) = 1', { topicPrefix: prefix + '/' })
    }

    // A trailing slash sentinel preserves empty levels. Each recursive step consumes
    // exactly one topic/filter level; a remaining # also accepts zero further levels.
    // Uses built-in SQLite functions, without a driver-specific regexp extension.
    query.andWhere(
      `EXISTS (
        WITH RECURSIVE topic_levels(topic_rest, filter_rest) AS (
          SELECT msg.topic || '/', :topic || '/'
          UNION ALL
          SELECT substr(topic_rest, instr(topic_rest, '/') + 1),
                 substr(filter_rest, instr(filter_rest, '/') + 1)
          FROM topic_levels
          WHERE topic_rest != '' AND filter_rest != '' AND filter_rest != '#/'
            AND (substr(filter_rest, 1, instr(filter_rest, '/') - 1) = '+'
              OR substr(filter_rest, 1, instr(filter_rest, '/') - 1)
                = substr(topic_rest, 1, instr(topic_rest, '/') - 1))
        )
        SELECT 1 FROM topic_levels
        WHERE filter_rest = '#/' OR (filter_rest = '' AND topic_rest = '')
      )`,
      { topic },
    )
    return query
  }

  public async get(
    connectionId: string,
    options: {
      page?: number
      limit?: number
      msgType?: MessageType
      topic?: string
      preserveOrder?: boolean
      searchParams?: { topic?: string; payload?: string }
    } = {},
  ): Promise<MessagePaginationModel> {
    const defaultOpts = { page: 1, limit: 20, msgType: 'all' }
    const { page, limit, msgType, preserveOrder } = { ...defaultOpts, ...options }
    const { topic } = { ...defaultOpts, ...options }

    const counts = await this.messageRepository
      .createQueryBuilder('msg')
      .select('COUNT(*)', 'total')
      .addSelect('SUM(msg.out)', 'publishedTotal')
      .where('msg.connectionId = :connection', { connection: connectionId })
      .getRawOne()
    const total = Number(counts.total)
    // SUM returns null for an empty connection, and Number(null) is 0.
    const publishedTotal = Number(counts.publishedTotal)
    const receivedTotal = total - publishedTotal

    let query = this.messageRepository
      .createQueryBuilder('msg')
      .where('msg.connectionId = :connection', { connection: connectionId })

    msgType !== 'all' && query.andWhere('msg.out = :out', { out: msgType === 'publish' })

    query = this.handleTopicQuery(query, topic)

    if (options.searchParams) {
      const { topic, payload } = options.searchParams
      if (topic) {
        query.andWhere('msg.topic LIKE :searchTopic', { searchTopic: `%${topic}%` })
      }
      if (payload) {
        query.andWhere('msg.payload LIKE :payload', { payload: `%${payload}%` })
      }
    }

    const res = await query
      .orderBy('msg.createAt', 'DESC')
      .addOrderBy('msg.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getMany()

    const list = preserveOrder
      ? res.map((m) => MessageService.entityToModel(m))
      : res.reverse().map((m) => MessageService.entityToModel(m))

    return {
      list,
      total,
      publishedTotal,
      receivedTotal,
      limit,
      page,
    }
  }

  public async loadMore(
    connectionId: string,
    createAt: string,
    mode: 'before' | 'after' = 'before',
    options: {
      limit?: number
      msgType?: MessageType
      topic?: string
      searchParams?: { topic?: string; payload?: string }
      // Id of the boundary message: breaks ties between messages sharing the same createAt.
      cursorId?: string
    } = {},
  ) {
    const defaultOpts = { limit: 20, msgType: 'all' }
    const { limit, msgType } = { ...defaultOpts, ...options }
    const { topic } = { ...defaultOpts, ...options }

    let query = await this.messageRepository
      .createQueryBuilder('msg')
      .where('msg.connectionId = :connection', { connection: connectionId })

    msgType !== 'all' && query.andWhere('msg.out = :out', { out: msgType === 'publish' })

    query = this.handleTopicQuery(query, topic)

    if (options.searchParams) {
      const { topic, payload } = options.searchParams
      if (topic) {
        query.andWhere('msg.topic LIKE :searchTopic', { searchTopic: `%${topic}%` })
      }
      if (payload) {
        query.andWhere('msg.payload LIKE :payload', { payload: `%${payload}%` })
      }
    }

    const op = mode === 'before' ? '<' : '>'
    const dir = mode === 'before' ? 'DESC' : 'ASC'
    const { cursorId } = options
    // Row-value comparison keeps the createAt range seek of the (connection_id, createAt) index.
    const cursor = cursorId ? `(msg.createAt, msg.id) ${op} (:createAt, :cursorId)` : `msg.createAt ${op} :createAt`

    const res = await query
      .andWhere(cursor, { createAt, cursorId })
      .orderBy('msg.createAt', dir)
      .addOrderBy('msg.id', dir)
      .take(limit + 1)
      .getMany()

    const moreMsg = res.length > limit && mode
    moreMsg && res.pop()

    mode === 'before' && res.reverse()

    const list = res.map((m) => MessageService.entityToModel(m))

    return { list, moreMsg }
  }

  public async pushMsgsToConnection(
    message: MessageModel | MessageModel[],
    connectionId: string,
  ): Promise<MessageModel | MessageModel[] | undefined> {
    const messages = Array.isArray(message) ? message : [message]
    const entities = messages.map((m) => MessageService.modelToEntity(m, connectionId))
    if (!entities.length) return entities
    const { metadata, manager, target } = this.messageRepository
    // Use the portable SQLite limit, counting every column even when a value is inlined.
    const chunkSize = Math.max(1, Math.floor(999 / metadata.columns.length))
    for (const entity of entities) {
      // The insert skips the reload, so generated ids are assigned here.
      if (!entity.id) entity.id = uuidv4()
      for (const column of metadata.columns) {
        if (column.isNullable && column.getEntityValue(entity) === undefined) column.setEntityValue(entity, null)
      }
    }
    const insert = async (transactionManager: EntityManager) => {
      for (let offset = 0; offset < entities.length; offset += chunkSize) {
        await transactionManager
          .createQueryBuilder()
          .insert()
          .into(target)
          .values(entities.slice(offset, offset + chunkSize))
          .updateEntity(false)
          .execute()
      }
      return entities
    }
    // SQLite shares its query runner. Reuse an active transaction.
    const queryRunner = manager.queryRunner || manager.connection.createQueryRunner()
    if (queryRunner.isTransactionActive) return insert(queryRunner.manager)
    return manager.transaction(insert)
  }

  /**
   * Imports messages to a connection.
   * @param message - The message or array of messages to import.
   * @param connectionId - The ID of the connection.
   * @param getImportMsgsProgress - Optional callback function to track the import progress.
   * @returns A promise that resolves to the imported message(s) or undefined.
   */
  public async importMsgsToConnection(
    message: MessageModel | MessageModel[],
    connectionId: string,
    getImportMsgsProgress?: (progress: number) => void,
  ): Promise<MessageModel | MessageModel[] | undefined> {
    const BATCH_SIZE = 999 // Threshold for batch processing

    const saveMessages = async (messages: MessageModel[]) => {
      const entities = messages.map((m) => MessageService.modelToEntity(m, connectionId))
      return await this.messageRepository.save(entities)
    }

    if (!Array.isArray(message)) {
      // Single message processing
      const result = await saveMessages([message])
      if (getImportMsgsProgress) {
        getImportMsgsProgress(1)
      }
      return result
    }

    // If the number of messages is less than or equal to the batch processing threshold, process directly
    if (message.length <= BATCH_SIZE) {
      const result = await saveMessages(message)
      if (getImportMsgsProgress) {
        getImportMsgsProgress(1)
      }
      return result
    }

    // If the number of messages exceeds the batch processing threshold, perform batch processing
    const results: MessageModel[] = []
    for (let i = 0; i < message.length; i += BATCH_SIZE) {
      const batch = message.slice(i, i + BATCH_SIZE)
      const savedBatch = await saveMessages(batch)
      results.push(...savedBatch)

      // Calculate progress and call callback function
      if (getImportMsgsProgress) {
        const progress = Math.min((i + BATCH_SIZE) / message.length, 1)
        getImportMsgsProgress(progress)
      }
    }
    if (getImportMsgsProgress) {
      getImportMsgsProgress(1)
    }
    return results
  }

  public async delete(id: string): Promise<MessageModel | undefined> {
    const query = await this.messageRepository.findOne(id)
    if (!query || !query.id) {
      return
    }
    await this.messageRepository.delete(query.id)
    return query
  }

  public async cleanInConnection(connectionId: string) {
    await this.messageRepository
      .createQueryBuilder()
      .delete()
      .where('connectionId = :connectionId', { connectionId })
      .execute()
  }

  public async cleanAll(): Promise<void> {
    await this.messageRepository.clear()
  }

  public async getOne(id: string): Promise<MessageModel | undefined> {
    const res = await this.messageRepository.findOne(id)
    return res ? MessageService.entityToModel(res) : undefined
  }

  public async getAllMessagesByFullTopic(fullTopic: string, options: { limit?: number } = {}): Promise<MessageModel[]> {
    const { limit = 20 } = options
    const res = await this.messageRepository.find({ where: { topic: fullTopic }, take: limit })
    return res.map((m) => MessageService.entityToModel(m))
  }

  /**
   * Stream messages for export to avoid memory issues with large datasets
   * @param connectionId - The ID of the connection
   * @param batchSize - Number of messages to retrieve per batch (default: 1000)
   * @returns AsyncGenerator that yields batches of messages
   */
  public async countByConnectionIds(connectionIds: string[]): Promise<number> {
    let total = 0
    for (let offset = 0; offset < connectionIds.length; offset += SQLITE_MAX_PARAMETERS) {
      const ids = connectionIds.slice(offset, offset + SQLITE_MAX_PARAMETERS)
      total += await this.messageRepository.count({ connectionId: In(ids) })
    }
    return total
  }

  public async *streamMessagesForExport(
    connectionId: string,
    batchSize = 1000,
  ): AsyncGenerator<MessageModel[], void, unknown> {
    // A late ACK can insert a publish before an already exported page. Only export rows
    // present at the start, without holding a read transaction while writing the file.
    const { lastRow } = await this.messageRepository
      .createQueryBuilder('msg')
      .select('MAX(msg.rowid)', 'lastRow')
      .getRawOne()
    let cursor: MessageEntity | undefined
    while (true) {
      const query = this.messageRepository
        .createQueryBuilder('msg')
        .where('msg.connectionId = :connectionId', { connectionId })
        .andWhere('msg.rowid <= :lastRow', { lastRow })
      if (cursor) {
        query.andWhere('(msg.createAt, msg.id) > (:createAt, :id)', { createAt: cursor.createAt, id: cursor.id })
      }
      const messages = await query.orderBy('msg.createAt', 'ASC').addOrderBy('msg.id', 'ASC').take(batchSize).getMany()
      if (!messages.length) break
      cursor = messages[messages.length - 1]
      yield messages.map((entity) => MessageService.entityToModel(entity))
      if (messages.length < batchSize) break
    }
  }

  /**
   * Retrieves messages by topic pattern for a specific connection.
   *
   * Returns the **newest** `limit` messages inside the range, in ascending
   * time order (callers walk the series forwards). Reading the oldest rows
   * instead would drop the latest readings whenever a range holds more than
   * `limit` messages.
   *
   * @param connectionId - The ID of the connection.
   * @param topicPattern - The MQTT topic filter to match topics against.
   * @param options - Optional parameters for the query.
   * @param options.startTime - The start time for the date range filter.
   * @param options.endTime - The end time for the date range filter.
   * @param options.limit - The maximum number of messages to retrieve (default: 1000).
   * @param options.transform - A function to transform the retrieved messages.
   * @returns A promise that resolves to an array of transformed messages or MessageModel[].
   */
  public async getMessagesByTopicPattern<T>(
    connectionId: string,
    topicPattern: string,
    {
      startTime,
      endTime,
      limit = 1000,
      transform,
    }: {
      startTime?: string
      endTime?: string
      limit?: number
      transform?: (messages: MessageModel[]) => T[]
    } = {},
  ): Promise<T[]> {
    const query = this.messageRepository
      .createQueryBuilder('msg')
      .where('msg.connectionId = :connectionId', { connectionId })

    this.handleTopicQuery(query, topicPattern)

    if (startTime && endTime) {
      query.andWhere('msg.createAt BETWEEN :startTime AND :endTime', { startTime, endTime })
    }

    // Newest first so the limit keeps the latest readings, then reversed back
    // to ascending time order for the callers.
    const messageEntities = await query.orderBy('msg.createAt', 'DESC').take(limit).getMany()

    const messages = messageEntities.map((entity) => MessageService.entityToModel(entity)).reverse()

    return transform ? transform(messages) : (messages as unknown as T[])
  }

  /**
   * Retrieves all unique topics for a given connection.
   * @param connectionId - The ID of the connection.
   * @returns A promise that resolves to an array of unique topics.
   */
  public async getAllTopicsFromConnection(connectionId: string): Promise<string[]> {
    const topics = await this.messageRepository
      .createQueryBuilder('msg')
      .select('DISTINCT msg.topic', 'topic')
      .where('msg.connectionId = :connectionId', { connectionId })
      .getRawMany()
    return topics.map((t) => t.topic)
  }

  /**
   * Retrieves message topic node statistics for a given connection.
   * @param connectionId - The ID of the connection to retrieve statistics for.
   * @returns A promise that resolves to an object containing the connection model and topic statistics,
   *          or null if the connection is not found.
   */
  public async getMessageTopicNodeStats(connectionId: string): Promise<{
    connection: ConnectionModel
    topicStats: Array<TopicNodeStats>
  } | null> {
    // Get connection info
    const connectionEntity = await this.connectionRepository.findOne(connectionId)
    if (!connectionEntity) {
      return null
    }
    const connectionModel = ConnectionService.entityToModel(connectionEntity)

    // Get topic statistics
    const topicStats: TopicNodeStats[] = await this.messageRepository
      .createQueryBuilder('msg')
      .select(['msg.topic as msgTopic', 'COUNT(msg.id) as msgCount', 'MAX(msg.createAt) as lastTime'])
      .where('msg.connectionId = :connectionId', { connectionId })
      .andWhere('msg.out = :out', { out: false }) // Only get received messages
      .groupBy('msg.topic')
      .orderBy('lastTime', 'DESC')
      .getRawMany()

    // Get latest messages
    const latestMessagesModels = await this.messageRepository
      .createQueryBuilder('msg')
      .innerJoin(
        (qb) =>
          qb
            .select('sub.topic', 'topic')
            .addSelect('MAX(sub.createAt)', 'maxTime')
            .from(MessageEntity, 'sub')
            .where('sub.connectionId = :connectionId', { connectionId })
            .andWhere('sub.out = :out', { out: false })
            .groupBy('sub.topic'),
        'latest',
        'msg.topic = latest.topic AND msg.createAt = latest.maxTime',
      )
      .where('msg.connectionId = :connectionId', { connectionId })
      .andWhere('msg.out = :out', { out: false })
      .getMany()
      .then((msgs) => msgs.map((msg) => MessageService.entityToModel(msg)))

    const latestByTopic = new Map<string, MessageModel>()
    for (const message of latestMessagesModels) {
      if (!latestByTopic.has(message.topic)) latestByTopic.set(message.topic, message)
    }
    topicStats.forEach((topicStat) => {
      topicStat.latestMessage = latestByTopic.get(topicStat.msgTopic)
    })

    return {
      connection: connectionModel,
      topicStats,
    }
  }
}
