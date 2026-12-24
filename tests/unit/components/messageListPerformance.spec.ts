import '../mocks/browserStorage'
import { expect } from 'chai'
import { EventEmitter } from 'events'
import Vue from 'vue'
import { shallowMount } from '@vue/test-utils'
import MessageList from '@/components/MessageList.vue'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { Container } from 'typedi'
import { MAX_MESSAGES_COUNT } from '@/utils/constant'
import { compareMessageOrder } from '@/utils/historyRecordUtils'
import { tearDownMessagePipeline } from '@/utils/connectionMessagePipeline'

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

  describe('paging live messages with a shared timestamp', () => {
    const incoming = Array.from({ length: MAX_MESSAGES_COUNT + 5 }, (_, i) => ({
      ...message(`live-${100 + i}`),
      createAt: '2026-01-01T00:00:00.000Z',
      qos: 1 as const,
    }))
    const latest = incoming.slice(-MAX_MESSAGES_COUNT)
    const originalGet = Container.get
    let client: EventEmitter
    let stored: MessageModel[]
    let commit: PromiseWithResolvers<void>

    beforeEach(() => {
      client = new EventEmitter()
      stored = []
      commit = Promise.withResolvers<void>()
      ;(Container as any).get = () => ({
        get: async (_: string, { limit, msgType }: { limit: number; msgType: MessageType }) => ({
          list: stored.filter((msg) => msgType === 'all' || msg.out === (msgType === 'publish')).slice(-limit),
          total: stored.length,
          publishedTotal: stored.filter((msg) => msg.out).length,
          receivedTotal: stored.filter((msg) => !msg.out).length,
        }),
        pushMsgsToConnection: async (batch: MessageModel[]) => {
          await commit.promise
          stored.push(...batch)
          stored.sort(compareMessageOrder)
        },
        // All rows outside the window fit in one page in either direction.
        loadMore: async (_: string, _at: string, mode: 'before' | 'after', { cursorId }: { cursorId: string }) => ({
          list: stored.filter(({ id }) => (mode === 'before' ? id! < cursorId : id! > cursorId)),
          moreMsg: false,
        }),
      })
    })

    afterEach(() => {
      commit.resolve()
      tearDownMessagePipeline(client as any)
      Container.get = originalGet
    })

    const openConnection = async () => {
      const list = { $el: { scrollTop: 0 } }
      const context = {
        ...options.methods,
        client,
        messageQueryVersion: 0,
        curConnectionId: 'a',
        msgType: 'all',
        activeTopic: '',
        searchParams: { topic: '', payload: '' },
        getMsgListRef: () => list,
        scrollToMessage: () => {},
        scrollToBottom: () => {},
        animateNewMessage: () => {},
        isScrollBottom: () => true,
        $log: { info: () => {} },
        printMessageLog: () => {},
        processReceivedMessage: (_: string, msg: MessageModel) => msg,
      }
      await context.getMessages()
      return context
    }

    it('keeps a late publish outside a reloaded page until history reaches it', async () => {
      const context = await openConnection()
      context.onMessageArrived(client, 'a')
      context.record = { id: 'a' }
      context.updateMeta = () => {}
      context.logSuccessfulPublish = () => {}
      const sent = { ...incoming[0], out: true }
      stored.push(...incoming.slice(1, 27))
      await context.getMessages()
      const page = stored.slice(-20)
      const published = context.handleSuccessfulPublish(sent, sent.payload)
      expect(context.recordMsgs.list).to.deep.equal(page)
      expect(context.recordMsgs.total).to.equal(27)
      expect(context.recordMsgs.publishedTotal).to.equal(1)

      // Scrolling may start before the acknowledged publish has committed.
      const scroll = context.loadMoreMessages('before')
      commit.resolve()
      await Promise.all([published, scroll])
      expect(context.recordMsgs.list.map((msg: MessageModel) => msg.id)).to.deep.equal(
        incoming.slice(0, 27).map((msg) => msg.id),
      )
      expect(context.moreMsgBefore).to.equal(false)
    })

    it('shows a late publish on a complete filtered page even when the connection has more rows', async () => {
      const published = incoming.slice(0, 4).map((msg) => ({ ...msg, out: true }))
      stored.push(published[1], published[3], ...incoming.slice(4))
      const context = await openConnection()
      context.msgType = 'publish'
      await context.getMessages()
      context.renderMessage('a', published[0], 'publish')
      expect(context.recordMsgs.list).to.deep.equal([published[0], published[1], published[3]])
      // A row inside the window is safe to insert even if older pages exist.
      context.moreMsgBefore = true
      context.renderMessage('a', published[2], 'publish')
      expect(context.recordMsgs.list).to.deep.equal(published)
    })

    for (const singleBatch of [true, false]) {
      const delivery = singleBatch ? 'one oversized batch' : 'two batches'
      it(`pages back and forward after receiving ${delivery}`, async () => {
        const context = await openConnection()
        stored.push(...incoming)
        const arrived = incoming.slice().reverse()
        const batches = singleBatch ? [arrived] : [arrived.slice(0, 20), arrived.slice(20)]
        for (const batch of batches) context.batchUpdateMsgs(batch)
        expect(context.recordMsgs.list).to.deep.equal(latest)
        await context.loadMoreMessages('before')
        expect(context.recordMsgs.list).to.deep.equal(incoming.slice(0, MAX_MESSAGES_COUNT))
        await context.loadMoreMessages('after')
        expect(context.recordMsgs.list).to.deep.equal(latest)
      })
    }

    const receiveBeforeCommit = async () => {
      const context = await openConnection()
      context.onMessageArrived(client, 'a')
      for (const msg of incoming) client.emit('message', msg.topic, msg, { qos: msg.qos })
      expect(context.recordMsgs.list).to.deep.equal(latest)
      return context
    }

    for (const hasHistory of [false, true]) {
      it(`waits for buffered rows before paging into ${hasHistory ? 'existing' : 'empty'} history`, async () => {
        if (hasHistory) stored.push(message('live-098'), message('live-099'))
        const all = [...stored, ...incoming]
        const context = await receiveBeforeCommit()
        const page = context.loadMoreMessages('before')
        commit.resolve()
        await page
        expect(context.recordMsgs.list).to.deep.equal(all.slice(0, MAX_MESSAGES_COUNT))
        await context.loadMoreMessages('after')
        expect(context.recordMsgs.list).to.deep.equal(latest)
      })
    }

    it('waits for the write started when rebinding the same client', async () => {
      const context = await receiveBeforeCommit()
      context.onMessageArrived(client, 'a')
      const page = context.loadMoreMessages('before')
      commit.resolve()
      await page
      expect(stored).to.deep.equal(incoming)
      expect(context.recordMsgs.list).to.deep.equal(incoming.slice(0, MAX_MESSAGES_COUNT))
    })

    it('leaves the window in place if the user scrolls away and allows a later retry', async () => {
      const context = await receiveBeforeCommit()
      const page = context.loadMoreMessages('before')
      const box = context.getMsgListRef().$el
      box.scrollTop = 400
      commit.resolve()
      await page
      expect(context.recordMsgs.list).to.deep.equal(latest)
      box.scrollTop = 0
      await context.loadMoreMessages('before')
      expect(context.recordMsgs.list).to.deep.equal(incoming.slice(0, MAX_MESSAGES_COUNT))
    })

    it('discards a pending scroll when the topic filter changes', async () => {
      const context = await receiveBeforeCommit()
      const page = context.loadMoreMessages('before')
      context.activeTopic = 'other/#'
      await context.getMessages()
      commit.resolve()
      await page
      expect(context.recordMsgs.list).to.deep.equal([])
    })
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
