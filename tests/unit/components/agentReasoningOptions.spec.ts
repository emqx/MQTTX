import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import AgentReasoningOptions from '@/components/agent/AgentReasoningOptions.vue'
import type { AgentReasoning } from '@/utils/ai/reasoning'

const mountOptions = (model: string, value: AgentReasoning, disabled = false) =>
  mount(AgentReasoningOptions, {
    propsData: { model, value, disabled },
    mocks: { $t: (key: string) => key },
    sync: false,
  })

describe('Agent reasoning options', () => {
  it('adapts to the model without overwriting the saved preference', async () => {
    const wrapper = mountOptions('gpt-5.2', 'medium')
    const levels = () =>
      Array.from(wrapper.element.querySelectorAll<HTMLInputElement>('input[type=radio]'), (r) => r.value)
    const selected = () => wrapper.element.querySelector<HTMLInputElement>('input:checked')?.value
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'medium', 'high', 'max'])
    expect(selected()).to.equal('medium')

    wrapper.setProps({ model: 'deepseek-flash' })
    await wrapper.vm.$nextTick()
    expect(levels()).to.deep.equal(['provider-default', 'none', 'low', 'high', 'max'])
    expect(selected()).to.equal('high')

    wrapper.setProps({ model: 'gpt-5.2' })
    await wrapper.vm.$nextTick()
    expect(selected()).to.equal('medium')
    expect(wrapper.emitted().change).to.equal(undefined)
    wrapper.destroy()
  })

  it('offers Auto, Off and On in one group and saves On as high', () => {
    const wrapper = mountOptions('mistral-medium-latest', 'provider-default')
    const group = wrapper.find('[role="radiogroup"]')
    expect(group.findAll('label').wrappers.map((label) => label.text())).to.deep.equal([
      'agent.reasoning.auto',
      'agent.reasoning.off',
      'agent.reasoning.on',
    ])
    group.find('input[value="high"]').setChecked()
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('disables every option when the Agent is off', () => {
    const wrapper = mountOptions('gpt-5.2', 'high', true)
    expect(wrapper.findAll('input[type=radio]:disabled').length).to.equal(6)
    wrapper.destroy()
  })
})
