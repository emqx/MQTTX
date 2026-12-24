import '../mocks/browserStorage'
import { expect } from 'chai'
import { mount, Wrapper } from '@vue/test-utils'
import { Vue } from 'vue-property-decorator'
import { Container } from 'typedi'
import MessageList from '@/components/MessageList.vue'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'
import { MAX_MESSAGES_COUNT } from '@/utils/constant'

const { methods } = (ConnectionsDetail as any).options
const message = (index: number, out = false): MessageModel => ({
  id: `msg-${100 + index}`,
  topic: 'demo/a',
  payload: '',
  qos: 0,
  retain: false,
  out,
  createAt: '2026-01-01T00:00:00.000Z',
})
const messages = (count: number, start = 0) => Array.from({ length: count }, (_, i) => message(start + i))

describe('new message animation', () => {
  const originalGet = Container.get
  const { matchMedia } = window
  const performanceNow = performance.now
  const animate = Element.prototype.animate
  let wrapper: Wrapper<Vue>
  let page: any
  let played: string[]
  let reducedMotion: boolean
  let now: number

  const rows = () => wrapper.findAll('.row').wrappers.map((row) => row.attributes('id'))
  const receive = (...args: MessageModel[]) => args.forEach((msg) => page.renderMessage(page.curConnectionId, msg))

  beforeEach(() => {
    played = []
    reducedMotion = false
    now = 1000
    performance.now = () => now
    window.matchMedia = (() => ({ matches: reducedMotion })) as any
    Element.prototype.animate = function (this: Element, { transform }: any) {
      played.push(`${this.id} ${transform[0]}`)
    } as any
    const row = { template: '<div class="row"/>', methods: { applyHighlighting() {} } }
    // The real page methods and message list, without the rest of the connection page.
    wrapper = mount(
      {
        data: () => ({
          ...{ curConnectionId: 'a', msgType: 'all', activeTopic: '', searchParams: { topic: '', payload: '' } },
          recordMsgs: { list: [], total: 0, receivedTotal: 0, publishedTotal: 0 },
          ...{ moreMsgBefore: false, moreMsgAfter: true, messageQueryVersion: 0, newMsgsCount: 0 },
          client: {},
        }),
        methods: {
          ...methods,
          isScrollBottom: () => true,
          scrollToBottom: () => {},
          scrollToMessage: () => {},
          unreadMessageIncrement: () => {},
          getMsgListRef(this: any) {
            return this.$refs.list
          },
        },
        render(this: any, h: any) {
          const props = { messages: this.recordMsgs.list, subscriptions: [], height: 100, marginTop: 0 }
          return h('div', [h(MessageList, { ref: 'list', key: this.curConnectionId, props })])
        },
      } as any,
      {
        sync: false,
        attachToDocument: true,
        stubs: { MsgLeftItem: row, MsgRightItem: row },
        mocks: { $log: { error: (error: string) => expect.fail(error) } },
      },
    )
    page = wrapper.vm
  })

  afterEach(() => {
    wrapper.destroy()
    Container.get = originalGet
    window.matchMedia = matchMedia
    performance.now = performanceNow
    Element.prototype.animate = animate
  })

  it('slides a received message in from the left and a sent one from the right, once each', async () => {
    receive(message(0))
    await Vue.nextTick()
    now += 1000
    page.renderMessage('a', message(1, true), 'publish')
    await Vue.nextTick()
    expect(played).to.deep.equal(['msg-100 translateX(-12px)', 'msg-101 translateX(12px)'])
  })

  it('animates a publish and its echo that arrive together', async () => {
    page.renderMessage('a', message(0, true), 'publish')
    receive(message(1))
    await Vue.nextTick()
    expect(played).to.deep.equal(['msg-100 translateX(12px)', 'msg-101 translateX(-12px)'])
  })

  it('animates only the new row when the full list drops its oldest one', async () => {
    page.recordMsgs.list = messages(MAX_MESSAGES_COUNT)
    await Vue.nextTick()
    receive(message(MAX_MESSAGES_COUNT))
    await Vue.nextTick()
    expect(rows()).to.have.length(MAX_MESSAGES_COUNT)
    expect(played).to.deep.equal(['msg-140 translateX(-12px)'])
  })

  it('renders several messages in one update without animating them', async () => {
    receive(...messages(3))
    await Vue.nextTick()
    now += 1000
    page.renderMessage('a', messages(2, 3))
    await Vue.nextTick()
    expect(rows()).to.have.length(5)
    expect(played).to.deep.equal([])
  })

  it('stops animating while messages keep arriving quickly and resumes when they slow down', async () => {
    for (const gap of [0, 50, 50, 50, 200, 200]) {
      now += gap
      receive(message(rows().length))
      await Vue.nextTick()
    }
    expect(played.map((entry) => entry.split(' ')[0])).to.deep.equal(['msg-100', 'msg-101', 'msg-104', 'msg-105'])
  })

  it('does not animate history, filters or a connection switch', async () => {
    const stored = messages(3, 10)
    ;(Container as any).get = () => ({
      get: async () => ({ list: stored, total: 3, receivedTotal: 3, publishedTotal: 0 }),
      loadMore: async (_: string, _at: string, mode: string) => ({
        list: [message(mode === 'before' ? 9 : 13)],
        moreMsg: false,
      }),
    })
    await page.getMessages()
    page.moreMsgBefore = true
    await page.loadMoreMessages('before')
    await page.loadMoreMessages('after')
    await Vue.nextTick()
    expect(rows()).to.deep.equal(messages(5, 9).map(({ id }) => id))
    page.msgType = 'received'
    await page.getMessages()
    await Vue.nextTick()
    expect(played).to.deep.equal([])

    receive(message(20))
    await Vue.nextTick()
    played = []
    // The new list first renders the rows of the previous connection again.
    page.curConnectionId = 'b'
    await Vue.nextTick()
    expect(rows()).to.include('msg-120')
    await page.getMessages()
    await Vue.nextTick()
    expect(played).to.deep.equal([])
  })

  it('ignores messages that are not shown', async () => {
    page.msgType = 'publish'
    receive(message(0))
    page.renderMessage('other', message(1))
    await Vue.nextTick()
    expect(rows()).to.deep.equal([])
    expect(played).to.deep.equal([])
  })

  it('renders without motion when the user prefers less of it or the window is hidden', async () => {
    reducedMotion = true
    receive(message(0))
    await Vue.nextTick()
    reducedMotion = false
    now += 1000
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    try {
      receive(message(1))
      await Vue.nextTick()
    } finally {
      delete (document as any).hidden
    }
    expect(rows()).to.have.length(2)
    expect(played).to.deep.equal([])
  })
})
