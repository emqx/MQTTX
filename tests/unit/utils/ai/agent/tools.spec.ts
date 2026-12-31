import { expect } from 'chai'
import { EventEmitter } from 'events'
import { createConnectionTools } from '@/utils/ai/agent/tools/connections'
import { createBatchTools } from '@/utils/ai/agent/tools/batch'
import { createMessagingTools } from '@/utils/ai/agent/tools/messaging'
import { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'
import { ConnectionView } from '@/utils/ai/agent/connectionBridge'
import { withTimeout } from '@/utils/ai/agent/tools/helpers'
import { encodeBatchPayload } from '@/utils/batchPublishing'
import { setMQTT5Properties } from '@/utils/mqtt5Properties'

type FakeClient = EventEmitter & { connected: boolean }

describe('MQTT tools', () => {
  const privateFields = [
    'username',
    'password',
    'ca',
    'cert',
    'key',
    'rejectUnauthorized',
    'ALPNProtocols',
    'certType',
    'socksProxy',
    'proxyUsername',
    'proxyPassword',
    'proxyCa',
  ]
  const connection = {
    id: 'c1',
    name: 'Local EMQX',
    host: '127.0.0.1',
    port: 1883,
    protocol: 'mqtt',
    path: '/mqtt',
    clientId: 'cid',
    username: 'user',
    password: 'secret',
    mqttVersion: '5.0',
    clean: true,
    keepalive: 60,
    ssl: false,
    rejectUnauthorized: true,
    ca: 'CA',
    cert: 'CERT',
    key: 'KEY',
    subscriptions: [{ topic: 'a/#', qos: 0, disabled: false }],
    will: { lastWillTopic: 'w', lastWillPayload: 'secret payload', lastWillQos: 0, lastWillRetain: false },
    parentId: 'g1',
  } as unknown as ConnectionModel

  let client: FakeClient
  let view: ConnectionView
  let deps: AgentToolDeps
  let createCalls: ConnectionModel[]
  let updateCalls: ConnectionModel[]
  let publishCalls: { topic: string; type: string; properties: unknown }[]
  let disconnectCalls: number
  let deleteCalls: number
  let pushCalls: string[]
  let reloadCalls: number
  let updateCollectionCalls: { id: string; groupId: string | null }[]

  const setup = () => {
    client = new EventEmitter() as FakeClient
    client.connected = true
    publishCalls = []
    disconnectCalls = 0
    deleteCalls = 0
    pushCalls = []
    createCalls = []
    updateCalls = []
    reloadCalls = 0
    updateCollectionCalls = []

    view = {
      connectionId: 'c1',
      record: connection,
      getClient: () => client,
      isConnecting: () => false,
      connect: async () => undefined,
      cancelConnect: () => undefined,
      disconnect: () => {
        disconnectCalls += 1
        client.connected = false
      },
      subscribe: async ({ topic }: { topic: string }) => ({ accepted: [topic], rejected: [] }),
      unsubscribe: async () => true,
      publish: async (message: MessageModel, type: PayloadType) => {
        publishCalls.push({ topic: message.topic, type, properties: message.properties })
      },
      startTimedPublish: async () => undefined,
      stopTimedPublish: () => undefined,
      isTimedPublishing: () => false,
      deleteConnection: async () => {
        deleteCalls += 1
      },
      reload: async () => {
        reloadCalls += 1
      },
    } as unknown as ConnectionView

    deps = {
      bridge: {
        current: () => view,
        open: async () => view,
        register: () => undefined,
        unregister: () => undefined,
        configure: () => undefined,
        connect: async () => undefined,
      } as any,
      services: {
        connectionService: {
          getAll: async () => [connection],
          get: async (id: string) => (id === 'c1' ? connection : undefined),
          create: async (data: ConnectionModel) => {
            const created = { ...data, id: 'new-id' }
            createCalls.push(created)
            return created
          },
          update: async (id: string, data: ConnectionModel) => {
            updateCalls.push(data)
            return { ...data, id }
          },
          updateCollectionId: async (id: string, groupId: string | null) => {
            updateCollectionCalls.push({ id, groupId })
          },
        },
        messageService: {
          get: async () => ({
            list: [
              {
                id: 'm1',
                topic: 'a/b',
                payload: 'x'.repeat(2500),
                qos: 0,
                retain: false,
                out: false,
                createAt: '2026-01-01 00:00:00',
              },
            ],
            total: 1,
            publishedTotal: 0,
            receivedTotal: 1,
            limit: 20,
            page: 1,
          }),
        },
        topicNodeService: { deleteTopicNodesForConnection: async () => undefined },
        collectionService: { getAll: async () => [{ id: 'g1', name: 'My Group', children: [], isCollection: true }] },
      } as any,
      store: {
        getters: { activeConnection: { c1: { client: { connected: true }, responseInformation: 'server info' } } },
        dispatch: async () => undefined,
      },
      router: {
        currentRoute: { path: '/recent_connections/c1', query: {}, params: { id: 'c1' } },
        push: async (location: string) => {
          pushCalls.push(location)
        },
      },
      getPermissionMode: () => 'ask',
      getConversationId: () => 'conversation-1',
    }
  }

  beforeEach(setup)

  it('lists connections with state and group name', async () => {
    const tools = createConnectionTools(deps)
    const result: any = await tools.list_connections.execute!({}, {} as any)

    expect(result.connections).to.have.length(1)
    expect(result.connections[0]).to.include({ id: 'c1', name: 'Local EMQX', connected: true, subscriptionCount: 1 })
    expect(result.connections[0].group).to.equal('My Group')
    expect(JSON.stringify(result)).to.not.contain('secret')
  })

  it('only exposes the presence of credentials in get_connection', async () => {
    const tools = createConnectionTools(deps)
    const result: any = await tools.get_connection.execute!({ connectionId: 'c1' }, {} as any)

    expect(result.hasCredentials).to.equal(true)
    for (const field of privateFields) expect(result).not.to.have.property(field)
    expect(result.will).to.include({ hasPayload: true })
    expect(JSON.stringify(result)).to.not.contain('secret payload')
    expect(result.subscriptions).to.deep.equal([{ topic: 'a/#', qos: 0, disabled: false }])
  })

  it('throws for a missing connection', async () => {
    const tools = createConnectionTools(deps)
    let error: Error | undefined
    try {
      await tools.get_connection.execute!({ connectionId: 'nope' }, {} as any)
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).to.contain('not found')
  })

  it('creates a connection with the default port and a unique name', async () => {
    const tools = createConnectionTools(deps)
    const result: any = await tools.create_connection.execute!(
      { name: 'Local EMQX', host: 'broker.emqx.io' } as any,
      {} as any,
    )

    expect(result.name).to.equal('Local EMQX (2)')
    expect(createCalls[0].port).to.equal(1883)
    expect(createCalls[0].protocol).to.equal('mqtt')
  })

  it('reports reconnectRequired when updating a connected connection', async () => {
    const tools = createConnectionTools(deps)
    const result: any = await tools.update_connection.execute!(
      { connectionId: 'c1', changes: { keepalive: 90 } } as any,
      {} as any,
    )
    expect(result.reconnectRequired).to.equal(true)
    expect(updateCalls[0]).to.include({ keepalive: 90, password: connection.password })
  })

  describe('private connection settings', () => {
    const secured: ConnectionModel = { ...connection, protocol: 'wss', port: 8443, ssl: true, certType: 'self' }
    const importedWebSocket: ConnectionModel = {
      ...connection,
      protocol: 'ws',
      // @ts-expect-error The database allows a null path on imported connections.
      path: null,
    }
    const create = async (fields: Record<string, unknown>) =>
      createConnectionTools(deps).create_connection.execute!(
        { name: 'Demo', host: 'test.example', ...fields },
        {} as any,
      )
    const update = async (changes: Record<string, unknown>, abortSignal?: AbortSignal) =>
      createConnectionTools(deps).update_connection.execute!({ connectionId: 'c1', changes }, { abortSignal } as any)

    it('rejects private fields in both tool schemas and on direct execution', async () => {
      const tools = createConnectionTools(deps)
      for (const key of privateFields) {
        const fields = { [key]: 'private' }
        expect(
          (tools.create_connection.inputSchema as any).safeParse({ name: 'Demo', host: 'test.example', ...fields })
            .success,
        ).to.equal(false)
        expect(
          (tools.update_connection.inputSchema as any).safeParse({ connectionId: 'c1', changes: fields }).success,
        ).to.equal(false)
      }
      for (const call of [create, update]) {
        const error = await call({ password: 'private' }).catch((reason: Error) => reason)
        expect(error).to.be.an('error').with.property('message').that.includes('password').and.not.includes('private')
      }
      expect(createCalls).to.be.empty
      expect(updateCalls).to.be.empty
    })

    it('lets the user fill in the draft without adding credentials to the tool call or result', async () => {
      const input = { connectionId: 'c1', changes: { askUser: ['password'] } }
      deps.requestCredentials = async (draft, changedBroker) => {
        expect(changedBroker).to.equal(false)
        draft.password = 'local-only'
        return true
      }
      const result = await createConnectionTools(deps).update_connection.execute!(input, {} as any)
      expect(updateCalls[0].password).to.equal('local-only')
      expect(updateCalls[0]).not.to.have.property('askUser')
      expect(JSON.stringify({ input, result })).not.to.include('local-only')
      expect(connection.password).to.equal('secret')
    })

    it('keeps locally selected TLS files out of the creation result', async () => {
      deps.requestCredentials = async (draft) => {
        expect(draft).to.include({ host: 'test.example', port: 8883, ssl: true })
        Object.assign(draft, { certType: 'self', ca: 'local-ca', cert: 'local-cert', key: 'local-key' })
        return true
      }
      const result = await create({ protocol: 'mqtts' })
      expect(createCalls[0]).to.include({ certType: 'self', key: 'local-key' })
      expect(JSON.stringify(result)).not.to.include('local-')
    })

    it('does not save when cancelled, interrupted or no private form is available', async () => {
      expect(await create({ askUser: ['password'] })).to.include({ denied: true })
      deps.requestCredentials = async () => false
      expect(await create({ protocol: 'wss' })).to.include({ denied: true })
      const controller = new AbortController()
      deps.requestCredentials = async () => {
        controller.abort()
        return true
      }
      expect(await update({ askUser: ['password'], groupId: null }, controller.signal)).to.include({ denied: true })
      expect(createCalls).to.be.empty
      expect(updateCalls).to.be.empty
      expect(updateCollectionCalls).to.be.empty
      expect(reloadCalls).to.equal(0)
    })

    it('starts with empty credentials for any new broker, port, protocol or WebSocket path', async () => {
      deps.services.connectionService.get = async () => secured
      deps.requestCredentials = async (draft, changedBroker) => {
        expect(changedBroker).to.equal(true)
        expect(draft).to.include({ username: '', password: '', ca: '', cert: '', key: '', rejectUnauthorized: true })
        draft.password = 'replacement'
        return true
      }
      for (const changes of [{ host: 'other.example' }, { port: 8444 }, { protocol: 'ws' }, { path: '/other' }]) {
        await update(changes)
      }
      expect(updateCalls).to.have.length(4)
      for (const record of updateCalls) expect(record.password).to.equal('replacement')
      expect(secured.password).to.equal('secret')
    })

    it('resets credentials when changing a null WebSocket path to /mqtt', async () => {
      deps.services.connectionService.get = async () => importedWebSocket
      let brokerChanged: boolean | undefined
      deps.requestCredentials = async (_draft, changedBroker) => {
        brokerChanged = changedBroker
        return true
      }

      await update({ path: '/mqtt' })
      expect(brokerChanged).to.equal(true)
      expect(updateCalls[0]).to.include({ path: '/mqtt', username: '', password: '' })
    })

    it('keeps credentials when renaming a connection with a null WebSocket path', async () => {
      deps.services.connectionService.get = async () => importedWebSocket
      let prompted = false
      deps.requestCredentials = async () => {
        prompted = true
        return true
      }

      await update({ name: 'Renamed' })
      expect(prompted).to.equal(false)
      expect(updateCalls[0]).to.include({
        name: 'Renamed',
        username: connection.username,
        password: connection.password,
      })
    })

    it('requires the full editor to change a broker with enhanced authentication', async () => {
      deps.services.connectionService.get = async () => ({
        ...secured,
        properties: { authenticationData: Buffer.from('local') },
      })
      const error = await update({ host: 'other.example' }).catch((reason: Error) => reason)
      expect(error).to.be.an('error').with.property('message').that.includes('connection editor')
      expect(updateCalls).to.be.empty
    })

    it('keeps saved WebSocket query values local and scoped to their broker', async () => {
      deps.services.connectionService.get = async () => ({ ...secured, path: '/mqtt?token=local-only' })
      const result = await createConnectionTools(deps).get_connection.execute!({ connectionId: 'c1' }, {} as any)
      expect(result).to.include({ path: '/mqtt' })
      expect(JSON.stringify(result)).not.to.contain('local-only')
      const error = await update({ host: 'other.example' }).catch((reason: Error) => reason)
      expect(error).to.be.an('error').with.property('message').that.includes('connection editor')
      expect(updateCalls).to.be.empty
    })

    it('discards a draft when the saved connection changes while waiting for confirmation', async () => {
      deps.requestCredentials = async () => {
        deps.services.connectionService.get = async () => ({ ...connection, host: 'other.example' })
        return true
      }
      const error = await update({ askUser: ['password'] }).catch((reason: Error) => reason)
      expect(error).to.be.an('error').with.property('message').that.includes('changed')
      expect(updateCalls).to.be.empty
    })

    it('keeps form and storage errors private', async () => {
      const fail = async (): Promise<never> => {
        throw new Error('local-only')
      }
      deps.requestCredentials = fail
      expect(await create({ askUser: ['password'] })).to.include({ denied: true })
      deps.requestCredentials = async () => true
      deps.services.connectionService.create = fail
      deps.services.connectionService.update = fail
      for (const call of [create, update]) {
        const error = await call({ askUser: ['password'] }).catch((reason: Error) => reason)
        expect(error).to.be.an('error').with.property('message').that.does.not.include('local-only')
      }
    })

    describe('proxy', () => {
      const proxy = { type: 'socks5' as const, host: 'proxy.example', port: 1080 }
      const saved = { ...proxy, username: 'proxy-user', encryptedPassword: 'cipher' }
      const anonymous = { ...connection, username: '', password: '', ca: '', cert: '', key: '', will: undefined }
      const useConnection = (record: ConnectionModel) => {
        deps.services.connectionService.get = async () => record
      }
      let requests: CredentialRequest[]

      beforeEach(() => {
        requests = []
        deps.requestCredentials = async (_draft, _changedBroker, options) => {
          requests.push(options)
          return true
        }
      })

      it('reports the address and whether a password is saved, but no login details', async () => {
        const read = async (record: ConnectionModel) => {
          useConnection(record)
          return createConnectionTools(deps).get_connection.execute!({ connectionId: 'c1' }, {} as any) as any
        }
        const result = await read({ ...connection, socksProxy: { ...saved, ca: '/local/ca.crt' } })
        expect(result.proxy).to.deep.equal({ ...proxy, hasPassword: true })
        expect(JSON.stringify(result)).not.to.match(/proxy-user|cipher|local/)
        expect((await read(connection)).proxy).to.equal(null)
      })

      it('creates a connection through a proxy and removes the proxy again', async () => {
        await create({ proxy })
        expect(createCalls[0].socksProxy).to.deep.equal(proxy)
        expect(createCalls[0]).not.to.have.property('proxy')
        useConnection({ ...connection, socksProxy: saved })
        await update({ proxy: null })
        expect(updateCalls[0].socksProxy).to.equal(null)
        expect(requests).to.be.empty
      })

      it('keeps the login details for the same address and drops them for another one', async () => {
        useConnection({ ...anonymous, socksProxy: saved })
        await update({ proxy, keepalive: 30 })
        expect(updateCalls[0].socksProxy).to.deep.equal(saved)
        expect(requests).to.be.empty
        for (const change of [{ type: 'http' }, { host: 'other.example' }, { port: 1081 }]) {
          await update({ proxy: { ...proxy, ...change } })
          expect(updateCalls[updateCalls.length - 1].socksProxy).to.deep.equal({ ...proxy, ...change })
        }
        expect(requests.map(({ newProxy }) => newProxy)).to.deep.equal(['replaced', 'replaced', 'replaced'])
      })

      it('lets the user confirm a proxy that would receive saved credentials', async () => {
        deps.getPermissionMode = () => 'auto'
        await update({ proxy })
        expect(requests).to.have.length(1)
        expect(requests[0]).to.deep.include({ fields: ['proxyUsername'], newProxy: 'added' })
        useConnection(anonymous)
        await update({ proxy })
        expect(requests).to.have.length(1)
        expect(updateCalls).to.have.length(2)
      })

      it('lets the user confirm a proxy that would receive saved user properties', async () => {
        useConnection({ ...anonymous, properties: { userProperties: { token: 'private-value' } } })
        await update({ proxy })
        expect(requests).to.have.length(1)
        expect(requests[0]).to.deep.include({ fields: ['proxyUsername'], newProxy: 'added' })
      })

      it('lets the user confirm another broker that would receive saved user properties', async () => {
        const properties = { userProperties: { token: 'private-value' } }
        useConnection({ ...anonymous, properties })
        await update({ host: 'other.example' })
        expect(requests).to.have.length(1)
        expect(requests[0]).to.deep.include({ fields: [], resetCredentials: false })
        expect(updateCalls[0]).to.deep.include({ host: 'other.example', properties })

        await update({ host: 'other.example', userProperties: null })
        await update({ name: 'Renamed' })
        expect(requests).to.have.length(1)
        expect(updateCalls).to.have.length(3)
      })

      it('lets the user confirm a new broker or proxy that would receive the private values of a will', async () => {
        const will = {
          lastWillTopic: 'status',
          lastWillPayload: '',
          lastWillQos: 0,
          lastWillRetain: false,
          properties: {},
        } as WillModel
        const secret = { correlationData: 'private-value' }
        const withPayload = { ...anonymous, will: { ...will, lastWillPayload: 'private-value' } }
        const withCorrelation = { ...anonymous, will: { ...will, properties: secret } }
        const userProperties = { token: 'private-value' }
        const withUserProperties = { ...anonymous, will: { ...will, properties: { userProperties } } }
        for (const record of [withPayload, withCorrelation, withUserProperties]) {
          for (const change of [{ host: 'other.example' }, { proxy }]) {
            requests = []
            useConnection(record)
            await update(change)
            expect(requests, JSON.stringify(change)).to.have.length(1)
          }
        }

        requests = []
        for (const record of [
          { ...anonymous, will },
          { ...withPayload, will: { ...withPayload.will, lastWillTopic: '' } },
          { ...withCorrelation, mqttVersion: '3.1.1' as const },
        ]) {
          useConnection(record)
          await update({ host: 'other.example' })
        }
        useConnection(withPayload)
        await update({ host: 'other.example', will: null })
        expect(requests).to.be.empty
      })

      it('rejects an invalid address and a private setting that the connection cannot use', async () => {
        for (const change of [{ host: 'user:pass@proxy.example' }, { port: 0 }, { username: 'private' }]) {
          const error = await create({ proxy: { ...proxy, ...change } }).catch((reason: Error) => reason)
          expect(error).to.be.an('error')
        }
        const inputs = [
          { askUser: ['proxyPassword'] },
          { askUser: ['proxyCa'], proxy },
          { askUser: ['ca'] },
          { askUser: ['token'] },
        ]
        for (const input of inputs) {
          const error = await create(input).catch((reason: Error) => reason)
          expect(error).to.be.an('error')
        }
        expect(requests).to.be.empty
        expect(createCalls).to.be.empty
      })
    })

    describe('session, SCRAM and will settings', () => {
      const read = async () =>
        createConnectionTools(deps).get_connection.execute!({ connectionId: 'c1' }, {} as any) as any
      const errorOf = async (call: Promise<unknown>) => (await call.catch((reason: Error) => reason)) as Error

      it('writes reconnection and MQTT 5.0 properties next to the saved ones and reads them back', async () => {
        const saved = { ...connection, properties: { receiveMaximum: 5, topicAliasMaximum: 10 } }
        deps.services.connectionService.get = async () => updateCalls[updateCalls.length - 1] ?? saved
        const changes = {
          connectTimeout: 20,
          reconnect: false,
          reconnectPeriod: 5000,
          sessionExpiryInterval: 3600,
          topicAliasMaximum: null,
          userProperties: { site: 'one', token: 'private-value' },
        }
        await update(changes)
        expect(updateCalls[0]).to.include({ connectTimeout: 20, reconnect: false, reconnectPeriod: 5000 })
        expect(updateCalls[0].properties).to.deep.equal({
          receiveMaximum: 5,
          topicAliasMaximum: null,
          sessionExpiryInterval: 3600,
          userProperties: { site: 'one', token: 'private-value' },
        })
        const result = JSON.parse(JSON.stringify(await read()))
        expect(result).to.include({ reconnect: false, receiveMaximum: 5, sessionExpiryInterval: 3600 })
        expect(result).not.to.have.property('topicAliasMaximum')
        expect(result.userProperties).to.deep.equal({ names: ['site', 'token'] })
        expect(JSON.stringify(result)).not.to.include('private-value')

        await update({ userProperties: { site: null, area: 'two' } })
        expect(updateCalls[1].properties?.userProperties).to.deep.equal({ token: 'private-value', area: 'two' })
      })

      it('ends the session at the disconnect when its expiry is removed, and reports what is sent', async () => {
        const saved = { ...connection, clean: false, properties: { sessionExpiryInterval: 3600 as number | null } }
        deps.services.connectionService.get = async () => updateCalls[updateCalls.length - 1] ?? saved
        await update({ sessionExpiryInterval: null })
        expect(setMQTT5Properties(updateCalls[0])).to.deep.equal({ sessionExpiryInterval: 0 })
        expect((await read()).sessionExpiryInterval).to.equal(0)

        // An empty field in the connection editor means that the session never expires.
        updateCalls.length = 0
        saved.properties.sessionExpiryInterval = null
        expect((await read()).sessionExpiryInterval).to.equal(0xffffffff)
      })

      it('refuses MQTT 5.0 settings for MQTT 3.1.1 and does not report them', async () => {
        const old = { ...connection, mqttVersion: '3.1.1', properties: { sessionExpiryInterval: 0 } }
        deps.services.connectionService.get = async () => old
        for (const changes of [{ receiveMaximum: 10 }, { will: { topic: 'w', properties: { contentType: 'a' } } }]) {
          expect((await errorOf(update(changes))).message).to.include('needs mqttVersion 5.0')
        }
        expect(updateCalls).to.be.empty
        expect((await read()).sessionExpiryInterval).to.equal(undefined)
        await update({ mqttVersion: '5.0', receiveMaximum: 10 })
        expect(updateCalls[0].properties?.receiveMaximum).to.equal(10)
      })

      it('asks for the login of a new SCRAM connection and never takes it from the model', async () => {
        const asked: unknown[] = []
        deps.requestCredentials = async (draft, _changedBroker, { fields }) => {
          asked.push(fields)
          Object.assign(draft, { username: 'local', password: 'local' })
          return true
        }
        await create({ authenticationMethod: 'SCRAM-SHA-256' })
        expect(asked).to.deep.equal([['username', 'password']])
        expect(createCalls[0].properties?.authenticationMethod).to.equal('SCRAM-SHA-256')
        await update({ authenticationMethod: 'SCRAM-SHA-512' })
        expect(asked).to.have.length(1)
        expect(updateCalls[0]).to.include({ username: 'user', password: 'secret' })
        expect(await errorOf(create({ authenticationMethod: 'PLAIN' }))).to.be.an('error')
      })

      it('changes parts of the will, keeps the rest and removes it completely', async () => {
        const will = { ...connection.will!, id: 'will-1', properties: { contentType: 'text/plain' } }
        deps.services.connectionService.get = async () => ({ ...connection, will })
        await update({ will: { topic: 'status/a', retain: true, properties: { willDelayInterval: 5 } } })
        expect(updateCalls[0].will).to.include({ id: 'will-1', lastWillTopic: 'status/a', lastWillRetain: true })
        expect(updateCalls[0].will).to.include({ lastWillPayload: 'secret payload', lastWillQos: 0 })
        expect(updateCalls[0].will?.properties).to.include({ contentType: 'text/plain', willDelayInterval: 5 })

        await update({ will: null })
        expect(updateCalls[1].will).to.include({ id: 'will-1', lastWillTopic: '', lastWillPayload: '' })
        expect(updateCalls[1].will?.properties).to.include({ contentType: null })
      })

      it('does not repeat the saved will payload when it does not match the new format', async () => {
        const { message } = await errorOf(update({ will: { payloadType: 'JSON' } }))
        expect(message).to.include('does not match its payloadType').and.not.include('secret')
        expect(updateCalls).to.be.empty
      })

      it('rejects a will without a topic, with wildcards or with a payload of another type', async () => {
        const invalid = [
          [{ payload: 'offline' }, 'needs a topic'],
          [{ topic: 'status/#', payload: 'offline' }, ''],
          [{ topic: 'status', payload: '{', payloadType: 'JSON' }, 'does not match its payloadType'],
        ] as const
        for (const [will, message] of invalid) {
          expect(await errorOf(create({ will })))
            .to.be.an('error')
            .with.property('message')
            .that.includes(message)
        }
        expect(createCalls).to.be.empty
        await create({ will: { topic: 'status', payload: '{"online":false}', payloadType: 'JSON', qos: 1 } })
        expect(createCalls[0].will).to.include({ lastWillTopic: 'status', lastWillPayloadType: 'JSON', lastWillQos: 1 })
      })
    })

    it('keeps the custom port when the protocol is unchanged', async () => {
      deps.services.connectionService.get = async () => secured
      await update({ protocol: 'wss' })
      expect(updateCalls[0].port).to.equal(8443)
    })

    it('allows a new endpoint on an anonymous plaintext connection', async () => {
      deps.services.connectionService.get = async () => ({
        ...connection,
        username: '',
        password: '',
        ca: '',
        cert: '',
        key: '',
        will: undefined,
      })
      await update({ host: 'other.example', protocol: 'ws' })
      expect(updateCalls[0]).to.include({ host: 'other.example', port: 8083, ssl: false })
    })
  })

  it('reloads the open connection after an update', async () => {
    const tools = createConnectionTools(deps)
    await tools.update_connection.execute!({ connectionId: 'c1', changes: { name: 'Renamed' } } as any, {} as any)
    expect(reloadCalls).to.equal(1)
  })

  it('creates a connection inside the requested group', async () => {
    const tools = createConnectionTools(deps)
    await tools.create_connection.execute!({ name: 'Grouped', host: 'broker.emqx.io', groupId: 'g1' } as any, {} as any)

    expect(createCalls[0].parentId).to.equal('g1')
    expect(createCalls[0]).to.not.have.property('groupId')
  })

  it('rejects a group that does not exist when creating', async () => {
    const tools = createConnectionTools(deps)
    let error: Error | undefined
    try {
      await tools.create_connection.execute!(
        { name: 'Grouped', host: 'broker.emqx.io', groupId: 'missing' } as any,
        {} as any,
      )
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).to.contain('not found')
    expect(createCalls).to.have.length(0)
  })

  it('moves a connection into a group when updating', async () => {
    const tools = createConnectionTools(deps)
    await tools.update_connection.execute!({ connectionId: 'c1', changes: { groupId: 'g1' } } as any, {} as any)
    expect(updateCollectionCalls).to.deep.equal([{ id: 'c1', groupId: 'g1' }])
  })

  it('moves a connection back to the top level when updating', async () => {
    const tools = createConnectionTools(deps)
    await tools.update_connection.execute!({ connectionId: 'c1', changes: { groupId: null } } as any, {} as any)
    expect(updateCollectionCalls).to.deep.equal([{ id: 'c1', groupId: null }])
  })

  it('refuses to publish or subscribe on a disconnected connection', async () => {
    client.connected = false
    const tools = createMessagingTools(deps)

    for (const name of ['publish', 'subscribe']) {
      let error: Error | undefined
      try {
        await tools[name].execute!({ connectionId: 'c1', topic: 'a/b', payload: 'x' } as any, {} as any)
      } catch (caught) {
        error = caught as Error
      }
      expect(error?.message, name).to.contain('not connected')
    }
    expect(publishCalls).to.have.length(0)
  })

  it('publishes through the connection view', async () => {
    const tools = createMessagingTools(deps)
    const result: any = await tools.publish.execute!(
      { connectionId: 'c1', topic: 'a/b', payload: '{"x":1}', qos: 1, payloadType: 'JSON' } as any,
      {} as any,
    )
    expect(result).to.deep.equal({ published: true, topic: 'a/b', qos: 1 })
    expect(publishCalls).to.deep.equal([{ topic: 'a/b', type: 'JSON', properties: {} }])
  })

  describe('batch', () => {
    const messages = ['one', '{"seq":2}']
    const payload = encodeBatchPayload(messages.map((message) => Buffer.from(message)))
    const properties = { userProperties: { 'batch-format': 'v1', 'batch-size': '2' } }
    /** What get_messages returns for these stored messages */
    const readMessages = async (stored: object[]): Promise<any[]> => {
      const list = stored.map((message) => ({ topic: 'a/b', payload: 'x', ...message }))
      deps.services.messageService.get = async () => ({ total: list.length, list } as any)
      const { get_messages } = createMessagingTools(deps)
      return ((await get_messages.execute!({ connectionId: 'c1' } as any, {} as any)) as any).messages
    }
    const batchMeta = (batch: object = {}, meta: object = {}) =>
      JSON.stringify({ batch: { carrier: 'property', logicalTopic: 'a/b', count: 2, ...batch }, ...meta })
    const publish = async (input: object = {}): Promise<any> =>
      createBatchTools(deps).publish_batch.execute!(
        { connectionId: 'c1', topic: 'a/b', messages, ...input } as any,
        {} as any,
      )
    const errorOf = (input: object) => publish(input).catch((error: Error) => error.message)

    beforeEach(() => {
      Object.assign(deps.store.getters, { batchMaxItems: 100, batchMaxBytes: 65536 })
    })

    it('publishes all messages in one packet', async () => {
      const drafts: PublishDraft[] = []
      view.publish = async (message) => void drafts.push(message)

      expect(await publish()).to.deep.equal({ published: true, topic: 'a/b', qos: 0, count: 2 })
      expect(drafts).to.have.length(1)
      expect(drafts[0]).to.include({ batch: true, payload: 'one\n{"seq":2}' })
    })

    it('rejects a message that the connection page would not count as one', async () => {
      expect(await errorOf({ messages: ['one', '{\n"seq":2}'] })).to.contain('single line')
      expect(await errorOf({ messages: ['one', ''] })).to.contain('not empty')
      expect(publishCalls).to.deep.equal([])
    })

    it('passes the stop signal of the reply to a single and to a timed publish', async () => {
      const { signal } = new AbortController()
      const signals: unknown[] = []
      view.publish = async (...args: unknown[]) => void signals.push(args[2])
      view.startTimedPublish = async (...args: unknown[]) => void signals.push(args[3])
      for (const intervalSeconds of [undefined, 5]) {
        const input = { connectionId: 'c1', topic: 'a/b', payload: 'x', messages, intervalSeconds } as any
        await createMessagingTools(deps).publish.execute!(input, { abortSignal: signal } as any)
        await createBatchTools(deps).publish_batch.execute!(input, { abortSignal: signal } as any)
      }
      expect(signals).to.deep.equal([signal, signal, signal, signal])
    })

    it('reports why the first message of a timed publish was rejected', async () => {
      expect(await publish({ intervalSeconds: 5 })).to.include({ timedPublishing: true, count: 2 })

      view.startTimedPublish = () => Promise.reject(new Error('Not authorized'))
      expect(await errorOf({ intervalSeconds: 5 })).to.equal('Not authorized')
    })

    it('refuses an interval that a timer cannot wait', () => {
      const publishTools = { ...createMessagingTools(deps), ...createBatchTools(deps) }
      const accepts = (name: string, intervalSeconds: number) =>
        (publishTools[name].inputSchema as any).safeParse({
          ...{ connectionId: 'c1', topic: 'a/b', payload: 'x', messages },
          intervalSeconds,
        }).success
      for (const name of ['publish', 'publish_batch']) {
        expect(accepts(name, 2_147_483), name).to.equal(true)
        expect(accepts(name, 2_147_484), name).to.equal(false)
      }
    })

    it('keeps the other stored messages when one has invalid metadata', async () => {
      const metas = ['not-json', 'null', undefined]
      const stored = await readMessages(metas.map((meta) => ({ meta })))

      expect(stored.map(({ payload, batch }: any) => [payload, batch])).to.deep.equal(metas.map(() => ['x', undefined]))
    })

    it('returns every message of a stored batch with its position', async () => {
      const [received, published] = await readMessages([
        { payload: JSON.stringify(messages), meta: batchMeta({}, { msgType: 'Plaintext', payloadBytes: 14 }) },
        { payload: messages.join('\n'), out: true, meta: batchMeta({ payloadType: 'JSON' }) },
      ])

      const numbered = { '1/2': 'one', '2/2': '{"seq":2}' }
      const batch = { logicalTopic: 'a/b', count: 2, messages: numbered }
      // The model must not take the format selected in the app for a property of the batch
      expect(received.batch).to.deep.equal({ ...batch, selectedReceiveFormat: 'Plaintext' })
      expect(published.batch).to.deep.equal({ ...batch, payloadType: 'JSON' })
      expect(received).not.to.have.any.keys('payload', 'truncated')
    })

    it('counts the messages that a summary did not store', async () => {
      const meta = batchMeta({ count: 300, summary: true })
      const [stored] = await readMessages([{ payload: JSON.stringify(['a', { b64: '/w==' }]), meta }])

      expect(stored.batch.messages).to.deep.equal({ '1/300': 'a', '2/300': { b64: '/w==' } })
      expect(stored.batch).to.include({ count: 300, summary: true })
    })

    it('cuts a long batch at the length limit of one payload', async () => {
      const long = ['x'.repeat(1500), 'y'.repeat(1500), 'z']
      const many = Array.from({ length: 5000 }, () => '')
      const [cut, short] = await readMessages([
        { payload: JSON.stringify(long), meta: batchMeta({ count: 3 }) },
        { payload: JSON.stringify(many), meta: batchMeta({ count: 5000 }) },
      ])

      expect(cut.truncated).to.equal(true)
      expect(Object.keys(cut.batch.messages)).to.deep.equal(['1/3', '2/3'])
      expect(cut.batch.messages['1/3']).to.equal(long[0])
      expect(cut.batch.messages['2/3']).to.match(/^y{490,500}$/)
      // The positions count as well, or thousands of empty messages would not be cut
      expect(short.truncated).to.equal(true)
      expect(Object.keys(short.batch.messages).join('')).to.have.length.within(1900, 2000)
    })

    it('returns a stored batch as it is when it cannot be split', async () => {
      const [undecoded, imported] = await readMessages([
        { payload: '00ff', meta: batchMeta({ error: 'TRUNCATED_ITEM' }, { msgType: 'Plaintext' }) },
        { payload: 'not-json', meta: batchMeta() },
      ])

      // A batch that cannot be decoded is stored as a hex preview
      expect(undecoded).to.include({ payload: '00ff', encoding: 'hex' })
      expect(undecoded.batch).to.deep.equal({ logicalTopic: 'a/b', count: 2, error: 'TRUNCATED_ITEM' })
      expect(imported.payload).to.equal('not-json')
      expect(imported.batch.count).to.equal(2)
    })

    it('names the script and schema that a message went through', async () => {
      const meta = JSON.stringify({ functionName: 'expand.js', schemaName: 'test.proto' })
      const [scripted, plain] = await readMessages([{ meta }, {}])

      expect(scripted).to.include({ payload: 'x', script: 'expand.js', schema: 'test.proto' })
      expect([plain.script, plain.schema]).to.deep.equal([undefined, undefined])
    })

    it('uses the MQTT version of the client it waits on, not one that was saved in the meantime', async () => {
      Object.assign(client, { options: { protocolVersion: 5 } })
      deps.bridge.current = () => ({ ...view, record: { ...connection, mqttVersion: '3.1.1' } } as ConnectionView)
      const pending = createMessagingTools(deps).wait_for_messages.execute!({ connectionId: 'c1' } as any, {} as any)
      client.emit('message', 'a/b', payload, { qos: 1, properties })
      expect(((await pending) as any).messages[0].batch).to.include({ count: 2, logicalTopic: 'a/b' })
    })

    it('decodes waited batches on MQTT 5.0 and 3.1.1', async () => {
      const wait = async (topic: string, payload: Buffer, packet: object, protocolVersion: number) => {
        Object.assign(client, { options: { protocolVersion } })
        const pending = createMessagingTools(deps).wait_for_messages.execute!({ connectionId: 'c1' } as any, {} as any)
        client.emit('message', topic, payload, packet)
        return ((await pending) as any).messages[0]
      }
      const batch = { count: 2, logicalTopic: 'a/b', messages: { '1/2': 'one', '2/2': '{"seq":2}' } }
      const property = await wait('a/b', payload, { qos: 1, properties }, 5)
      expect(property.batch).to.deep.equal(batch)

      const topic = await wait('$batch/2/a/b', payload, { qos: 1 }, 4)
      expect(topic.batch).to.deep.equal(batch)

      const broken = await wait('$batch/3/a/b', payload, { qos: 1 }, 4)
      expect(broken).to.include({ payload: payload.toString('hex'), encoding: 'hex' })
      expect(broken.batch).to.include({ count: 3, error: 'BATCH_COUNT_MISMATCH' })
    })
  })

  it('truncates long stored payloads', async () => {
    const tools = createMessagingTools(deps)
    const result: any = await tools.get_messages.execute!({ connectionId: 'c1' } as any, {} as any)
    expect(result.total).to.equal(1)
    expect(result.messages[0].payload).to.have.length(2000)
    expect(result.messages[0].truncated).to.equal(true)
  })

  it('subscribes and verifies the subscription was accepted', async () => {
    let subscribed: any
    const { subscribe } = view
    view = { ...view, subscribe: (sub) => subscribe((subscribed = sub)) } as ConnectionView
    deps.bridge.current = () => view
    const tools = createMessagingTools(deps)

    const result: any = await tools.subscribe.execute!({ connectionId: 'c1', topic: 'a/#', qos: 1 } as any, {} as any)
    expect(result).to.deep.equal({ subscribed: true, topic: 'a/#', qos: 1 })
    expect(subscribed.topic).to.equal('a/#')
  })

  for (const [reason, answer, expected] of [
    ['the broker rejects a subscription', { rejected: [{ topic: 'a/#', code: 135 }] }, 'The broker rejected'],
    ['a subscription cannot be sent', { rejected: [], error: new Error('Invalid topic a/#/b') }, 'Invalid topic'],
  ] as const) {
    it(`fails when ${reason}`, async () => {
      view = { ...view, subscribe: async () => ({ accepted: [], ...answer }) } as unknown as ConnectionView
      deps.bridge.current = () => view
      const tools = createMessagingTools(deps)

      let error: Error | undefined
      try {
        await tools.subscribe.execute!({ connectionId: 'c1', topic: 'a/#', qos: 1 } as any, {} as any)
      } catch (caught) {
        error = caught as Error
      }
      expect(error?.message).to.contain(expected)
    })
  }

  it('waits for messages, attaching the listener before the first await', async () => {
    const tools = createMessagingTools(deps)
    const pending = tools.wait_for_messages.execute!(
      { connectionId: 'c1', topic: 'a/#', count: 1, timeoutSeconds: 5 } as any,
      {} as any,
    )

    expect(client.listenerCount('message')).to.equal(1)
    client.emit('message', 'other/topic', Buffer.from('drop me'))
    client.emit('message', 'a/b', Buffer.from('hello'))

    const result: any = await pending
    expect(result.timedOut).to.equal(false)
    expect(result.messages).to.have.length(1)
    expect(result.messages[0].payload).to.equal('hello')
    expect(client.listenerCount('message')).to.equal(0)
  })

  it('truncates a long waited payload like get_messages', async () => {
    const tools = createMessagingTools(deps)
    const pending = tools.wait_for_messages.execute!(
      { connectionId: 'c1', count: 1, timeoutSeconds: 5 } as any,
      {} as any,
    )
    client.emit('message', 'a/b', Buffer.from('x'.repeat(5000)))

    const result: any = await pending
    expect(result.messages[0].payload).to.have.length(2000)
    expect(result.messages[0].truncated).to.equal(true)
  })

  it('returns base64 for a payload that is not valid UTF-8', async () => {
    const tools = createMessagingTools(deps)
    const pending = tools.wait_for_messages.execute!({ connectionId: 'c1' } as any, {} as any)
    client.emit('message', 'a/b', Buffer.from([0xff, 0xfe]))
    const result: any = await pending
    expect(result.messages[0].encoding).to.equal('base64')
  })

  it('times out when no message arrives', async () => {
    const tools = createMessagingTools(deps)
    const result: any = await tools.wait_for_messages.execute!(
      { connectionId: 'c1', timeoutSeconds: 1 } as any,
      {} as any,
    )
    expect(result.timedOut).to.equal(true)
    expect(result.messages).to.deep.equal([])
    expect(client.listenerCount('message')).to.equal(0)
  })

  it('refuses to wait when the connection is not open', () => {
    deps.bridge.current = () => null
    const tools = createMessagingTools(deps)
    expect(() => tools.wait_for_messages.execute!({ connectionId: 'c1' } as any, {} as any)).to.throw()
  })

  it('disconnects and deletes through the view', async () => {
    const tools = createConnectionTools(deps)
    const result: any = await tools.delete_connection.execute!({ connectionId: 'c1' } as any, {} as any)

    expect(disconnectCalls).to.equal(1)
    expect(deleteCalls).to.equal(1)
    expect(result).to.deep.equal({ deleted: true, name: 'Local EMQX' })
    expect(pushCalls).to.deep.equal(['/recent_connections'])
  })

  describe('create_zero_emqx_connection', () => {
    const originalFetch = global.fetch
    const instanceBody = {
      instance_id: 'emqx-3a7f9c2b1d4e5678',
      mqtts: { host: 'mqtt.example.com', port: 8883, uri: 'mqtts://mqtt.example.com:8883' },
      wss: { host: 'mqtt.example.com', port: 8084, uri: 'wss://mqtt.example.com:8084/mqtt' },
      credentials: { username: 'emqx-3a7f9c2b1d4e5678', password: 'opaque-secret' },
      lifecycle: 'fixed_ttl',
      expires_at: '2026-05-02T03:24:11Z',
      idle_ttl_seconds: null,
    }

    const stubFetch = (status: number, body: unknown = instanceBody, statusText = '') => {
      global.fetch = (async () => ({ status, statusText, json: async () => body })) as any
    }

    afterEach(() => {
      global.fetch = originalFetch
    })

    it('should save a password protected MQTT 5 connection and not return the password', async () => {
      stubFetch(201)
      const tools = createConnectionTools(deps)

      const result: any = await tools.create_zero_emqx_connection.execute!({}, {} as any)

      expect(createCalls[0]).to.include({
        name: 'Zero EMQX',
        host: 'mqtt.example.com',
        port: 8883,
        protocol: 'mqtts',
        ssl: true,
        certType: 'server',
        rejectUnauthorized: true,
        mqttVersion: '5.0',
        username: 'emqx-3a7f9c2b1d4e5678',
        password: 'opaque-secret',
      })
      expect(result).to.deep.equal({
        connectionId: 'new-id',
        name: 'Zero EMQX',
        host: 'mqtt.example.com',
        port: 8883,
        protocol: 'mqtts',
        lifecycle: 'fixed_ttl',
        expiresAt: '2026-05-02T03:24:11Z',
        idleTtlSeconds: null,
      })
      expect(JSON.stringify(result)).to.not.contain('opaque-secret')
    })

    it('should number the name when a Zero EMQX connection already exists', async () => {
      stubFetch(201)
      deps.services.connectionService.getAll = async () => [{ id: 'c2', name: 'Zero EMQX' }] as any
      const tools = createConnectionTools(deps)

      const result: any = await tools.create_zero_emqx_connection.execute!({}, {} as any)

      expect(result.name).to.equal('Zero EMQX (2)')
      expect(createCalls[0].name).to.equal('Zero EMQX (2)')
    })

    it('should refuse while the user is editing a connection', async () => {
      stubFetch(201)
      deps.router.currentRoute = { path: '/', query: { oper: 'edit' }, params: {} }
      const tools = createConnectionTools(deps)

      let error: Error | undefined
      try {
        await tools.create_zero_emqx_connection.execute!({}, {} as any)
      } catch (caught) {
        error = caught as Error
      }

      expect(error?.message).to.contain('editing a connection')
      expect(createCalls).to.have.length(0)
    })

    it('should not save a connection when provisioning fails', async () => {
      stubFetch(500, { error: 'server_error', message: 'try later' }, 'Internal Server Error')
      const tools = createConnectionTools(deps)

      let error: Error | undefined
      try {
        await tools.create_zero_emqx_connection.execute!({}, {} as any)
      } catch (caught) {
        error = caught as Error
      }

      expect(error?.message).to.contain('500')
      expect(createCalls).to.have.length(0)
    })
  })
})

describe('withTimeout', () => {
  it('rejects with the message when the promise takes too long', async () => {
    let error: Error | undefined
    try {
      await withTimeout(new Promise(() => undefined), 10, 'too slow')
    } catch (caught) {
      error = caught as Error
    }
    expect(error?.message).to.equal('too slow')
  })

  it('resolves with the value when the promise settles in time', async () => {
    expect(await withTimeout(Promise.resolve(1), 1000, 'too slow')).to.equal(1)
  })
})
