import { expect } from 'chai'
import { EventEmitter } from 'events'
import { MqttClient } from 'mqtt'
import { generate } from 'mqtt-packet'
import { Duplex } from 'stream'
import { Observable } from 'rxjs'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import { serializeProtobufToBuffer } from '@/utils/protobuf'

if (typeof document.queryCommandSupported !== 'function') (document as any).queryCommandSupported = () => false
const ConnectionsDetail = require('@/views/connections/ConnectionsDetail.vue').default
const methods = (ConnectionsDetail as any).options.methods

const contextFor = () => ({
  ...methods,
  record: { id: 'conn', mqttVersion: '5.0' },
  receivedMsgType: 'Plaintext',
  batchMaxItems: 100,
  batchMaxBytes: 65536,
  maxPayloadDisplaySize: 1000,
  batchStorageMode: 'full',
  decompressGzip: false,
  messageErrorToastAt: new Map<string, number>(),
  $message: { error: () => {} },
  $log: { info: () => {}, error: () => {}, isDebugEnabled: () => false },
  printMessageLog: () => {},
  renderMessage: () => {},
})

const errorContext = () => {
  const toasts: string[] = []
  const errors: string[] = []
  const context = {
    ...contextFor(),
    sendTimeId: null,
    scriptOption: {
      apply: 'all',
      schema: { type: 'javascript', script: '' },
      function: { script: 'throw new Error("test")' },
    },
    $log: { error: (line: string) => errors.push(line) },
    $message: { error: (line: string) => toasts.push(line) },
  }
  return { context, toasts, errors }
}

