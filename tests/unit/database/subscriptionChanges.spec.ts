import '../mocks/browserStorage'
import 'reflect-metadata'
import { expect } from 'chai'
import { Connection, createConnection } from 'typeorm'
import ConnectionEntity from '@/database/models/ConnectionEntity'
import CollectionEntity from '@/database/models/CollectionEntity'
import MessageEntity from '@/database/models/MessageEntity'
import SubscriptionEntity from '@/database/models/SubscriptionEntity'
import WillEntity from '@/database/models/WillEntity'
import ConnectionService from '@/database/services/ConnectionService'
import SubscriptionService, { SubscriptionsChange } from '@/database/services/SubscriptionService'
import { getDefaultRecord } from '@/utils/mqttUtils'

describe('Changes of the saved topics (native SQLite)', () => {
  let database: Connection
  let service: SubscriptionService

  const sub = (topic: string, options: Partial<SubscriptionModel> = {}) =>
    ({ id: `id-${topic}`, topic, qos: 0, disabled: false, createAt: '2026-01-01', ...options } as SubscriptionModel)
  const add =
    (topic: string): SubscriptionsChange =>
    (subscriptions) =>
      [...subscriptions, sub(topic)]
  const remove =
    (topic: string): SubscriptionsChange =>
    (subscriptions) =>
      subscriptions.filter((item) => item.topic !== topic)
  const topics = async (id = 'a') => (await service.getSubscriptions(id)).map(({ topic }) => topic)

  beforeEach(async () => {
    database = await createConnection({
      name: 'subscription-changes',
      type: 'sqlite',
      database: ':memory:',
      entities: [ConnectionEntity, CollectionEntity, MessageEntity, SubscriptionEntity, WillEntity],
      synchronize: true,
    })
    for (const id of ['a', 'b']) {
      const connection = ConnectionService.modelToEntity({ ...getDefaultRecord(), id, name: id })
      await database.getRepository(ConnectionEntity).save(connection)
    }
    service = new SubscriptionService(database.getRepository(SubscriptionEntity))
    await service.changeSubscriptions('a', () => ['1', '2', '3'].map((topic) => sub(topic)))
    await service.changeSubscriptions('b', () => [sub('1', { id: 'b' })])
  })
  afterEach(() => database.close())

  it('keep every one of the changes that are made at the same time', async () => {
    await Promise.all([
      service.changeSubscriptions('a', add('new')),
      service.changeSubscriptions('a', remove('2')),
      service.changeSubscriptions('b', remove('1')),
      service.changeSubscriptions('a', add('next')),
    ])
    expect(await topics()).to.deep.equal(['1', '3', 'new', 'next'])
    expect(await topics('b')).to.deep.equal([])
  })

  it('never hide the other topics from a reader', async () => {
    let saving = true
    const change = service
      .changeSubscriptions('a', (subscriptions) => add('new')(remove('2')(subscriptions)))
      .finally(() => (saving = false))
    const missing: string[][] = []
    while (saving) {
      const read = await topics()
      if (!read.includes('1') || !read.includes('3')) missing.push(read)
    }
    await change
    expect(missing).to.deep.equal([])
    expect(await topics()).to.deep.equal(['1', '3', 'new'])
  })

  it('go on after one that failed', async () => {
    const failed = service.changeSubscriptions('a', () => {
      throw new Error('broken')
    })
    const next = service.changeSubscriptions('a', add('new'))
    expect(await failed.catch(({ message }) => message)).to.equal('broken')
    await next
    expect(await topics()).to.deep.equal(['1', '2', '3', 'new'])
  })

  it('keep all options of a topic', async () => {
    const full = sub('full', {
      qos: 2,
      disabled: true,
      alias: 'Alias',
      nl: true,
      rap: true,
      rh: 1,
      subscriptionIdentifier: 7,
      userProperties: { key: ['1', '2'] },
      color: '#34c388',
      createAt: '2026-01-02',
    })
    await service.changeSubscriptions('a', (subscriptions) => [...subscriptions, full])
    const saved = (await service.getSubscriptions('a')).pop()
    expect(saved).to.deep.include({ ...full, createAt: new Date(full.createAt!) })
  })

  it('remove the options that a topic does not have any more', async () => {
    const options = {
      nl: true,
      rap: true,
      rh: 2,
      subscriptionIdentifier: 7,
      userProperties: { key: '1' },
      alias: 'One',
    }
    await service.changeSubscriptions('b', () => [sub('1', { id: 'b', ...options } as Partial<SubscriptionModel>)])
    await service.changeSubscriptions('b', () => [sub('1', { id: 'b' })])
    const [saved] = await service.getSubscriptions('b')
    expect(saved).to.include({ nl: false, rap: false, rh: 0, subscriptionIdentifier: null, alias: null })
    expect(saved.userProperties).to.equal(undefined)
  })
})
