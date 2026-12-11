import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import AgentCodeBlock from '@/components/agent/AgentCodeBlock.vue'

describe('AgentCodeBlock', () => {
  it('renders language header, terminal styling and emits insert', async () => {
    const wrapper = mount(AgentCodeBlock, {
      localVue: createLocalVue(),
      sync: false,
      propsData: {
        code: 'mqttx pub -t demo/1 -m "hello"',
        language: 'bash',
        closed: true,
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.agent-code-block').classes()).to.include('is-terminal')
    expect(wrapper.find('.code-lang-label').text()).to.equal('Shell')

    await wrapper.find('[data-test="code-insert"]').trigger('click')
    expect(wrapper.emitted('insert')?.[0]).to.deep.equal(['mqttx pub -t demo/1 -m "hello"'])
    wrapper.destroy()
  })

  it('collapses long closed code blocks and expands on click', async () => {
    const longCode = Array.from({ length: 45 }, (_, i) => `const line${i} = ${i}`).join('\n')
    const wrapper = mount(AgentCodeBlock, {
      localVue: createLocalVue(),
      sync: false,
      propsData: {
        code: longCode,
        language: 'javascript',
        closed: true,
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.agent-code-block').classes()).to.include('is-collapsed')
    await wrapper.find('.code-expand-btn').trigger('click')
    expect(wrapper.find('.agent-code-block').classes()).to.not.include('is-collapsed')
    wrapper.destroy()
  })
})
