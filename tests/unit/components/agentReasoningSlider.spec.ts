import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import AgentReasoningSlider from '@/components/agent/AgentReasoningSlider.vue'
import type { AgentReasoning } from '@/utils/ai/reasoning'

const mountSlider = (model: string, value: AgentReasoning, disabled = false) =>
  mount(AgentReasoningSlider, {
    propsData: { model, value, disabled },
    mocks: { $t: (key: string) => key },
    sync: false,
  })

describe('Agent reasoning slider', () => {
  it('adapts the stops to the model without overwriting the saved level', async () => {
    const wrapper = mountSlider('gpt-5.2', 'medium')
    const slider = () => wrapper.find('input[type=range]')
    expect(slider().attributes('max')).to.equal('5')

    wrapper.setProps({ model: 'deepseek-flash' })
    await wrapper.vm.$nextTick()
    expect(slider().attributes('max')).to.equal('4')
    expect(slider().attributes('aria-valuetext')).to.equal('agent.reasoning.high')

    wrapper.setProps({ model: 'gpt-5.2' })
    await wrapper.vm.$nextTick()
    expect(slider().attributes('aria-valuetext')).to.equal('agent.reasoning.medium')
    expect(wrapper.emitted().change).to.equal(undefined)
    wrapper.destroy()
  })

  it('previews Auto, Off and On and commits On as high only on change', async () => {
    const wrapper = mountSlider('mistral-medium-latest', 'provider-default')
    const slider = wrapper.find('input[type=range]')
    expect(slider.attributes('max')).to.equal('2')
    expect(slider.attributes('aria-valuetext')).to.equal('agent.reasoning.auto')
    slider.setValue('1')
    await wrapper.vm.$nextTick()
    expect(slider.attributes('aria-valuetext')).to.equal('agent.reasoning.off')
    slider.setValue('2')
    await wrapper.vm.$nextTick()
    expect(slider.attributes('aria-valuetext')).to.equal('agent.reasoning.on')
    expect(wrapper.emitted().change).to.equal(undefined)
    slider.trigger('change')
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('disables the slider when the Agent is off', () => {
    const wrapper = mountSlider('gpt-5.2', 'high', true)
    expect((wrapper.find('input[type=range]').element as HTMLInputElement).disabled).to.equal(true)
    wrapper.destroy()
  })
})
