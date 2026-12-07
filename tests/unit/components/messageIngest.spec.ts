import { expect } from 'chai'
import { EventEmitter } from 'events'
import { Observable } from 'rxjs'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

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

describe('Desktop message ingest', () => {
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

  it('keeps the active and unread per-message info text identical to main', () => {
    const info: string[] = []
    const context = {
      ...contextFor(),
      curConnectionId: 'conn',
      activeTopic: '',
      msgType: 'received',
      record: { name: 'broker', host: 'localhost' },
      $log: {
        info: (line: string) => info.push(line),
        debug: () => {
          throw new Error('Logged at debug')
        },
      },
    }
    const message = { topic: 'test/topic', id: 'message', payload: 'reading' }
    methods.printMessageLog.call(context, 'conn', message)
    methods.printMessageLog.call(context, 'other', message)
    expect(info).to.deep.equal([
      'Message arrived for broker@localhost with topic: "test/topic". Message ID: "message", payload: "reading". MQTT.js onMessageArrived trigger',
      'Connection with ID: other has received a new, unread message',
    ])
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

  it('throttles each connection and error kind for five seconds while logging every error', () => {
    const toasts: string[] = []
    const errors: string[] = []
    const context = {
      ...contextFor(),
      $log: { error: (line: string) => errors.push(line) },
      $message: { error: (line: string) => toasts.push(line) },
    }
    const dateNow = Date.now
    let now = 10000
    Date.now = () => now
    try {
      for (let i = 0; i < 100; i++) methods.reportReceivedMessageError.call(context, 'schema', 'schema error', 'conn')
      methods.reportReceivedMessageError.call(context, 'function', 'Function Error: test', 'conn')
      methods.reportReceivedMessageError.call(context, 'schema', 'schema error', 'other')
      now += 4999
      methods.reportReceivedMessageError.call(context, 'schema', 'schema error', 'conn')
      expect(toasts).to.deep.equal(['schema error', 'Function Error: test', 'schema error'])
      now++
      methods.reportReceivedMessageError.call(context, 'schema', 'schema error', 'conn')
      expect(toasts).to.have.length(4)
      expect(errors).to.have.length(104)
    } finally {
      Date.now = dateNow
    }
  })

  it('uses the receiving connection id for schema and Function errors and preserves publish toasts', () => {
    const toasts: string[] = []
    const errors: string[] = []
    const context: any = {
      ...contextFor(),
      record: { id: 'active' },
      sendTimeId: null,
      scriptOption: { apply: 'all', schema: { type: 'javascript', script: '' } },
      $log: { error: (line: string) => errors.push(line) },
      $message: { error: (line: string) => toasts.push(line) },
    }
    methods.processReceivedMessage.call(context, 'topic', Buffer.from('bad'), { qos: 1 }, 5, 'background')
    expect(context.messageErrorToastAt.has('background:schema')).to.equal(true)
    context.scriptOption = { apply: 'all', function: { script: 'throw new Error("test")' } }
    methods.convertPayloadByFunction.call(context, 'value', 'received', undefined, 'background')
    expect(context.messageErrorToastAt.has('background:function')).to.equal(true)
    methods.convertPayloadByFunction.call(context, 'value', 'publish')
    methods.convertPayloadByFunction.call(context, 'value', 'publish')
    expect(toasts).to.have.length(4)
    expect(errors).to.have.length(2)
    expect(toasts[1]).to.equal('Function Error: Error: Error: test')
  })
})