describe('Desktop message ingest', () => {
  it('renders and saves queued messages once when they arrive with the reconnect CONNACK', async () => {
    const saved: MessageModel[] = []
    const rendered: MessageModel[] = []
    const client = new MqttClient(
      () =>
        new Duplex({
          read() {},
          write(_chunk, _encoding, callback) {
            callback()
          },
        }),
      { clientId: 'session-test', clean: false, keepalive: 0, reconnectPeriod: 10 },
    )
    const context = {
      ...contextFor(),
      activeConnection: { conn: { client } },
      changeActiveConnection: () => {},
      saveMessage: (_: string, messages: MessageModel[]) => saved.push(...messages),
      renderMessage: (_: string, message: MessageModel) => rendered.push(message),
    }
    try {
      methods.onMessageArrived.call(context, client, 'conn')
      const connected = new Promise<void>((resolve) => client.once('connect', () => resolve()))
      client.stream.push(generate({ cmd: 'connack', returnCode: 0, sessionPresent: false }))
      await connected
      for (const messageId of [1, 2]) {
        const reconnect = new Promise<void>((resolve) => client.once('reconnect', () => resolve()))
        client.stream.destroy()
        await reconnect
        if (messageId === 2) methods.setClientsMessageListener.call(context)
        const received = new Promise<void>((resolve) => client.once('message', () => resolve()))
        client.stream.push(
          Buffer.concat([
            generate({ cmd: 'connack', returnCode: 0, sessionPresent: true }),
            generate({
              cmd: 'publish',
              topic: 'topic',
              payload: String(messageId),
              qos: 1,
              messageId,
              retain: false,
              dup: false,
            }),
          ]),
        )
        await received
        methods.setClientsMessageListener.call(context)
        expect(client.listenerCount('message')).to.equal(1)
      }
      expect(rendered.map((message) => message.payload)).to.deep.equal(['1', '2'])
      expect(saved).to.deep.equal(rendered)
      await client.endAsync(true)
      expect(client.listenerCount('message')).to.equal(0)
    } finally {
      if (!client.disconnected) await client.endAsync(true)
      tearDownMessagePipeline(client)
    }
  })

  it('skips a schema failure and continues saving later messages', async function () {
    this.timeout(5000)
    const saved: MessageModel[][] = []
    const errors: unknown[] = []
    const context: any = {
      ...contextFor(),
      scriptOption: { apply: 'received', schema: { type: 'javascript', script: '' } },
      saveMessage: (_: string, messages: MessageModel[]) => saved.push(messages),
    }
    const client: any = new EventEmitter()
    client.options = { protocolVersion: 5 }
    // Capture subscription errors without letting RxJS's async error reporter end the test process.
    const subscribe = Observable.prototype.subscribe
    Observable.prototype.subscribe = function (next: any, error?: any, complete?: any): any {
      return subscribe.call(this, next, error || ((err: unknown) => errors.push(err)), complete)
    }
    try {
      methods.onMessageArrived.call(context, client, 'conn')
    } finally {
      Observable.prototype.subscribe = subscribe
    }
    try {
      const packet = { qos: 1, retain: false, properties: {} }
      client.emit('message', 'topic', Buffer.from('bad'), packet)
      context.scriptOption = undefined
      client.emit('message', 'topic', Buffer.from('first good'), packet)
      await new Promise((resolve) => setTimeout(resolve, 1050))
      client.emit('message', 'topic', Buffer.from('later good'), packet)
      await new Promise((resolve) => setTimeout(resolve, 1000))
      expect(errors).to.deep.equal([])
      expect(saved.flat().map((message) => message.payload)).to.deep.equal(['first good', 'later good'])
    } finally {
      tearDownMessagePipeline(client)
    }
  })

  it('handles non-JSON function output with a Protobuf schema in Plaintext mode and persists both valid messages', async function () {
    this.timeout(5000)
    const proto = 'syntax = "proto3"; message Sensor { string name = 1; int32 value = 2; }'
    const saved: MessageModel[][] = []
    const rendered: MessageModel[] = []
    const streamErrors: unknown[] = []
    const logErrors: string[] = []
    const toasts: string[] = []
    const context: any = {
      ...contextFor(),
      sendTimeId: null,
      receivedMsgType: 'Plaintext',
      scriptOption: {
        apply: 'received',
        schema: { type: 'protobuf', script: proto },
        config: { name: 'Sensor' },
        function: {
          script: 'execute(v => (JSON.parse(v).name === "bad" ? "not-json" : v))',
        },
      },
      $log: { info: () => {}, error: (line: string) => logErrors.push(line), isDebugEnabled: () => false },
      $message: { error: (line: string) => toasts.push(line) },
      renderMessage: (_: string, message: MessageModel | MessageModel[]) => {
        rendered.push(...(Array.isArray(message) ? message : [message]))
      },
      saveMessage: (_: string, messages: MessageModel[]) => saved.push(messages),
    }
    const client: any = new EventEmitter()
    client.options = { protocolVersion: 5 }
    const subscribe = Observable.prototype.subscribe
    Observable.prototype.subscribe = function (next: any, error?: any, complete?: any): any {
      return subscribe.call(this, next, error || ((err: unknown) => streamErrors.push(err)), complete)
    }
    try {
      methods.onMessageArrived.call(context, client, 'conn')
    } finally {
      Observable.prototype.subscribe = subscribe
    }
    try {
      const packet = { qos: 1, retain: false, properties: {} }
      const encode = (name: string, value: number) =>
        serializeProtobufToBuffer(JSON.stringify({ name, value }), proto, 'Sensor')
      client.emit('message', 'topic', encode('first', 1), packet)
      client.emit('message', 'topic', encode('bad', 2), packet)
      client.emit('message', 'topic', encode('third', 3), packet)
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect(streamErrors).to.deep.equal([])
      expect(rendered.map((m) => m.payload)).to.have.length(2)
      expect(rendered[0].payload).to.include('name: "first"')
      expect(rendered[1].payload).to.include('name: "third"')
      expect(saved.flat().map((m) => m.payload)).to.deep.equal(rendered.map((m) => m.payload))
      expect(logErrors).to.have.length(1)
      expect(toasts).to.have.length(1)
    } finally {
      tearDownMessagePipeline(client)
    }
  })

  describe('while no connection page is mounted', () => {
    const connect = (reconnectPeriod: number) => {
      const saved: string[] = []
      const context: any = {
        ...contextFor(),
        setConnecting: () => {},
        saveMessage: (_: string, messages: MessageModel[]) => saved.push(...messages.map(({ payload }) => payload)),
      }
      const client: any = new EventEmitter()
      client.options = { protocolVersion: 5, reconnectPeriod }
      methods.onMessageArrived.call(context, client, 'conn')
      const receive = (payload: string) => client.emit('message', 'topic', Buffer.from(payload), { qos: 1 })
      return { client, receive, saved }
    }

    it('keeps saving messages after MQTT.js reconnects', async function () {
      this.timeout(5000)
      const { client, receive, saved } = connect(4000)
      try {
        receive('before')
        client.emit('close')
        receive('after')
        await new Promise((resolve) => setTimeout(resolve, 1050))
        expect(saved).to.deep.equal(['before', 'after'])
      } finally {
        tearDownMessagePipeline(client)
      }
    })

    it('hands a reconnecting client over to the page that opens', () => {
      const { client, receive, saved } = connect(4000)
      const savedByPage: string[] = []
      const page: any = {
        ...contextFor(),
        setConnecting: () => {},
        changeActiveConnection: () => {},
        activeConnection: { conn: { client } },
        saveMessage: (_: string, messages: MessageModel[]) =>
          savedByPage.push(...messages.map(({ payload }) => payload)),
      }
      client.emit('close')
      Object.assign(client, { connected: false, reconnecting: true, disconnecting: false })
      methods.setClientsMessageListener.call(page)
      receive('after')
      client.disconnecting = true
      methods.setClientsMessageListener.call(page)
      receive('stopped')
      expect(savedByPage).to.deep.equal(['after'])
      expect(saved).to.deep.equal([])
    })

    it('saves buffered messages and stops when the client will not reconnect', () => {
      const closed = connect(0)
      closed.receive('before')
      closed.client.emit('close')
      closed.receive('after')
      expect(closed.saved).to.deep.equal(['before'])

      const ended = connect(4000)
      ended.receive('before')
      ended.client.emit('close')
      ended.client.emit('end')
      ended.receive('after')
      expect(ended.saved).to.deep.equal(['before'])
    })
  })

  it('does no packet serialization when debug is disabled', () => {
    const context = contextFor()
    const stringify = JSON.stringify
    let calls = 0
    JSON.stringify = ((...args: any[]) => {
      calls++
      return (stringify as any)(...args)
    }) as typeof JSON.stringify
    try {
      methods.onPacketSent.call(context, { payload: Buffer.from('packet') }, 'broker')
      methods.onPacketReceived.call(context, { payload: Buffer.from('packet') }, { name: 'broker', id: 'conn' })
      expect(calls).to.equal(0)
    } finally {
      JSON.stringify = stringify
    }
  })

  it('keeps per-message info below the threshold, summaries in buffer mode, and restores info on exit', async function () {
    this.timeout(6000)
    const info: string[] = []
    const context: any = {
      ...contextFor(),
      curConnectionId: 'conn0',
      activeTopic: '',
      msgType: 'received',
      record: { name: 'broker', host: 'localhost' },
      $log: {
        info: (line: string) => info.push(line),
        debug: () => {
          throw new Error('Logged at debug')
        },
      },
      printMessageLog: methods.printMessageLog,
      saveMessage: () => {},
      processReceivedMessage: (topic: string, payload: Buffer) => ({
        id: 'message',
        topic,
        payload: payload.toString(),
        qos: 1,
      }),
    }
    const clients: any[] = [new EventEmitter(), new EventEmitter()]
    const activeLine =
      'Message arrived for broker@localhost with topic: "a". Message ID: "message", payload: "hello". MQTT.js onMessageArrived trigger'
    const unreadLine = 'Connection with ID: conn1 has received a new, unread message'
    try {
      clients.forEach((client, i) => methods.onMessageArrived.call(context, client, `conn${i}`))
      for (let i = 0; i < 31; i++) clients[0].emit('message', 'a', Buffer.from('hello'), {})
      clients[1].emit('message', 'a', Buffer.from('hello'), {})
      expect(info).to.deep.equal([...Array(31).fill(activeLine), unreadLine])
      await new Promise((resolve) => setTimeout(resolve, 1050))
      expect(info).to.deep.equal([...Array(31).fill(activeLine), unreadLine, 'Message buffer mode enabled (> 30/s)'])
      info.length = 0

      for (let i = 0; i < 31; i++) {
        const [topic, payload] = [
          ['a', 'hello'],
          ['b', '你'],
          ['a', '!'],
        ][i % 3]
        clients[0].emit('message', topic, Buffer.from(payload), {})
      }
      clients[1].emit('message', 'a', Buffer.from('hello'), {})
      expect(info).to.deep.equal([unreadLine])
      await new Promise((resolve) => setTimeout(resolve, 1050))
      expect(info).to.deep.equal([
        unreadLine,
        'Connection with ID: conn0 received messages: count=31, topics=2, bytes=95',
      ])
      info.length = 0

      clients[0].emit('message', 'a', Buffer.from('hello'), {})
      expect(info).to.deep.equal([])
      await new Promise((resolve) => setTimeout(resolve, 1050))
      expect(info).to.deep.equal(['Connection with ID: conn0 received messages: count=1, topics=1, bytes=5'])
      info.length = 0
      clients[0].emit('message', 'a', Buffer.from('hello'), {})
      expect(info).to.deep.equal([activeLine])
    } finally {
      clients.forEach(tearDownMessagePipeline)
    }
  })

  it('throttles each received error kind for five seconds while logging every error', () => {
    const { context, toasts, errors } = errorContext()
    const receiveSchemaError = () =>
      methods.processReceivedMessage.call(context, 'topic', Buffer.from('bad'), { qos: 1 })
    const dateNow = Date.now
    let now = 10000
    Date.now = () => now
    try {
      for (let i = 0; i < 100; i++) receiveSchemaError()
      methods.convertPayloadByFunction.call(context, 'value', 'received')
      now += 4999
      receiveSchemaError()
      expect(toasts).to.have.length(2)
      expect(toasts[1]).to.equal('Function Error: Error: Error: test')
      now++
      receiveSchemaError()
      expect(toasts).to.have.length(3)
      expect(errors).to.have.length(103)
    } finally {
      Date.now = dateNow
    }
  })

  it('shows one toast when two connections receive the same kind of error', () => {
    const { context, toasts, errors } = errorContext()
    const clients: any[] = [new EventEmitter(), new EventEmitter()]
    try {
      clients.forEach((client, i) => {
        methods.onMessageArrived.call(context, client, `conn${i}`)
        client.emit('message', 'topic', Buffer.from('bad'), { qos: 1 })
      })
      expect(toasts).to.have.length(1)
      expect(errors).to.have.length(2)
    } finally {
      clients.forEach(tearDownMessagePipeline)
    }
  })

  for (const [kind, convert] of [
    ['schema', methods.convertPayloadBySchema],
    ['Function', methods.convertPayloadByFunction],
  ] as const) {
    it(`shows every ${kind} error toast when publishing`, () => {
      const { context, toasts, errors } = errorContext()
      convert.call(context, 'value', 'received')
      convert.call(context, 'value', 'publish')
      convert.call(context, 'value', 'publish')
      expect(toasts).to.have.length(3)
      expect(errors).to.have.length(1)
    })
  }
})
