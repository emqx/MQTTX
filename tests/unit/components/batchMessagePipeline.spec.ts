import { expect } from 'chai'
import { EventEmitter } from 'events'
import { encodeBatchPayload, decodeBatch } from '@/utils/batchPublishing'
import { getBatchNegotiationStatus } from '@/utils/batchPayload'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'
import store from '@/store'
import time from '@/utils/time'

if (typeof document.queryCommandSupported !== 'function') (document as any).queryCommandSupported = () => false
const ConnectionsDetail = require('@/views/connections/ConnectionsDetail.vue').default
const methods = (ConnectionsDetail as any).options.methods
const packet = (items = [Buffer.from('first'), Buffer.from('second')]) => ({
  topic: 'demo',
  payload: encodeBatchPayload(items),
  qos: 1,
  retain: false,
  properties: { userProperties: { 'batch-format': 'v1', 'batch-size': String(items.length) } },
})
const receiveContext = () => {
  const context: any = {
    ...methods,
    record: { mqttVersion: '5.0' },
    receivedMsgType: 'Plaintext',
    batchMaxItems: 100,
    batchMaxBytes: 65536,
    maxPayloadDisplaySize: 7,
    batchStorageMode: 'full',
    decompressGzip: true,
    scriptOption: { apply: 'all', function: {}, schema: {} },
    convertPayloadBySchema: () => {
      throw new Error('Batch ran Schema')
    },
    convertPayloadByFunction: () => {
      throw new Error('Batch ran a script')
    },
  }
  context.processReceivedMessage = methods.processReceivedMessage.bind(context)
  return context
}

const publishContext = (overrides: Record<string, any> = {}): any => ({
  ...methods,
  curConnectionId: 'c1',
  record: { id: 'c1', mqttVersion: '5.0' },
  get activeConnection() {
    return { [this.record.id]: { client: this.client } }
  },
  clientConnected: true,
  batchPublishEnabled: true,
  batchMaxItems: 100,
  batchMaxBytes: 65536,
  insertHistory: async () => undefined,
  notifyMsgWithAgent: () => undefined,
  $t: (key: string) => key,
  $message: { warning: () => undefined },
  $log: { error: () => undefined },
  ...overrides,
})

