import '../mocks/browserStorage'
import { expect } from 'chai'
import zlib from 'zlib'
import Vuex from 'vuex'
import ElementUI from 'element-ui'
import { createLocalVue, shallowMount } from '@vue/test-utils'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import MsgLeftItem from '@/components/MsgLeftItem.vue'

const methods = (ConnectionsDetail as any).options.methods
const localVue = createLocalVue()
localVue.use(Vuex)
localVue.use(ElementUI)

function receive(payload: Buffer, decompressGzip = true) {
  return methods.processReceivedMessage.call(
    { ...methods, decompressGzip, receivedMsgType: 'Plaintext', scriptOption: null },
    'test/gzip',
    payload,
    { qos: 0, retain: false },
  ) as MessageModel
}

function render(message: MessageModel) {
  return shallowMount(MsgLeftItem, {
    localVue,
    store: new Vuex.Store({ getters: { jsonHighlight: () => false, currentTheme: () => 'light' } }),
    propsData: { ...message, msgId: message.id },
    mocks: { $t: (key: string) => key },
  })
}

describe('Received GZIP indicator', () => {
  let stackTraceLimit: number

  before(() => {
    stackTraceLimit = Error.stackTraceLimit
    // Formatting the zlib error's stack through the test bundle's source map takes ~600 ms.
    Error.stackTraceLimit = 0
  })

  after(() => {
    Error.stackTraceLimit = stackTraceLimit
  })

  it('shows the badge for a successfully decompressed received message', () => {
    const message = receive(zlib.gzipSync(Buffer.from('hello')))
    expect(message.payload).to.equal('hello')
    expect(JSON.parse(message.meta!)).to.have.property('msgType', 'Plaintext')

    const wrapper = render(message)
    expect(wrapper.find('.gzip-tag').text()).to.equal('GZIP')
    expect(wrapper.find('.gzip-tag').attributes('title')).to.equal('connections.gzipDecompressed')
    wrapper.destroy()
  })

  it('skips an oversized message and continues receiving', () => {
    let warnings = 0
    const context = {
      ...methods,
      decompressGzip: true,
      receivedMsgType: 'Plaintext',
      warnGzipLimit: () => warnings++,
    }
    const process = (data: Buffer) =>
      methods.processReceivedMessage.call(context, 'test/gzip', zlib.gzipSync(data), { qos: 0, retain: false })

    expect(process(Buffer.alloc(10 * 1024 * 1024 + 1))).to.equal(undefined)
    expect(warnings).to.equal(1)
    expect(process(Buffer.from('next')).payload).to.equal('next')
  })

  it('does not mark ordinary, corrupted, or disabled GZIP messages', () => {
    const corrupted = Buffer.from([0x1f, 0x8b, 0x00, 0x01])
    const messages = [
      receive(Buffer.from('hello')),
      receive(Buffer.alloc(0)),
      receive(corrupted),
      receive(zlib.gzipSync(Buffer.from('hello')), false),
      { ...receive(Buffer.from('legacy message')), meta: undefined },
    ]
    expect(messages[2].payload).to.equal(corrupted.toString())
    expect(JSON.parse(messages[2].meta!).msgError).to.be.a('string')
    for (const message of messages) {
      const wrapper = render(message)
      expect(wrapper.find('.gzip-tag').exists()).to.equal(false)
      wrapper.destroy()
    }
  })
})
