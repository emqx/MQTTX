import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { shallowMount } from '@vue/test-utils'
import MessageList from '@/components/MessageList.vue'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { Container } from 'typedi'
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
  it('keeps the subscription color off the message when a batch is appended', async () => {
    const first = Object.freeze(message('first'))
    const wrapper = mountList([first], [{ topic: 'demo/#', color: '#18866a' }])
    const vm = wrapper.vm as any
    try {
      expect(vm.topicColor(first.topic)).to.equal('#18866a')
      const next = Object.freeze(message('next'))
      await wrapper.setProps({ messages: [first, next] })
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
      expect(vm.topicColor('demo/a')).to.equal('')
      expect(vm.topicColor('other/a')).to.equal('')
      subscriptions[0].color = '#123456'
      await Vue.nextTick()
      expect(vm.topicColor('demo/a')).to.equal('#123456')
      expect(vm.messages[0]).not.to.have.property('color')
    } finally {
      wrapper.destroy()
    }
  })

  it('passes the subscription color to received and published bubbles without changing messages', async () => {
    const received = message('received')
    const published = { ...message('published'), out: true }
    const wrapper = shallowMount(MessageList, {
      sync: false,
      propsData: {
        messages: [received, published],
        subscriptions: [{ topic: 'demo/#', color: '#123456' }],
        height: 100,
        marginTop: 0,
      },
      stubs: {
        MsgLeftItem: {
          props: ['color'],
          template: '<div class="received" :data-color="color"/>',
          methods: { applyHighlighting() {} },
        },
        MsgRightItem: { props: ['color'], template: '<div class="published" :data-color="color"/>' },
      },
    })
    try {
      await Vue.nextTick()
      expect(wrapper.find('.received').attributes('data-color')).to.equal('#123456')
      expect(wrapper.find('.published').attributes('data-color')).to.equal('#123456')
      expect(received).not.to.have.property('color')
      expect(published).not.to.have.property('color')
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
  it('copies loaded messages without changing the service result or its array', async () => {
    const originalGet = Container.get
    const loaded = message('loaded')
    const page = { list: [loaded], total: 1, receivedTotal: 1, publishedTotal: 0, limit: 20, page: 1 }
    ;(Container as any).get = () => ({ get: async () => page })
    const context: any = {
      messageQueryVersion: 0,
      curConnectionId: 'a',
      msgType: 'all',
      activeTopic: '',
      searchParams: { topic: '', payload: '' },
    }
    try {
      await options.methods.getMessages.call(context)
      expect(context.recordMsgs).not.to.equal(page)
      expect(context.recordMsgs.list).not.to.equal(page.list)
      expect(context.recordMsgs.list[0]).not.to.equal(loaded)
      expect(context.recordMsgs.list[0]).to.deep.equal(loaded)
      expect(Object.isFrozen(context.recordMsgs.list[0])).to.equal(true)
      expect(Object.isFrozen(loaded)).to.equal(false)
      expect(() => (loaded.meta = 'updated after loading')).not.to.throw()
    } finally {
      Container.get = originalGet
    }
  })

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
    const displayed = context.recordMsgs.list[MAX_MESSAGES_COUNT - 1]
    expect(displayed).not.to.equal(incoming)
    expect(displayed).to.deep.equal(incoming)
    expect(Object.isFrozen(displayed)).to.equal(true)
    expect(Object.isFrozen(incoming)).to.equal(false)
    expect(() => (incoming.meta = 'saved after rendering')).not.to.throw()
    expect(displayed.meta).to.equal(undefined)
    expect(original).to.have.length(MAX_MESSAGES_COUNT)
  })

  it('copies only the last matching messages of an oversized batch', () => {
    let discardedPayloadReads = 0
    const discarded = {
      ...message('discarded'),
      get payload() {
        discardedPayloadReads++
        return 'discarded'
      },
    }
    const kept = Array.from({ length: MAX_MESSAGES_COUNT }, (_, id) => ({
      ...message(String(id)),
      createAt: new Date(id).toISOString(),
    }))
    const context = {
      recordMsgs: { list: [message('previous')] },
      activeTopic: 'demo/#',
      searchParams: { topic: '', payload: '' },
      isMessageTypeActive: () => true,
    }
    options.methods.batchUpdateMsgs.call(context, [discarded, ...kept, message('ignored', 'other/a')])
    expect(context.recordMsgs.list).to.deep.equal(kept)
    expect(discardedPayloadReads).to.equal(0)
  })

  it('preserves search and topic filters before freezing displayed messages', () => {
    const retained = Object.freeze({ ...message('retained'), createAt: '2026-01-01T00:00:00.000Z' })
    const accepted = { ...message('accepted'), createAt: '2026-01-01T00:00:01.000Z' }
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
    expect(context.recordMsgs.list[1]).not.to.equal(accepted)
    expect(Object.isFrozen(context.recordMsgs.list[1])).to.equal(true)
    expect(Object.isFrozen(accepted)).to.equal(false)
    expect(Object.isFrozen(ignored)).to.equal(false)
  })

  it('keeps live messages sharing a createAt in database order so paging never repeats them', async () => {
    const createAt = '2026-01-01T00:00:00.000Z'
    // Arrival order is descending by id, the opposite of the database order for equal timestamps.
    const arrived = Array.from({ length: MAX_MESSAGES_COUNT + 5 }, (_, i) => ({
      ...message(`live-${String(MAX_MESSAGES_COUNT + 4 - i).padStart(3, '0')}`),
      createAt,
    }))
    const stored = arrived.slice().sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1))
    // Same predicate as MessageService.loadMore: (createAt, id) compared as a row value.
    const loadMore = async (_: string, _at: string, mode: string, opts: { cursorId: string; limit?: number }) => {
      const before = mode === 'before'
      const found = stored.filter((m) => {
        if (m.id === opts.cursorId) return false
        return before ? (m.id as string) < opts.cursorId : (m.id as string) > opts.cursorId
      })
      const page = before ? found.slice(-5) : found.slice(0, 5)
      return { list: page, moreMsg: false }
    }
    const originalGet = Container.get
    ;(Container as any).get = () => ({ loadMore })
    const context: any = {
      recordMsgs: { list: [] as MessageModel[] },
      curConnectionId: 'a',
      msgType: 'all',
      activeTopic: '',
      searchParams: { topic: '', payload: '' },
      isMessageTypeActive: () => true,
    }
    context.fetchMoreMessages = options.methods.fetchMoreMessages
    context.updateRecordMsgList = options.methods.updateRecordMsgList
    const load = async (mode: 'before' | 'after') => {
      const current = context.recordMsgs.list.slice()
      const { list } = await context.fetchMoreMessages(mode, current)
      context.updateRecordMsgList(list, mode, current)
    }
    const visibleIds = () => context.recordMsgs.list.map((m: MessageModel) => m.id)
    try {
      options.methods.batchUpdateMsgs.call(context, arrived.slice(0, 20))
      options.methods.batchUpdateMsgs.call(context, arrived.slice(20))
      expect(visibleIds()).to.deep.equal(stored.slice(-MAX_MESSAGES_COUNT).map((m) => m.id))
      await load('before')
      expect(visibleIds()).to.deep.equal(stored.slice(0, MAX_MESSAGES_COUNT).map((m) => m.id))
      await load('after')
      expect(visibleIds()).to.deep.equal(stored.slice(-MAX_MESSAGES_COUNT).map((m) => m.id))
      expect(new Set(visibleIds()).size).to.equal(MAX_MESSAGES_COUNT)
    } finally {
      Container.get = originalGet
    }
  })

  it('keeps the database-order tail when one large batch shares a createAt', () => {
    const createAt = '2026-01-01T00:00:00.000Z'
    // One batch larger than the window, arriving in descending id order (opposite of the database order).
    const arrived = Array.from({ length: MAX_MESSAGES_COUNT * 2 }, (_, i) => ({
      ...message(`batch-${String(MAX_MESSAGES_COUNT * 2 - 1 - i).padStart(3, '0')}`),
      createAt,
    }))
    const stored = arrived.slice().sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1))
    const context = {
      recordMsgs: { list: [] as MessageModel[] },
      activeTopic: '',
      searchParams: { topic: '', payload: '' },
      isMessageTypeActive: () => true,
    }
    options.methods.batchUpdateMsgs.call(context, arrived)
    expect(context.recordMsgs.list.map((m: MessageModel) => m.id)).to.deep.equal(
      stored.slice(-MAX_MESSAGES_COUNT).map((m) => m.id),
    )
  })

  it('keeps retained references when loading older and newer pages', () => {
    for (const mode of ['before', 'after']) {
      const retained = Object.freeze(message('retained'))
      const incoming = message('page')
      const context = { recordMsgs: { list: [retained] } }
      options.methods.updateRecordMsgList.call(context, [incoming], mode, context.recordMsgs.list.slice())
      expect(context.recordMsgs.list[mode === 'before' ? 1 : 0]).to.equal(retained)
      const displayed = context.recordMsgs.list[mode === 'before' ? 0 : 1]
      expect(displayed).not.to.equal(incoming)
      expect(displayed).to.deep.equal(incoming)
      expect(Object.isFrozen(displayed)).to.equal(true)
      expect(Object.isFrozen(incoming)).to.equal(false)
      expect(() => (incoming.meta = 'updated by another consumer')).not.to.throw()
    }
  })
})
