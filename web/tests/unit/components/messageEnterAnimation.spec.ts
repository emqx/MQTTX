import '../mocks/browserStorage'
import { expect } from 'chai'
import { mount, createLocalVue, Wrapper } from '@vue/test-utils'
import { Vue } from 'vue-property-decorator'
import VueVirtualScroller from 'vue-virtual-scroller'
import MessageList from '@/components/MessageList.vue'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'

const localVue = createLocalVue()
localVue.use(VueVirtualScroller)
const { methods } = (ConnectionsDetail as any).options
const env = global as any
const message = (index: number, out = false) =>
  ({
    id: `message_${index}`,
    topic: 'demo/a',
    payload: '',
    qos: 0,
    retain: false,
    out,
    createAt: '2026',
  } as MessageModel)

describe('Web new message animation', () => {
  const { matchMedia, performance } = window
  const { requestAnimationFrame, performance: globalPerformance } = env
  const { animate, getBoundingClientRect } = Element.prototype
  let wrapper: Wrapper<Vue>
  let page: any
  let played: string[]
  let delays: number[]
  let reducedMotion: boolean
  let now: number
  let rowTop: number

  const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 20))
  const rows = () => wrapper.findAll('[data-index]').wrappers.map((row) => row.attributes('data-index'))

  beforeEach(() => {
    played = []
    delays = []
    reducedMotion = false
    now = 1000
    rowTop = 0
    env.performance = { now: () => now }
    env.requestAnimationFrame = (callback: () => void) => setTimeout(callback, 10)
    window.matchMedia = (() => ({ matches: reducedMotion })) as any
    Element.prototype.animate = function (this: HTMLElement, { transform }: any, { delay }: any) {
      played.push(`${this.dataset.index} ${transform[0]}`)
      delays.push(delay)
    } as any
    Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
      return (this.dataset.index ? { top: rowTop, bottom: rowTop + 40 } : { top: 0, bottom: 100 }) as DOMRect
    }
    const row = { template: '<div/>' }
    // The real page methods and message list, without the rest of the connection page.
    wrapper = mount(
      {
        data: () => ({ messages: [], messagesAddedNewItem: true, closed: false }),
        methods,
        render(this: any, h: any) {
          const { messages, messagesAddedNewItem: addNewMsg } = this
          const props = {
            messages,
            addNewMsg,
            subscriptions: [],
            height: 100,
            marginTop: 0,
            receivedMsgType: 'Plaintext',
          }
          return h('div', this.closed ? [] : [h(MessageList, { ref: 'messagesDisplay', props })])
        },
      } as any,
      { localVue, sync: false, attachToDocument: true, stubs: { MsgLeftItem: row, MsgRightItem: row } },
    )
    page = wrapper.vm
  })

  afterEach(() => {
    wrapper.destroy()
    window.matchMedia = matchMedia
    env.performance = globalPerformance || performance
    env.requestAnimationFrame = requestAnimationFrame
    Element.prototype.animate = animate
    Element.prototype.getBoundingClientRect = getBoundingClientRect
    delete (document as any).hidden
  })

  it('slides a received message in from the left and a sent one from the right, once each', async () => {
    page.showNewMessage(message(0))
    await nextFrame()
    now += 1000
    page.showNewMessage(message(1, true))
    await nextFrame()
    expect(played).to.deep.equal(['message_0 translateX(-12px)', 'message_1 translateX(12px)'])
  })

  it('animates a publish and its echo that arrive together', async () => {
    page.showNewMessage(message(0, true))
    page.showNewMessage(message(1))
    await nextFrame()
    expect(played).to.deep.equal(['message_0 translateX(12px)', 'message_1 translateX(-12px)'])
  })

  it('waits for the scroll when the new row does not fit in the visible part of the list', async () => {
    page.showNewMessage(message(0))
    await nextFrame()
    now += 1000
    rowTop = 99.9
    page.showNewMessage(message(1))
    await nextFrame()
    expect(delays).to.deep.equal([0, 100])
  })

  it('does not animate a burst and resumes when messages slow down', async () => {
    for (let index = 0; index < 3; index++) page.showNewMessage(message(index))
    await nextFrame()
    expect(rows()).to.have.length(3)
    expect(played).to.deep.equal([])
    now += 1000
    page.showNewMessage(message(3))
    await nextFrame()
    expect(played).to.deep.equal(['message_3 translateX(-12px)'])
  })

  it('does not animate messages that are loaded or filtered', async () => {
    page.messagesAddedNewItem = false
    page.messages = [message(0), message(1)]
    await nextFrame()
    page.messages = [message(1)]
    await nextFrame()
    expect(rows()).to.include('message_1')
    expect(played).to.deep.equal([])
  })

  it('shows messages without motion when the user prefers less of it or the page is hidden', async () => {
    reducedMotion = true
    page.showNewMessage(message(0))
    await nextFrame()
    reducedMotion = false
    now += 1000
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    page.showNewMessage(message(1))
    await nextFrame()
    expect(rows()).to.have.length(2)
    expect(played).to.deep.equal([])
  })

  it('ignores a message when the list is closed before the next frame', async () => {
    await nextFrame()
    page.showNewMessage(message(0))
    page.closed = true
    await nextFrame()
    expect(played).to.deep.equal([])
  })
})
