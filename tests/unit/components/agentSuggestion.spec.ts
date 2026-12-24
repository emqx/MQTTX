import '../mocks/browserStorage'
import { expect } from 'chai'
import { createLocalVue, shallowMount } from '@vue/test-utils'
import Vue from 'vue'
import AgentComposer from '@/components/agent/AgentComposer.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import app from '@/store/modules/app'
import type { AgentMessage } from '@/types/agent'

const Store = require('electron-store')

const reply = (id: string, toolName: string): AgentMessage => ({
  id,
  role: 'assistant',
  content: 'Done',
  parts: [{ type: 'tool', toolCallId: `${id}-tool`, toolName, input: {}, state: 'done', output: {} }],
})

describe('Agent suggestion in the input', () => {
  it('is off by default and saves the switch', () => {
    expect(app.state.agentSuggestion).to.equal(false)
    const state = { ...app.state, allConnections: [] }
    const writes: unknown[][] = []
    const originalSet = Store.prototype.set
    Store.prototype.set = (...args: unknown[]) => writes.push(args)
    try {
      const commit = (name: 'SET_AGENT_SUGGESTION', value: boolean) => app.mutations[name](state, value)
      app.actions.SET_AGENT_SUGGESTION({ commit }, { agentSuggestion: true } as App)
    } finally {
      Store.prototype.set = originalSet
    }
    expect(state.agentSuggestion).to.equal(true)
    expect(writes).to.deep.equal([['settings.agentSuggestion', true]])
  })

  it('replaces the default placeholder unless a reply is running', async () => {
    const wrapper = shallowMount(AgentComposer, {
      localVue: createLocalVue(),
      sync: false,
      propsData: { model: 'deepseek-flash' },
      mocks: { $t: (key: string, values?: { suggestion: string }) => [key, values?.suggestion].join(' ').trim() },
    })
    const placeholder = () => wrapper.find('textarea').attributes('placeholder')
    expect(placeholder()).to.equal('agent.composerPlaceholder')

    wrapper.setProps({ suggestion: 'inspectTopics' })
    await wrapper.vm.$nextTick()
    expect(placeholder()).to.equal('agent.composerSuggestion agent.followUps.inspectTopics')

    wrapper.setProps({ disabled: true })
    await wrapper.vm.$nextTick()
    expect(placeholder()).to.equal('agent.composerPlaceholder')
    wrapper.destroy()
  })

  it('is filled in by Tab without being sent, and only while the empty input shows it', async () => {
    const wrapper = shallowMount(AgentComposer, {
      localVue: createLocalVue(),
      sync: false,
      propsData: { model: 'deepseek-flash' },
      mocks: { $t: (key: string) => key },
    })
    const textarea = wrapper.find('textarea')
    const input = textarea.element as HTMLTextAreaElement
    const press = async (options = {}) => {
      const event = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true, ...options })
      input.dispatchEvent(event)
      await wrapper.vm.$nextTick()
      await wrapper.vm.$nextTick()
      return event.defaultPrevented
    }
    expect(await press()).to.equal(false)

    wrapper.setProps({ suggestion: 'inspectTopics' })
    await wrapper.vm.$nextTick()
    expect(await press({ shiftKey: true })).to.equal(false)
    expect(input.value).to.equal('')
    expect(await press()).to.equal(true)
    expect(input.value).to.equal('agent.followUps.inspectTopics')
    expect(wrapper.emitted().input.map(([value]) => value)).to.deep.equal(['agent.followUps.inspectTopics'])
    expect(wrapper.emitted().send).to.equal(undefined)

    textarea.setValue('My own question')
    expect(await press()).to.equal(false)
    expect(input.value).to.equal('My own question')
    wrapper.destroy()
  })

  it('only changes with a new reply', async () => {
    const { computed, methods, watch } = (AgentPanel as any).options
    const panel: any = new Vue({
      data: {
        messages: [] as AgentMessage[],
        suggestion: '',
        currentConnectionName: 'Demo',
        currentConnected: true,
      },
      computed: { lastReply: computed.lastReply },
      watch: { 'lastReply.id': watch['lastReply.id'] },
      methods: { refreshSuggestion: methods.refreshSuggestion },
    })

    panel.messages.push(reply('a1', 'list_connections'))
    await panel.$nextTick()
    expect(panel.suggestion).to.equal('cliCommand')

    panel.currentConnected = false
    panel.messages.push({ id: 'u1', role: 'user', content: 'Publish' })
    await panel.$nextTick()
    expect(panel.suggestion).to.equal('cliCommand')

    panel.messages.push(reply('a2', 'publish'))
    await panel.$nextTick()
    expect(panel.suggestion).to.equal('inspectTopics')

    panel.messages = []
    await panel.$nextTick()
    expect(panel.suggestion).to.equal('')
    panel.$destroy()
  })
})
