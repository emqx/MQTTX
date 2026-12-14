import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import Vuex from 'vuex'
import AgentMessages from '@/components/agent/AgentMessages.vue'
import AgentStep from '@/components/agent/AgentStep.vue'
import type { AgentMessage, AgentToolState } from '@/types/agent'

const render = (state: AgentToolState, live = true) => {
  const localVue = createLocalVue()
  localVue.use(Vuex)
  const message: AgentMessage = {
    id: '1',
    role: 'assistant',
    content: '',
    parts: [
      {
        type: 'tool',
        toolCallId: 'request',
        toolName: 'create_connection',
        input: { password: 'private-input' },
        output: { key: 'private-output' },
        error: 'private-error',
        credentials: true,
        state,
      },
    ],
  }
  return mount(AgentMessages, {
    localVue,
    sync: false,
    store: new Vuex.Store({ getters: { isPrismButtonAdded: () => true } }),
    propsData: live ? { streamingMessage: message } : { messages: [message] },
    mocks: { $t: (key: string) => key },
  })
}

describe('Agent credential transcript', () => {
  it('shows and copies only public details from legacy connection steps', async () => {
    const copied: string[] = []
    const part = {
      type: 'tool',
      toolCallId: 'legacy',
      toolName: 'update_connection',
      state: 'done',
      input: { changes: { name: 'Demo', password: 'private-input' } },
      output: { connectionId: 'one', key: '/private-output' },
    }
    const wrapper = mount(AgentStep, {
      propsData: { part },
      mocks: { $t: (key: string) => key },
      methods: { copySection: (_key: string, text: string) => copied.push(text) },
    })
    await wrapper.find('.step-row').trigger('click')
    expect(wrapper.text()).to.contain('Demo').and.not.to.contain('private-')
    for (const button of wrapper.findAll('.kv-copy').wrappers) button.trigger('click')
    expect(copied.map((text) => JSON.parse(text))).to.deep.equal([
      { changes: { name: 'Demo' } },
      { connectionId: 'one' },
    ])
    wrapper.destroy()
  })

  it('renders no duplicate card or empty assistant row while the composer collects credentials', () => {
    const wrapper = render('awaiting-credentials')
    expect(wrapper.find('.turn-agent').exists()).to.equal(false)
    expect(wrapper.html()).not.to.contain('private-')
    wrapper.destroy()
  })

  it('shows only the status after a decision and never reopens a historical request', () => {
    for (const state of ['running', 'done', 'denied', 'error', 'awaiting-credentials'] as const) {
      const historical = state === 'awaiting-credentials'
      const wrapper = render(state, !historical)
      expect(wrapper.find('.credential-status').text()).to.equal(
        'agent.credentialCard.' + (historical ? 'error' : state),
      )
      expect(wrapper.find('.approval').exists()).to.equal(false)
      expect(wrapper.html()).not.to.contain('private-')
      wrapper.destroy()
    }
  })
})
