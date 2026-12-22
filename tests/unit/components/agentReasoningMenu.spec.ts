import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import VueRouter from 'vue-router'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import { AGENT_REASONING_LEVELS, DEFAULT_AGENT_REASONING, type AgentReasoning } from '@/utils/ai/reasoning'

const mountMenu = (model: string, agentReasoning: AgentReasoning = DEFAULT_AGENT_REASONING) => {
  const localVue = createLocalVue()
  localVue.use(VueRouter)
  const actions: unknown[][] = []
  // Keep the real panel and composer together without starting conversation services.
  const wrapper = mount(
    { ...(AgentPanel as any).options, created: [] },
    {
      localVue,
      router: new VueRouter({ mode: 'abstract' }),
      sync: false,
      stubs: { AgentHeader: true, AgentMessages: true, AgentContextMeter: true, AiProviderIcon: true },
      mocks: {
        $t: (key: string) => key,
        $store: {
          getters: { model, agentReasoning, agentPermissionMode: 'ask', activeConnection: {} },
          dispatch: (...args: unknown[]) => actions.push(args),
        },
      },
    },
  )
  const select = wrapper.find('[data-test="reasoning-select"]')
  const levels = () => Array.from((select.element as HTMLSelectElement).options, (option) => option.value)
  return { wrapper, select, levels, actions }
}

describe('Agent reasoning menu', () => {
  it('keeps the original provider menu without offering retired presets', () => {
    for (const [model, provider] of [
      ['gpt-4o', 'OpenAI'],
      ['deployment-gpt-4o', 'Azure OpenAI'],
      ['claude-opus-4-6', 'Anthropic'],
    ]) {
      const { wrapper } = mountMenu(model)
      const menu = wrapper.find('[data-test="model-menu"]')
      expect(menu.find('.menu-title').text()).to.equal(provider)
      const offered = menu.findAll('.model-list button').wrappers.map((button) => button.text())
      expect(offered).not.to.be.empty
      expect(offered).not.to.include(wrapper.find('.model-label').text())
      wrapper.destroy()
    }
  })

  it('offers all levels on custom models and saves the level selected in the composer', () => {
    const { wrapper, select, levels, actions } = mountMenu('my-custom-model')
    expect(levels()).to.deep.equal(AGENT_REASONING_LEVELS)
    expect((select.element as HTMLSelectElement).value).to.equal(DEFAULT_AGENT_REASONING)
    expect(wrapper.find('.model-level').exists()).to.equal(false)
    select.setValue('high')
    expect(actions).to.deep.equal([['SET_AGENT_REASONING', { agentReasoning: 'high' }]])
    wrapper.destroy()
  })

  it('shows the closest supported level in the menu and next to the model without changing the preference', () => {
    const { wrapper, select, levels, actions } = mountMenu('gemini-3.6-flash', 'max')
    expect(levels()).to.deep.equal(['provider-default', 'low', 'medium', 'high'])
    expect((select.element as HTMLSelectElement).value).to.equal('high')
    expect(wrapper.find('.model-level').text()).to.include('agent.reasoning.high')
    expect(actions).to.be.empty
    wrapper.destroy()
  })

  it('hides both the setting and the displayed level for a model without adjustable reasoning', () => {
    const { wrapper, select } = mountMenu('gpt-5.4', 'high')
    expect(select.exists()).to.equal(false)
    expect(wrapper.find('.model-level').exists()).to.equal(false)
    wrapper.destroy()
  })
})