describe('Desktop batch message pipeline', () => {
  let stackTraceLimit: number

  before(() => {
    stackTraceLimit = Error.stackTraceLimit
    // Formatting stacks through the test bundle's source map takes ~600 ms.
    Error.stackTraceLimit = 0
  })

  after(() => {
    Error.stackTraceLimit = stackTraceLimit
  })

  it('stores each received Batch once without running Schema, scripts or gzip', () => {
    const context = receiveContext()
    const incoming = packet([Buffer.from(' A '), Buffer.alloc(0), Buffer.from([255])])
    const message = context.processReceivedMessage(incoming.topic, incoming.payload, incoming)
    expect(JSON.parse(message.payload)).to.deep.equal([' A ', '', { b64: '/w==' }])
    expect(JSON.parse(message.meta)).to.deep.equal({
      batch: { carrier: 'property', logicalTopic: 'demo', count: 3 },
      payloadBytes: 7,
      msgType: 'Plaintext',
    })
    context.receivedMsgType = 'Hex'
    expect(
      JSON.parse(context.processReceivedMessage(incoming.topic, incoming.payload, incoming).payload),
    ).to.deep.equal(['2041 20', '', 'ff'])
  })

  it('uses only the VBI decoder for both carriers and delivers no items on malformed input', () => {
    const context = receiveContext()
    for (const [version, topic] of [
      [5, 'demo'],
      [4, '$batch/2/demo'],
    ] as const) {
      const incoming = { ...packet(), topic, properties: version === 5 ? packet().properties : undefined }
      const receive = (hex: string) => context.processReceivedMessage(topic, Buffer.from(hex, 'hex'), incoming, version)
      expect(JSON.parse(receive('014100').payload)).to.deep.equal(['A', ''])
      const malformed = receive('01418000')
      expect(JSON.parse(malformed.meta).batch.error).to.equal('INVALID_ITEM_LENGTH')
      expect(malformed.payload).to.equal('014180')
      expect(JSON.parse(receive('0001410000').meta).batch.error).to.equal('BATCH_COUNT_MISMATCH')
    }
  })

  it('checks the $batch topic first with the receiving client version', () => {
    const context = receiveContext()
    const incoming = { ...packet(), topic: '$batch/2/demo', properties: undefined }
    const message = context.processReceivedMessage(incoming.topic, incoming.payload, incoming, 4)
    expect(JSON.parse(message.meta).batch).to.deep.equal({ carrier: 'topic', logicalTopic: 'demo', count: 2 })
    const conflict = { ...incoming, properties: packet().properties }
    expect(
      JSON.parse(context.processReceivedMessage(conflict.topic, conflict.payload, conflict, 5).meta).batch.error,
    ).to.equal('INVALID_BATCH_METADATA')
  })

  it('rejects a summary if an unsaved item is malformed', () => {
    const context = receiveContext()
    context.batchStorageMode = 'summary'
    const incoming = packet(Array.from({ length: 21 }, () => Buffer.from('x'.repeat(40))))
    const good = context.processReceivedMessage(incoming.topic, incoming.payload, incoming)
    expect(JSON.parse(good.payload)).to.have.length(20)
    expect(JSON.parse(good.payload)[0]).to.equal('x'.repeat(32) + '…')
    expect(JSON.parse(good.meta).batch).to.deep.equal({
      carrier: 'property',
      logicalTopic: 'demo',
      count: 21,
      summary: true,
    })
    incoming.payload = incoming.payload.subarray(0, incoming.payload.length - 1)
    const bad = context.processReceivedMessage(incoming.topic, incoming.payload, incoming)
    expect(JSON.parse(bad.meta).batch).to.deep.equal({
      carrier: 'property',
      logicalTopic: 'demo',
      count: 21,
      error: 'TRUNCATED_ITEM',
    })
    expect(bad.payload).to.equal(incoming.payload.subarray(0, 3).toString('hex'))
  })

  it('saves a bounded hex preview when Batch exceeds a limit', () => {
    const context = receiveContext()
    context.batchMaxItems = 1
    const incoming = packet()
    const message = context.processReceivedMessage(incoming.topic, incoming.payload, incoming)
    expect(JSON.parse(message.meta).batch.error).to.equal('BATCH_LIMIT_EXCEEDED')
    expect(message.payload).to.equal('056669')
  })
  it('records when a received item is saved as text after conversion fails', () => {
    const context = receiveContext()
    context.receivedMsgType = 'JSON'
    const incoming = packet([Buffer.from('not JSON')])
    const message = context.processReceivedMessage(incoming.topic, incoming.payload, incoming)
    expect(JSON.parse(message.payload)).to.deep.equal(['not JSON'])
    expect(JSON.parse(message.meta).batchConversionFallback).to.equal(true)
  })

  it('buffers one row per PUBLISH and preserves ignoreQoS0Message', async () => {
    const context = receiveContext()
    const client: any = new EventEmitter()
    client.options = { protocolVersion: 5 }
    const saved: MessageModel[][] = []
    const rendered: MessageModel[] = []
    context.saveMessage = (_: string, messages: MessageModel[]) => saved.push(messages)
    context.printMessageLog = () => undefined
    context.renderMessage = (_: string, message: MessageModel) => rendered.push(message)
    context.$log = { info: () => undefined }
    const original = store.getters.ignoreQoS0Message
    store.getters.ignoreQoS0Message = true
    try {
      methods.onMessageArrived.call(context, client, 'c1')
      const incoming = packet()
      client.emit('message', incoming.topic, incoming.payload, { ...incoming, qos: 0 })
      client.emit('message', incoming.topic, incoming.payload, incoming)
      await new Promise((resolve) => setTimeout(resolve, 1100))
      expect(saved).to.have.length(1)
      expect(saved[0]).to.have.length(1)
      expect(JSON.parse(saved[0][0].payload)).to.deep.equal(['first', 'second'])
      expect(rendered).to.have.length(2)
    } finally {
      tearDownMessagePipeline(client)
      store.getters.ignoreQoS0Message = original
    }
  })

  it('saves ordinary publish history before converting the payload', async () => {
    const events: string[] = []
    const history: any[] = []
    let releaseHistory!: () => void
    const context = publishContext({
      record: { id: 'c1' },
      insertHistory: (...args: any[]) => {
        events.push('history')
        history.push(args)
        return new Promise<void>((resolve) => {
          releaseHistory = resolve
        })
      },
      convertPayloadByFunction: (value: string) => {
        events.push('script')
        return value + ' converted'
      },
      handlePayloadBySchemaOrType: (value: string) => {
        events.push('conversion')
        expect(value).to.equal('raw converted')
        return undefined
      },
      client: {
        publish: () => {
          throw new Error('Published an invalid payload')
        },
      },
    })
    const result: Error[] = []
    const pending = methods.publishMessage.call(
      context,
      { topic: 'ordinary', payload: 'raw', qos: 1, retain: false, batch: false },
      'JSON',
      undefined,
      (error: Error) => result.push(error),
    )
    expect(events).to.deep.equal(['history'])
    releaseHistory()
    expect(await pending).to.equal(false)
    expect(events).to.deep.equal(['history', 'script', 'conversion'])
    expect(history[0][0]).to.deep.equal({ payload: 'raw', payloadType: 'JSON', connectionId: 'c1' })
    expect(history[0][1]).to.deep.equal({ topic: 'ordinary', qos: 1, retain: false, batch: false, connectionId: 'c1' })
    expect(result[0].message).to.equal('The payload could not be converted to JSON')
  })

  it('stops a queued Batch when Batch publishing is disabled', async () => {
    let stopped = false
    let shown = ''
    const context = publishContext({
      batchPublishEnabled: false,
      sendTimeId: 1,
      clearTimedSend: () => {
        stopped = true
      },
      notifyMsgWithAgent: (message: string) => (shown = message),
      client: {
        publish: () => {
          throw new Error('Published Batch while disabled')
        },
      },
    })
    expect(
      await methods.publishMessage.call(
        context,
        { topic: 'demo', payload: 'one\ntwo', qos: 1, retain: false, batch: true },
        'Plaintext',
        ...[undefined, undefined, undefined, undefined],
        { id: 1 },
      ),
    ).to.equal(false)
    expect(stopped).to.equal(true)
    expect(shown).to.include('connections.batchPublishingDisabled')
  })

  it('rechecks the connection and negotiation after saving batch history', async () => {
    const sent: Buffer[] = []
    const errors: string[] = []
    const context = publishContext({
      handleErrorOnPublish: (error: Error) => errors.push(error.message),
      client: { options: { protocolVersion: 5 }, publish: (_: string, payload: Buffer) => sent.push(payload) },
    })
    const publish = () =>
      methods.publishMessage.call(
        context,
        { topic: 'demo', payload: 'A\n\n', qos: 1, retain: false, batch: true },
        'Plaintext',
      )
    const pending = publish()
    context.clientConnected = false
    expect(await pending).to.equal(false)
    context.clientConnected = true
    context.batchNegotiationRejected = true
    expect(await publish()).to.equal(false)
    expect(errors).to.deep.equal(['connections.notConnect', 'connections.batchNegotiationRejected'])
    expect(sent).to.have.length(0)
    context.batchNegotiationRejected = false
    expect(await publish()).to.equal(true)
    expect(sent[0].toString('hex')).to.equal('014100')
  })

  it('saves Batch history before reporting a validation error', async () => {
    const errors: string[] = []
    const events: string[] = []
    const context = publishContext({
      insertHistory: async (_: any, header: any) => {
        expect(header.batch).to.equal(true)
        events.push('history')
      },
      handleErrorOnPublish: (error: Error) => {
        events.push('error')
        errors.push(error.message)
      },
      $t: (key: string, values: any) => `${key} ${JSON.stringify(values)}`,
      client: {
        publish: () => {
          throw new Error('Published an invalid batch')
        },
      },
    })
    expect(
      await methods.publishMessage.call(
        context,
        { topic: 'demo', payload: '\n'.repeat(120), qos: 1, retain: false, batch: true },
        'Plaintext',
      ),
    ).to.equal(false)
    expect(events).to.deep.equal(['history', 'error'])
    expect(errors).to.deep.equal(['connections.batchItemsLimit {"count":120,"max":100}'])
  })

  for (const [batch, qos, echoFirst] of [
    [false, 0, false],
    [false, 1, true],
    [false, 2, true],
    [false, 2, false],
    [true, 0, false],
    [true, 1, true],
  ] as const) {
    const label = `${batch ? 'Batch' : 'ordinary'} QoS ${qos}`
    it(`uses publish start for ${label} when the echo arrives ${echoFirst ? 'before' : 'after'} success`, async () => {
      const saved: MessageModel[] = []
      const list: MessageModel[] = []
      const start = '2026-01-01 00:00:00:475'
      const message = { id: 'z', topic: 'demo', payload: 'first\nsecond', properties: {}, retain: false, qos, batch }
      let complete!: (error?: Error) => void
      const context = publishContext({
        client: {
          publish: (_topic: string, _payload: unknown, _options: unknown, done: typeof complete) => {
            complete = done
          },
        },
        msgType: 'all',
        searchParams: { topic: '', payload: '' },
        recordMsgs: { list },
        convertPayloadByFunction: (payload: string) => payload,
        handlePayloadBySchemaOrType: (payload: string) => payload,
        receivedMsgType: 'Plaintext',
        convertPayloadBySchema: (payload: Buffer) => payload,
        updateMeta: () => undefined,
        updateMetaMsgType: () => undefined,
        logSuccessfulPublish: () => undefined,
        saveMessage: (_id: string, rows: MessageModel[]) => saved.push(...rows),
        renderMessage: (_id: string, row: MessageModel) => context.batchUpdateMsgs([row]),
      })
      const original = time.getNowDate
      try {
        time.getNowDate = () => start
        const receive = (topic: string) => {
          const echo = batch && topic === message.topic ? packet() : { payload: Buffer.from('copy'), retain: false }
          const row = context.processReceivedMessage(topic, echo.payload, { ...echo, qos })
          if (batch && topic === message.topic) expect(JSON.parse(row.meta).batch.count).to.equal(2)
          context.batchUpdateMsgs([row])
        }
        receive('unrelated')
        await context.publishMessage(message, 'Plaintext')
        if (echoFirst) receive('demo')
        expect(saved).to.be.empty
        expect(context.recordMsgs.list).to.have.length(echoFirst ? 2 : 1)
        time.getNowDate = () => '2026-01-01 00:00:00:479'
        complete()
        if (!echoFirst) receive('demo')
        expect(saved).to.have.length(1)
        expect(saved[0]).to.include({ createAt: start, out: true })
        expect(context.recordMsgs.list.map((row: MessageModel) => [row.topic, row.out])).to.deep.equal([
          ['unrelated', false],
          ['demo', true],
          ['demo', false],
        ])
      } finally {
        time.getNowDate = original
      }
    })
  }

  it('reports a failed publish without storing or rendering a sent message', async () => {
    const error = new Error('Publish failed')
    const events: (Error | string | undefined)[] = []
    const context = publishContext({
      client: {
        publish: (_topic: string, _payload: unknown, _options: unknown, done: (err?: Error) => void) => {
          done(error)
          done()
        },
      },
      handleErrorOnPublish: (err: Error) => events.push(err),
      saveMessage: () => events.push('saved'),
      renderMessage: () => events.push('rendered'),
    })
    await context.publishMessage(
      { topic: 'demo', payload: '', qos: 1, properties: {} },
      'Plaintext',
      undefined,
      (err?: Error) => events.push(err),
    )
    expect(events).to.deep.equal([error, error])
  })

  describe('publishing for the Agent', () => {
    type Done = (error?: Error) => void
    const draft = (overrides = {}) =>
      ({ topic: 'demo', payload: 'one', qos: 1, retain: false, properties: {}, ...overrides } as PublishDraft)
    let sent: Array<{ client: string; payload: string; done: Done }>
    let saved: string[]
    let rendered: string[]
    let context: any
    let view: any

    const client = (name: string) => ({
      options: { protocolVersion: 5 },
      publish: (_topic: string, payload: string, _options: unknown, done: Done) =>
        sent.push({ client: name, payload: String(payload), done }),
    })
    /** The client that a connection gets when it connects */
    const connectWith = (id: string, connected: object) => {
      context.client = connected
      context.activeConnection[id] = { client: connected }
    }
    // What the page does when the route changes to another connection
    const open = (id: string) => {
      context.stopTimedSend()
      Object.assign(context, { curConnectionId: id, record: { id, mqttVersion: '5.0' } })
      connectWith(id, client(id))
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    const outcome = (pending: Promise<unknown>) =>
      pending.then(
        () => 'ok',
        (error: Error) => error.message,
      )

    /** Starts timed publishing; the broker accepts the first message */
    const startTimed = async (overrides = {}) => {
      const started = view.startTimedPublish(draft(overrides), 'Plaintext', 60)
      await settle()
      sent[sent.length - 1].done()
      await started
    }

    beforeEach(() => {
      sent = []
      saved = []
      rendered = []
      context = publishContext({
        activeConnection: {},
        sendTimeId: null,
        timedStartId: 0,
        $refs: { timedMessage: {} },
        $tc: (key: string) => key,
        $message: { warning: () => undefined, success: () => undefined },
        $log: { error: () => undefined, info: () => undefined },
        convertPayloadByFunction: (payload: string) => payload,
        handlePayloadBySchemaOrType: (payload: string) => (payload === 'invalid' ? undefined : payload),
        updateMeta: () => undefined,
        saveMessage: async (id: string) => void saved.push(id),
        renderMessage: (id: string) => rendered.push(id),
      })
      connectWith('c1', client('c1'))
      view = context.createConnectionView()
    })

    afterEach(() => context.stopTimedSend())

    it('does not send to a connection that was opened while the history was saved', async () => {
      context.insertHistory = async () => open('c2')
      expect(await outcome(view.publish(draft(), 'Plaintext'))).to.equal('connections.publishConnectionChanged')
      expect(sent).to.deep.equal([])
    })

    it('does not send through the client of a connection that was open in between', async () => {
      // The route is back on c1, but the page still loads its record and client
      context.insertHistory = async () => (open('c2'), void (context.curConnectionId = 'c1'))
      for (const overrides of [{}, { batch: true }]) {
        open('c1')
        const result = await outcome(view.publish(draft(overrides), 'Plaintext'))
        expect(result).to.equal('connections.publishConnectionChanged')
      }
      expect(sent).to.deep.equal([])
    })

    it('does not send through the client of another connection when the page shows its own record again', async () => {
      // A refresh of c1 that finished late: the route and the record are c1, the client is still the one of c2
      context.insertHistory = async () => {
        const { record } = context
        open('c2')
        Object.assign(context, { curConnectionId: 'c1', record })
      }
      for (const overrides of [{}, { batch: true }]) {
        open('c1')
        const result = await Promise.race([
          outcome(view.publish(draft(overrides), 'Plaintext')),
          settle().then(() => 'pending'),
        ])
        expect(sent.map((item) => item.client)).to.deep.equal([])
        expect(result).to.equal('connections.publishConnectionChanged')
      }
    })

    it('sends through the new client when the connection reconnected while the history was saved', async () => {
      context.insertHistory = async () => connectWith('c1', client('reconnected'))
      const pending = view.publish(draft(), 'Plaintext')
      await settle()
      expect(sent.map((item) => item.client)).to.deep.equal(['reconnected'])
      sent[0].done()
      await pending
    })

    it('encodes a batch for the version of the open connection, not for a saved one that needs a reconnect', async () => {
      const topics: string[] = []
      connectWith('c1', {
        options: { protocolVersion: 4 },
        publish: (topic: string, _payload: Buffer, _options: unknown, done: Done) => (topics.push(topic), done()),
      })
      const stored: MessageModel[] = []
      context.saveMessage = async (_id: string, messages: MessageModel[]) => void stored.push(...messages)
      expect(context.record.mqttVersion).to.equal('5.0')
      await view.publish(draft({ batch: true, payload: 'one\ntwo' }), 'Plaintext')
      expect(topics).to.deep.equal(['$batch/2/demo'])
      expect(stored[0].properties).to.equal(undefined)
    })

    it('stores a message without properties on an MQTT 5.0 connection that has another version saved', async () => {
      context.record.mqttVersion = '3.1.1'
      const pending = view.publish(draft({ properties: undefined }), 'Plaintext')
      await settle()
      sent[0].done()
      await Promise.race([pending, settle()])
      expect(saved).to.deep.equal(['c1'])
      expect(rendered).to.deep.equal(['c1'])
    })

    it('sends nothing when the reply is stopped while a message saves its history', async () => {
      for (const overrides of [{}, { batch: true }]) {
        const reply = new AbortController()
        context.insertHistory = async () => reply.abort()
        const result = await Promise.race([
          outcome(view.publish(draft(overrides), 'Plaintext', reply.signal)),
          settle().then(() => 'pending'),
        ])
        expect(sent).to.deep.equal([])
        expect(result).to.include('Nothing was published')
      }
    })

    it('asks the Agent about the connection on which a publish failed', async () => {
      const asked: any[] = []
      let notification: any
      Object.assign(context, {
        enableAgent: true,
        notifyMsgWithAgent: methods.notifyMsgWithAgent,
        askAgent: (_text: string, connection: any) => asked.push(connection.id),
        $createElement: (_tag: string, options: any) => options,
        $notify: (options: any) => ((notification = options), { close: () => undefined }),
      })
      const pending = outcome(view.publish(draft(), 'Plaintext'))
      await settle()
      open('c2')
      sent[0].done(new Error('Not authorized'))
      await pending
      notification.message.on.click()
      expect(asked).to.deep.equal(['c1'])
    })

    it('stores an acknowledged message with the connection it was sent on', async () => {
      const pending = view.publish(draft(), 'Plaintext')
      await settle()
      open('c2')
      sent[0].done()
      await pending
      expect(saved).to.deep.equal(['c1'])
      expect(rendered).to.deep.equal([])
    })

    it('stores the script and schema that converted the message', async () => {
      const metas: string[] = []
      const script = (name: string) => ({ apply: 'publish', function: { name }, schema: { name: `${name}.proto` } })
      Object.assign(context, {
        updateMeta: methods.updateMeta,
        saveMessage: async (_id: string, [message]: MessageModel[]) => void metas.push(message.meta!),
        scriptOption: script('old'),
      })
      const pending = view.publish(draft(), 'Plaintext')
      await settle()
      context.scriptOption = script('new')
      sent[0].done()
      await pending
      expect(JSON.parse(metas[0])).to.deep.equal({ functionName: 'old', schemaName: 'old.proto' })
    })

    it('starts timed publishing only after the first message is accepted', async () => {
      const result = outcome(view.startTimedPublish(draft(), 'Plaintext', 60))
      await settle()
      sent[0].done(new Error('Not authorized'))
      expect(await result).to.equal('Not authorized')
      expect(view.isTimedPublishing()).to.equal(false)

      await startTimed()
      expect(view.isTimedPublishing()).to.equal(true)
    })

    for (const [reason, interrupt] of [
      ['stopped', () => view.stopTimedPublish()],
      ['left for another connection', () => open('c2')],
      ['replaced by a newer one', () => startTimed({ payload: 'newer' })],
      ['stopped together with the reply', (reply) => reply.abort()],
    ] as [string, (reply: AbortController) => unknown][]) {
      it(`does not start timed publishing that was ${reason} before its first acknowledgement`, async () => {
        const reply = new AbortController()
        const pending = outcome(view.startTimedPublish(draft(), 'Plaintext', 60, reply.signal))
        await settle()
        await interrupt(reply)
        const timer = context.sendTimeId
        sent[0].done()
        expect(await pending).to.include('timed publishing did not start')
        expect(context.sendTimeId).to.equal(timer)
      })
    }

    for (const [reason, interrupt] of [
      ['stopped', () => view.stopTimedPublish()],
      ['stopped together with the reply', (reply) => reply.abort()],
    ] as [string, (reply: AbortController) => unknown][]) {
      it(`sends nothing when timed publishing is ${reason} while the first message saves its history`, async () => {
        const reply = new AbortController()
        context.insertHistory = async () => void interrupt(reply)
        const result = await Promise.race([
          outcome(view.startTimedPublish(draft(), 'Plaintext', 60, reply.signal)),
          settle().then(() => 'pending'),
        ])
        expect(sent).to.deep.equal([])
        expect(result).to.include('Nothing was published')
        expect(view.isTimedPublishing()).to.equal(false)
      })
    }

    it('gives a publish script index 1 for the first timed message and keeps the running count', async () => {
      context.convertPayloadByFunction = methods.convertPayloadByFunction
      context.scriptOption = {
        apply: 'publish',
        function: { script: "execute((value, type, index) => 'item-' + index)" },
      }
      await startTimed()
      context.sendTimedMessageCount = 5

      const rejected = outcome(view.startTimedPublish(draft(), 'Plaintext', 60))
      await settle()
      sent[1].done(new Error('Not authorized'))
      await rejected
      expect(sent.map(({ payload }) => payload)).to.deep.equal(['item-1', 'item-1'])
      expect(context.sendTimedMessageCount).to.equal(5)
    })

    it('keeps the running timed publish when another message is rejected', async () => {
      await startTimed()
      const timer = context.sendTimeId

      const tooMany = draft({ batch: true, payload: '1\n'.repeat(120) })
      expect(await outcome(view.startTimedPublish(draft({ payload: 'invalid' }), 'JSON', 5))).to.not.equal('ok')
      expect(await outcome(view.startTimedPublish(tooMany, 'Plaintext', 5))).to.not.equal('ok')
      expect(await outcome(view.publish(tooMany, 'Plaintext'))).to.not.equal('ok')
      expect(context.sendTimeId).to.equal(timer).and.not.equal(null)
    })

    describe('with a timer that is due', () => {
      const originalInterval = window.setInterval
      let tick!: () => void

      beforeEach(() => {
        window.setInterval = ((callback: () => void, ms: number) =>
          originalInterval.call(window, (tick = callback), ms)) as any
      })

      afterEach(() => (window.setInterval = originalInterval))

      it('stops only the old timer when its message fails while a new one waits', async () => {
        await startTimed()
        const pending = outcome(view.startTimedPublish(draft(), 'Plaintext', 60))
        tick()
        await settle()
        sent[2].done(new Error('Not authorized'))
        expect(view.isTimedPublishing()).to.equal(false)
        sent[1].done()
        expect(await pending).to.equal('ok')
        expect(view.isTimedPublishing()).to.equal(true)
      })

      for (const [reason, interrupt] of [
        ['stopped', () => view.stopTimedPublish()],
        ['replaced', () => startTimed({ payload: 'newer' })],
      ] as [string, () => unknown][]) {
        it(`does not send a repeat that still saves its history when the timer is ${reason}`, async () => {
          await startTimed({ payload: 'repeat' })
          const saveHistory = context.insertHistory
          let release!: () => void
          context.insertHistory = () => new Promise<void>((resolve) => (release = resolve))
          tick()
          context.insertHistory = saveHistory
          await interrupt()
          release()
          await settle()
          expect(sent.filter(({ payload }) => payload === 'repeat')).to.have.length(1)
        })
      }

      it('stops only when one of its own messages fails', async () => {
        // What the send button does, with an interval when the user has set one
        const send = async (seconds?: number) => {
          context.sendFrequency = seconds
          await context.sendMessage(draft(), 'Plaintext')
        }
        await send()
        await send(60)
        tick()
        await settle()
        context.stopTimedSend()
        await send(60)
        const timer = context.sendTimeId
        expect(sent).to.have.length(4)

        for (const earlier of sent.slice(0, 3)) {
          earlier.done(new Error('Not authorized'))
          expect(context.sendTimeId).to.equal(timer).and.not.equal(null)
        }
        sent[3].done(new Error('Not authorized'))
        expect(context.sendTimeId).to.equal(null)
      })
    })

    it('starts timed publishing although a message sent before it fails', async () => {
      await context.sendMessage(draft(), 'Plaintext')
      const pending = outcome(view.startTimedPublish(draft(), 'Plaintext', 60))
      await settle()
      sent[0].done(new Error('Not authorized'))
      sent[1].done()
      expect(await pending).to.equal('ok')
      expect(view.isTimedPublishing()).to.equal(true)
    })

    it('reports a message that could not be saved to the history', async () => {
      await startTimed()
      const timer = context.sendTimeId
      context.insertHistory = async () => {
        throw new Error('database is locked')
      }
      expect(await outcome(view.publish(draft(), 'Plaintext'))).to.equal('database is locked')
      expect(await outcome(view.startTimedPublish(draft(), 'Plaintext', 5))).to.equal('database is locked')
      expect(sent).to.have.length(1)
      expect(context.sendTimeId).to.equal(timer).and.not.equal(null)
    })
  })

  it('keeps sent Batch text in history and the published bubble', async () => {
    const history: any[] = []
    const sent: any[] = []
    const bubbles: any[] = []
    const context = publishContext({
      record: { id: 'c1', mqttVersion: '3.1.1' },
      insertHistory: async (...args: any[]) => history.push(args),
      handleSuccessfulPublish: async (...args: any[]) => bubbles.push(args),
      convertPayloadByFunction: () => {
        throw new Error('Batch ran a script')
      },
      handlePayloadBySchemaOrType: () => {
        throw new Error('Batch ran Schema')
      },
      client: {
        publish: (topic: string, payload: Buffer, options: any, done: (error?: Error) => void) => {
          sent.push({ topic, payload, ...options })
          done()
        },
      },
    })
    const message = {
      ...packet(),
      id: 'out',
      payload: 'first\nsecond\n',
      out: true,
      batch: true,
      properties: undefined,
    }
    expect(await methods.publishMessage.call(context, message, 'Plaintext')).to.equal(true)
    expect(sent).to.have.length(1)
    expect(sent[0].topic).to.equal('$batch/2/demo')
    expect(sent[0].payload.toString('hex')).to.equal('056669727374067365636f6e64')
    expect(decodeBatch(sent[0], 4)?.items?.map((item) => item.toString())).to.deep.equal(['first', 'second'])
    expect(history[0][0].payload).to.equal(message.payload)
    expect(history[0][1]).to.include({ batch: true, topic: 'demo' })
    expect(bubbles[0][1]).to.equal(message.payload)
    expect(JSON.parse(bubbles[0][0].meta).payloadBytes).to.equal(13)
    expect(JSON.parse(bubbles[0][0].meta).batch).to.include({ count: 2, payloadType: 'Plaintext' })
  })

  it('stops timed Batch sending when the broker limit is reduced', async () => {
    const originalInterval = window.setInterval
    let tick!: () => Promise<void>
    let stops = 0
    let sends = 0
    const errors: string[] = []
    const warnings: string[] = []
    const context = publishContext({
      sendTimedMessageCount: 0,
      clearTimedSend: () => {
        stops++
        context.sendTimeId = null
      },
      notifyMsgWithAgent: (message: string) => errors.push(message),
      $message: { warning: (message: string) => warnings.push(message) },
      client: { publish: () => sends++ },
    })
    window.setInterval = ((callback: any) => {
      tick = callback
      return 1
    }) as any
    try {
      methods.timedSendMessage.call(
        context,
        1,
        { ...packet(), batch: true, payload: 'one\ntwo', properties: undefined },
        'Plaintext',
      )
      await tick()
      expect(sends).to.equal(1)
      context.brokerMaximumPacketSize = 1
      await tick()
      expect(sends).to.equal(1)
      expect(stops).to.equal(2)
      expect(errors[0]).to.include('connections.batchPacketTooLarge')
      expect(warnings).to.deep.equal(['connections.batchTimedStopped'])
    } finally {
      window.setInterval = originalInterval
    }
  })

  it('updates Batch status and the broker limit on each CONNACK', () => {
    let saved: any
    const warnings: string[] = []
    const context: any = {
      changeActiveConnection: (value: any) => (saved = value),
      $notify: () => undefined,
      $tc: (key: string) => key,
      $t: (key: string) => key,
      $message: { warning: (message: string) => warnings.push(message) },
      setShowClientInfo: () => undefined,
      $emit: () => undefined,
      $log: { info: () => undefined },
      record: {},
    }
    const selection = { 'batch-publish': 'v1' }
    for (const [offer, response, state] of [
      [undefined, undefined, 'batchNotRequested'],
      [selection, selection, 'batchSelected'],
      [selection, undefined, 'batchNotSelected'],
      [selection, { 'batch-publish': ['v1', 'v1'] }, 'batchNotSelected'],
      [undefined, selection, 'batchNotRequested'],
    ] as any[]) {
      methods.onConnect.call(
        context,
        { properties: { userProperties: response, maximumPacketSize: 123 } },
        { id: 'c1', mqttVersion: '5.0', client: { options: { properties: { userProperties: offer } } } },
      )
      expect(saved).to.include({
        batchRequested: offer !== undefined,
        batchSelected: state === 'batchSelected',
        maximumPacketSize: 123,
      })
      expect(getBatchNegotiationStatus('5.0', saved.batchRequested, saved.batchSelected)).to.equal(state)
      // Also while the record already has another version that needs a reconnect
      const page = { activeConnection: { c1: saved }, curConnectionId: 'c1', record: { mqttVersion: '3.1.1' } }
      const rejected = (ConnectionsDetail as any).options.computed.batchNegotiationRejected.get.call(page)
      expect(rejected).to.equal(state === 'batchNotSelected')
    }
    methods.onConnect.call(context, {}, { id: 'c1', mqttVersion: '3.1.1', client: { options: {} } })
    expect(saved).to.include({ batchRequested: false, batchSelected: false, maximumPacketSize: undefined })
    expect(getBatchNegotiationStatus('3.1.1', saved.batchRequested, saved.batchSelected)).to.equal('batchNotApplicable')
    expect(warnings).to.deep.equal(['connections.batchNegotiationRejected', 'connections.batchNegotiationRejected'])
  })

  it('gives the editor the version of the open connection until it is closed', () => {
    const { get } = (ConnectionsDetail as any).options.computed.publishMqttVersion
    const page = {
      clientConnected: true,
      record: { mqttVersion: '3.1.1' },
      client: { options: { protocolVersion: 5 } },
    }
    expect(get.call(page)).to.equal('5.0')
    expect(get.call({ ...page, clientConnected: false })).to.equal('3.1.1')
    expect(get.call({ ...page, client: { options: {} } })).to.equal('3.1.1')
  })

  it('info logs count, bytes and error without batch item content', () => {
    const logs: string[] = []
    methods.printMessageLog.call({ $log: { info: (line: string) => logs.push(line) } }, 'c1', {
      payload: 'secret item',
      meta: JSON.stringify({ batch: { count: 2, error: 'TRUNCATED_ITEM' }, payloadBytes: 18 }),
    })
    expect(logs).to.deep.equal(['Batch received: count=2, bytes=18, error=TRUNCATED_ITEM'])
    expect(logs[0]).not.to.include('secret')
  })
})
