import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import Vuex from 'vuex'
import AgentMessages from '@/components/agent/AgentMessages.vue'
import type { AgentMessage, AgentToolState } from '@/types/agent'

const endpoint = 'wss://broker.example:8084/<b>mqtt</b>'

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
        credentials: { endpoint },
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

describe('Agent credential card', () => {
  it('shows the target as plain text and routes both actions to the live tool', () => {
    const wrapper = render('awaiting-credentials')
    expect(wrapper.find('code').text()).to.equal(endpoint)
    expect(wrapper.find('b').exists()).to.equal(false)
    expect(wrapper.text()).to.contain('agent.credentialCard.private')
    expect(wrapper.html()).not.to.contain('private-')
    wrapper.find('.btn.primary').trigger('click')
    wrapper.find('.btn.text').trigger('click')
    expect(wrapper.emitted().credentials).to.deep.equal([
      [{ toolCallId: 'request', action: 'open' }],
      [{ toolCallId: 'request', action: 'cancel' }],
    ])
    expect(wrapper.emitted().approve).to.equal(undefined)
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
