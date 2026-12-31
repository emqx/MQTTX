import '../mocks/browserStorage'
import { expect } from 'chai'
import { createLocalVue, shallowMount, Wrapper } from '@vue/test-utils'
import Vue from 'vue'
import Vuex from 'vuex'
import AgentMessages from '@/components/agent/AgentMessages.vue'
import { AgentMessage } from '@/types/agent'

describe('AgentMessages scrolling', () => {
  let wrapper: Wrapper<Vue>

  const reply = (...states: string[]): AgentMessage =>
    ({
      id: 'reply',
      role: 'assistant',
      content: '',
      parts: states.map((state, i) => ({
        type: 'tool',
        toolCallId: `call-${i}`,
        toolName: 'publish',
        input: {},
        state,
      })),
    } as AgentMessage)

  beforeEach(() => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    wrapper = shallowMount(AgentMessages, {
      localVue,
      store: new Vuex.Store({ getters: { activeConnection: () => ({}) } }),
      sync: false,
      mocks: { $t: (key: string) => key },
    })
  })

  afterEach(() => wrapper.destroy())

  it('goes to every new approval once, wherever the user is reading', async () => {
    let calls = 0
    ;(wrapper.vm as any).stick.toBottom = () => (calls += 1)
    const show = async (...states: string[]) => {
      wrapper.setProps({ streamingMessage: reply(...states) })
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()
      return calls
    }
    expect(await show('running')).to.equal(0)
    expect(await show('awaiting-approval')).to.equal(1)
    expect(await show('awaiting-approval')).to.equal(1)
    expect(await show('done', 'awaiting-approval')).to.equal(2)
    expect(await show('done', 'done')).to.equal(2)
  })

  it('keeps what the user is reading in place when older messages are added on top', async () => {
    const box = { scrollHeight: 1000, scrollTop: 30 }
    Object.defineProperty(wrapper.element, 'scrollHeight', { get: () => box.scrollHeight })
    Object.defineProperty(wrapper.element, 'scrollTop', {
      get: () => box.scrollTop,
      set: (top: number) => (box.scrollTop = top),
    })
    ;(wrapper.vm as any).keepPosition()
    box.scrollHeight = 1800
    await wrapper.vm.$nextTick()
    expect(box.scrollTop).to.equal(830)
  })
})
