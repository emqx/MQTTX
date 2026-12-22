import { expect } from 'chai'
import { mount } from '@vue/test-utils'
import { Option, Select } from 'element-ui'
import Vue from 'vue'
import type { AgentReasoning } from '@/utils/ai/reasoning'
import AgentReasoningOptions from '@/components/agent/AgentReasoningOptions.vue'

describe('Agent reasoning settings', () => {
  let originalAsync: boolean

  // ElSelect registers options before Test Utils applies sync: false.
  before(() => {
    originalAsync = Vue.config.async
    Vue.config.async = true
  })
  after(() => {
    Vue.config.async = originalAsync
  })

  const mountSelect = (model: string, value: AgentReasoning) =>
    mount(AgentReasoningOptions, {
      components: { ElSelect: Select, ElOption: Option },
      propsData: { model, value },
      attrs: { id: 'agent-reasoning' },
      mocks: { $t: (key: string) => key },
      stubs: false,
      sync: false,
    })

  it('restores the saved level and keyboard order when Medium becomes available again', async () => {
    const wrapper = mountSelect('gpt-5.2', 'medium')
    const label = () => (wrapper.find('input').element as HTMLInputElement).value
    wrapper.setProps({ model: 'deepseek-flash' })
    await wrapper.vm.$nextTick()
    expect(label()).to.equal('agent.reasoning.high')

    wrapper.setProps({ model: 'gpt-5.2' })
    await wrapper.vm.$nextTick()
    expect(label()).to.equal('agent.reasoning.medium')
    expect(wrapper.emitted().change).to.equal(undefined)

    const field = wrapper.find('#agent-reasoning')
    field.trigger('click')
    wrapper.findAll('li').at(3).trigger('mouseenter')
    field.trigger('keydown.down')
    field.trigger('keydown.enter')
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.destroy()
  })

  it('saves On as high and respects the Agent switch', async () => {
    const wrapper = mountSelect('mistral-medium-latest', 'provider-default')
    const on = wrapper.findAll('li').at(2)
    expect(on.text()).to.equal('agent.reasoning.on')
    on.trigger('click')
    expect(wrapper.emitted().change).to.deep.equal([['high']])
    wrapper.setProps({ disabled: true })
    await wrapper.vm.$nextTick()
    expect((wrapper.find('input').element as HTMLInputElement).disabled).to.equal(true)
    wrapper.destroy()
  })
})
