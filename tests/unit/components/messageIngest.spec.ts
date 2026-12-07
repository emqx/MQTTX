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
  $message: { error: () => {} },
  $log: { info: () => {}, error: () => {} },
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
})
