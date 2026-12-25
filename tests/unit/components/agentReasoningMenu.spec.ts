import { expect } from 'chai'
import { mount, shallowMount } from '@vue/test-utils'
import AgentComposer from '@/components/agent/AgentComposer.vue'
import { DEFAULT_AGENT_REASONING, type AgentReasoning } from '@/utils/ai/reasoning'

const mountComposer = (model: string, agentReasoning: AgentReasoning = DEFAULT_AGENT_REASONING) =>
  shallowMount(AgentComposer, {
    propsData: { model, agentReasoning },
    mocks: { $t: (key: string) => key },
    sync: false,
  })

describe('Agent model menu', () => {
  it('shows current presets for the saved provider without listing retired models', () => {
    for (const [model, provider] of [
      ['gpt-4o', 'OpenAI'],
      ['deployment-gpt-4o', 'Azure OpenAI'],
      ['claude-opus-4-6', 'Anthropic'],
    ]) {
      const wrapper = mountComposer(model)
      const menu = wrapper.find('[data-test="model-menu"]')
      expect(menu.find('.menu-title').text()).to.equal(provider)
      const offered = menu.findAll('.model-list button').wrappers.map((button) => button.text())
      expect(offered).not.to.be.empty
      expect(offered).not.to.include(wrapper.find('.model-label').text())
      wrapper.destroy()
    }
  })

  it('shows the brand icon of the current model next to its name', () => {
    const icon = (model: string) => {
      const wrapper = mount(AgentComposer, { propsData: { model }, mocks: { $t: (key: string) => key }, sync: false })
      const exists = wrapper.find('button.model .ai-provider-icon').exists()
      wrapper.destroy()
      return exists
    }
    expect(['deepseek-flash', 'gpt-4o', 'my-claude-proxy', 'my-custom-model'].map(icon)).to.deep.equal([
      true,
      true,
      true,
      false,
    ])
  })

  it('keeps settings and reasoning available for a custom model', () => {
    const wrapper = mountComposer('my-custom-model')
    expect(wrapper.find('.model-level').exists()).to.equal(false)
    wrapper.find('[data-test="reasoning-select"]').setValue('high')
    expect(wrapper.emitted('update:agentReasoning')).to.deep.equal([['high']])
    wrapper.find('[aria-label="agent.modelSettings"]').trigger('click')
    expect(wrapper.emitted('open-settings')).to.have.length(1)
    wrapper.destroy()
  })

  it('shows the effective level only for adjustable models and preserves the preference', async () => {
    const wrapper = mountComposer('gemini-3.6-flash', 'max')
    expect(wrapper.find('.model-level').text()).to.include('agent.reasoning.high')
    expect((wrapper.find('[data-test="reasoning-select"]').element as HTMLSelectElement).value).to.equal('high')

    wrapper.setProps({ model: 'gpt-5.4' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[data-test="reasoning-select"]').exists()).to.equal(false)
    expect(wrapper.find('.model-level').exists()).to.equal(false)
    expect(wrapper.emitted('update:agentReasoning')).to.equal(undefined)
    wrapper.destroy()
  })
})
