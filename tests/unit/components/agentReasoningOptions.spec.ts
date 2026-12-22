import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import { Option, Select } from 'element-ui'
import Vue from 'vue'
import AgentReasoningOptions from '@/components/agent/AgentReasoningOptions.vue'
import type { AgentReasoning } from '@/utils/ai/reasoning'

const mountOptions = async (model: string, value: AgentReasoning, disabled = false) => {
  const localVue = createLocalVue()
  localVue.component('ElSelect', Select)
  localVue.component('ElOption', Option)
  const wrapper = mount(AgentReasoningOptions, {
    localVue,
    // ElSelectDropdown needs its real ElSelect parent through Vue's transition.
    stubs: false,
    attrs: { id: 'agent-reasoning' },
    propsData: { model, value, disabled },
    mocks: { $t: (key: string) => key },
    sync: false,
  })
  await wrapper.vm.$nextTick()
  const options = () => wrapper.findAll({ name: 'ElOption' })
  const levels = () => options().wrappers.map((option) => option.props('value'))
  const input = () => wrapper.find('input#agent-reasoning').element as HTMLInputElement
  return { wrapper, input, options, levels }
}

describe('Agent reasoning options', () => {
  let originalAsync: boolean

  // ElSelect registers options before its input mounts. Test Utils applies sync: false only after mounting.
  beforeEach(() => {
    originalAsync = Vue.config.async
    Vue.config.async = true
  })

  afterEach(() => {
    Vue.config.async = originalAsync
  })

  it('shows the effective level without overwriting the saved preference when switching models', async () => {
    const { wrapper, input, options, levels } = await mountOptions('gpt-5.2', 'medium')
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'medium', 'high', 'max'])
    expect(input().value).to.equal('agent.reasoning.medium')

    wrapper.setProps({ model: 'deepseek-flash' })
    await wrapper.vm.$nextTick()
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'high', 'max'])
    expect(input().value).to.equal('agent.reasoning.high')

    wrapper.setProps({ model: 'gpt-5.2' })
    await wrapper.vm.$nextTick()
    expect(input().value).to.equal('agent.reasoning.medium')
    expect(wrapper.emitted().change).to.equal(undefined)

    // A model switch can remove and then reinsert Medium between Low and High.
    const field = wrapper.find('input')
    field.trigger('click')
    options().at(3).trigger('mouseenter')
    field.trigger('keydown.down')
    field.trigger('keydown.enter')
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('offers Auto, Off and On for toggle models and saves On as high', async () => {
    const { wrapper, options } = await mountOptions('mistral-medium-latest', 'provider-default')
    expect(options().wrappers.map((option) => option.text())).to.deep.equal([
      'agent.reasoning.auto',
      'agent.reasoning.off',
      'agent.reasoning.on',
    ])
    options().at(2).trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('keeps Auto available on models without Off and disables the picker when the Agent is off', async () => {
    const { wrapper, input, levels } = await mountOptions('gemini-3.6-flash', 'provider-default', true)
    expect(input().disabled).to.equal(true)
    expect(input().value).to.equal('agent.reasoning.auto')
    expect(levels()).to.deep.equal(['provider-default', 'low', 'medium', 'high'])
    wrapper.destroy()
  })
})
