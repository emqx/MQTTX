import '../mocks/browserStorage'
import { expect } from 'chai'
import { createLocalVue, shallowMount } from '@vue/test-utils'
import AgentComposer from '@/components/agent/AgentComposer.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import app from '@/store/modules/app'

const Store = require('electron-store')

const suggestion = 'Publish a test message to factory/line1/temp'

/** A composer as the panel mounts it, without a suggestion */
const mountComposer = () =>
  shallowMount(AgentComposer, {
    localVue: createLocalVue(),
    sync: false,
    propsData: { model: 'deepseek-flash' },
    mocks: { $t: (key: string) => key },
  })

describe('Agent suggestion in the input', () => {
  it('is on by default and saves the switch', () => {
    expect(app.state.agentSuggestion).to.equal(true)
    const state = { ...app.state, allConnections: [] }
    const writes: unknown[][] = []
    const originalSet = Store.prototype.set
    Store.prototype.set = (...args: unknown[]) => writes.push(args)
    try {
      const commit = (name: 'SET_AGENT_SUGGESTION', value: boolean) => app.mutations[name](state, value)
      app.actions.SET_AGENT_SUGGESTION({ commit }, { agentSuggestion: false } as App)
    } finally {
      Store.prototype.set = originalSet
    }
    expect(state.agentSuggestion).to.equal(false)
    expect(writes).to.deep.equal([['settings.agentSuggestion', false]])
  })

  it('replaces the default placeholder unless a reply is running', async () => {
    const wrapper = mountComposer()
    const placeholder = () => wrapper.find('textarea').attributes('placeholder')
    expect(placeholder()).to.equal('agent.composerPlaceholder')

    wrapper.setProps({ suggestion })
    await wrapper.vm.$nextTick()
    expect(placeholder()).to.equal(suggestion)

    wrapper.setProps({ disabled: true })
    await wrapper.vm.$nextTick()
    expect(placeholder()).to.equal('agent.composerPlaceholder')
    wrapper.destroy()
  })

  it('is filled in by Tab without being sent, and only while the empty input shows it', async () => {
    const wrapper = mountComposer()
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

    wrapper.setProps({ suggestion })
    await wrapper.vm.$nextTick()
    expect(await press({ shiftKey: true })).to.equal(false)
    expect(input.value).to.equal('')
    expect(await press()).to.equal(true)
    expect(input.value).to.equal(suggestion)
    expect(wrapper.emitted().input.map(([value]) => value)).to.deep.equal([suggestion])
    expect(wrapper.emitted().send).to.equal(undefined)

    textarea.setValue('My own question')
    expect(await press()).to.equal(false)
    expect(input.value).to.equal('My own question')
    wrapper.destroy()
  })

  it('can be requested again after the text was sent, because sending empties the input', async () => {
    const wrapper: any = mountComposer()
    wrapper.find('textarea').setValue('My own question')
    wrapper.vm.send()
    await wrapper.vm.$nextTick()
    const typed = wrapper.emitted().input.map(([value]: string[]) => value)
    expect(typed).to.deep.equal(['My own question', ''])
    wrapper.destroy()
  })

  it('is only requested while the setting is on and the input is empty, and dropped once another reply has started', async () => {
    const { refreshSuggestion } = (AgentPanel as any).options.methods
    const messages = [{ id: 'a1', role: 'assistant', content: 'Subscribed' }]
    const requests: unknown[] = []
    let answer: Promise<string> = Promise.resolve(suggestion)
    const aiAgent = {
      suggestFollowUp: (sent: unknown) => {
        requests.push(sent)
        return answer
      },
    }
    const warnings: string[] = []
    const panel: any = { agentSuggestion: false, aiAgent, messages, suggestion: '' }
    panel.$log = { warn: (text: string) => warnings.push(text) }

    await refreshSuggestion.call(panel)
    await refreshSuggestion.call({ ...panel, agentSuggestion: true, isResponseStream: true })
    await refreshSuggestion.call({ ...panel, agentSuggestion: true, currentPublishMsg: 'My own question' })
    expect(requests).to.have.length(0)

    panel.agentSuggestion = true
    await refreshSuggestion.call(panel)
    expect(requests).to.deep.equal([messages])
    expect(panel.suggestion).to.equal(suggestion)

    panel.suggestion = ''
    const late = refreshSuggestion.call(panel)
    panel.aiAgent = {}
    await late
    expect(panel.suggestion).to.equal('')

    panel.aiAgent = aiAgent
    answer = Promise.reject(new Error('Rate limited'))
    await refreshSuggestion.call(panel)
    expect(panel.suggestion).to.equal('')
    expect(warnings).to.have.length(1)
  })
})
