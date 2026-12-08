import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount, Wrapper } from '@vue/test-utils'
import { Vue } from 'vue-property-decorator'
import MessageList from '@/components/MessageList.vue'

describe('MessageList scroll listener lifecycle', () => {
  let wrapper: Wrapper<Vue>
  let scrollCalls: number
  let scrollErrors: Error[]
  const getScrollOffset = (MessageList as any).options.methods.getScrollOffset
  const waitForThrottle = () => new Promise((resolve) => setTimeout(resolve, 250))

  beforeEach(async () => {
    scrollCalls = 0
    scrollErrors = []
    wrapper = shallowMount(MessageList, {
      propsData: {
        messages: [],
        height: 100,
        subscriptions: [],
        marginTop: 0,
      },
      methods: {
        getScrollOffset() {
          scrollCalls += 1
          try {
            getScrollOffset.call(this)
          } catch (error) {
            // Record asynchronous failures so the regression is reported by an assertion.
            scrollErrors.push(error as Error)
          }
        },
      },
    })
    await Vue.nextTick()
  })

  afterEach(() => {
    wrapper.destroy()
  })

  it('stops handling scroll events on the old element after destroy', async () => {
    const element = wrapper.element
    element.dispatchEvent(new Event('scroll'))
    expect(scrollCalls).to.equal(1)

    wrapper.destroy()
    element.dispatchEvent(new Event('scroll'))
    await waitForThrottle()

    expect(scrollCalls).to.equal(1)
    expect(scrollErrors).to.deep.equal([])
  })

  it('cancels a pending trailing scroll call before refs are removed', async () => {
    const element = wrapper.element
    element.dispatchEvent(new Event('scroll'))
    element.dispatchEvent(new Event('scroll'))
    expect(scrollCalls).to.equal(1)

    wrapper.destroy()
    await waitForThrottle()

    expect(scrollErrors.map((error) => error.message)).to.deep.equal([])
    expect(scrollCalls).to.equal(1)
  })
})
