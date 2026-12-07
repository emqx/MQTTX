import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { shallowMount } from '@vue/test-utils'
import MessageList from '@/components/MessageList.vue'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { MAX_MESSAGES_COUNT } from '@/utils/constant'

const message = (id: string, topic = 'demo/a'): MessageModel => ({
  id,
  topic,
  payload: id,
  qos: 0,
  retain: false,
  out: false,
  createAt: '',
})
const options = (ConnectionsDetail as any).options
const mountList = (messages: MessageModel[], subscriptions: any[] = []) =>
  shallowMount(MessageList, {
    sync: false,
    propsData: { messages, subscriptions, height: 100, marginTop: 0 },
    stubs: { MsgLeftItem: { template: '<div/>', methods: { applyHighlighting() {} } } },
  })

describe('message list identity and color lookup', () => {
  it('keeps message references and reuses its topic lookup when a batch is appended', async () => {
    const first = Object.freeze(message('first'))
    const wrapper = mountList([first], [{ topic: 'demo/#', color: '#18866a' }])
    const vm = wrapper.vm as any
    try {
      const lookup = vm.topicColor
      expect(vm.showMessages).to.equal(vm.messages)
      expect(lookup(first.topic)).to.equal('#18866a')
      const next = Object.freeze(message('next'))
      await wrapper.setProps({ messages: [first, next] })
      expect(vm.showMessages[0]).to.equal(first)
      expect(vm.showMessages[1]).to.equal(next)
      expect(vm.topicColor).to.equal(lookup)
      expect(first).not.to.have.property('color')
    } finally {
      wrapper.destroy()
    }
  })

  it('uses the first matching subscription and invalidates colors when topic colors change', async () => {
    const subscriptions = Vue.observable([
      { topic: 'demo/#', color: '' },
      { topic: 'demo/a', color: '#222222' },
    ])
    const wrapper = mountList([message('first')], subscriptions)
    const vm = wrapper.vm as any
    try {
      const lookup = vm.topicColor
      expect(lookup('demo/a')).to.equal('')
      expect(lookup('other/a')).to.equal('')
      subscriptions[0].color = '#123456'
      await Vue.nextTick()
      expect(vm.topicColor).not.to.equal(lookup)
      expect(vm.topicColor('demo/a')).to.equal('#123456')
      expect(vm.messages[0]).not.to.have.property('color')
    } finally {
      wrapper.destroy()
    }
  })

  it('applies search highlighting from one list watcher after the child props update', async () => {
    let calls = 0
    const wrapper = shallowMount(MessageList, {
      sync: false,
      propsData: { messages: [message('first'), message('second')], subscriptions: [], height: 100, marginTop: 0 },
      stubs: {
        MsgLeftItem: {
          template: '<div/>',
          methods: {
            applyHighlighting() {
              calls++
            },
          },
        },
      },
    })
    try {
      await wrapper.setProps({ searchParams: { topic: '', payload: 'first' } })
      await Vue.nextTick()
      expect(calls).to.equal(2)
    } finally {
      wrapper.destroy()
    }
  })
})

describe('message batches and pagination', () => {
  it('appends, trims and freezes final messages without cloning retained messages', () => {
    const original = Array.from({ length: MAX_MESSAGES_COUNT }, (_, id) => Object.freeze(message(String(id))))
    const incoming = message('new')
    const context = {
      recordMsgs: { list: original },
      activeTopic: '',
      searchParams: { topic: '', payload: '' },
      isMessageTypeActive: () => true,
    }
    options.methods.batchUpdateMsgs.call(context, [incoming])
    expect(context.recordMsgs.list).to.have.length(MAX_MESSAGES_COUNT)
    expect(context.recordMsgs.list[0]).to.equal(original[1])
    expect(context.recordMsgs.list[MAX_MESSAGES_COUNT - 1]).to.equal(incoming)
    expect(Object.isFrozen(incoming)).to.equal(true)
    expect(original).to.have.length(MAX_MESSAGES_COUNT)
  })

  it('preserves search and topic filters before freezing displayed messages', () => {
    const retained = Object.freeze(message('retained'))
    const accepted = message('accepted')
    const ignored = message('ignored', 'other/a')
    const context = {
      recordMsgs: { list: [retained] },
      activeTopic: 'demo/#',
      searchParams: { topic: '', payload: 'accepted' },
      isMessageTypeActive: () => true,
      searchMessage: (msg: MessageModel) => msg.payload === 'accepted',
    }
    options.methods.batchUpdateMsgs.call(context, [accepted, ignored, message('unmatched')])
    expect(context.recordMsgs.list).to.deep.equal([retained, accepted])
    expect(context.recordMsgs.list[0]).to.equal(retained)
    expect(Object.isFrozen(accepted)).to.equal(true)
    expect(Object.isFrozen(ignored)).to.equal(false)
  })

  it('keeps retained references when loading older and newer pages', () => {
    for (const mode of ['before', 'after']) {
      const retained = Object.freeze(message('retained'))
      const incoming = message('page')
      const context = { recordMsgs: { list: [retained] } }
      options.methods.updateRecordMsgList.call(context, [incoming], mode, context.recordMsgs.list.slice())
      expect(context.recordMsgs.list[mode === 'before' ? 1 : 0]).to.equal(retained)
      expect(context.recordMsgs.list[mode === 'before' ? 0 : 1]).to.equal(incoming)
      expect(Object.isFrozen(incoming)).to.equal(true)
    }
  })
})
