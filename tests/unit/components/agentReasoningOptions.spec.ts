import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import { Option, Select } from 'element-ui'
import AgentReasoningOptions from '@/components/agent/AgentReasoningOptions.vue'
import type { AgentReasoning } from '@/utils/ai/reasoning'

const mountOptions = (model: string, value: AgentReasoning, disabled = false) => {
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
  const select = () => wrapper.find({ name: 'ElSelect' })
  const levels = () =>
    select()
      .findAll({ name: 'ElOption' })
      .wrappers.map((option) => option.props('value'))
  return { wrapper, select, levels }
}

describe('Agent reasoning options', () => {
  it('shows the effective level without overwriting the saved preference when switching models', async () => {
    const { wrapper, select, levels } = mountOptions('gpt-5.2', 'medium')
    expect(wrapper.find('input').attributes('id')).to.equal('agent-reasoning')
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'medium', 'high', 'max'])
    expect(select().props('value')).to.equal('medium')

    wrapper.setProps({ model: 'deepseek-flash' })
    await wrapper.vm.$nextTick()
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'high', 'max'])
    expect(select().props('value')).to.equal('high')

    wrapper.setProps({ model: 'gpt-5.2' })
    await wrapper.vm.$nextTick()
    expect(select().props('value')).to.equal('medium')
    expect(wrapper.emitted().change).to.equal(undefined)

    // A model switch can remove and then reinsert Medium between Low and High.
    const input = wrapper.find('input')
    input.trigger('click')
    select().findAll({ name: 'ElOption' }).at(3).trigger('mouseenter')
    input.trigger('keydown.down')
    input.trigger('keydown.enter')
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('offers Auto, Off and On for toggle models and saves On as high', async () => {
    const { wrapper, select } = mountOptions('mistral-medium-latest', 'provider-default')
    const options = select().findAll({ name: 'ElOption' })
    expect(options.wrappers.map((option) => option.text())).to.deep.equal([
      'agent.reasoning.auto',
      'agent.reasoning.off',
      'agent.reasoning.on',
    ])
    options.at(2).trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('keeps Auto available on models without Off and disables the picker when the Agent is off', () => {
    const { wrapper, select, levels } = mountOptions('gemini-3.6-flash', 'provider-default', true)
    expect(select().props('disabled')).to.equal(true)
    expect(select().props('value')).to.equal('provider-default')
    expect(levels()).to.deep.equal(['provider-default', 'low', 'medium', 'high'])
    wrapper.destroy()
  })
})
