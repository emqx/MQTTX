import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import AgentCodeBlock from '@/components/agent/AgentCodeBlock.vue'

describe('AgentCodeBlock', () => {
  it('offers copy and word wrap for both terminal snippets and file previews', async () => {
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

    expect(wrapper.findAll('.code-actions button')).to.have.length(2)
    expect(wrapper.find('[data-test="code-copy"]').exists()).to.equal(true)
    await wrapper.find('[aria-pressed="false"]').trigger('click')
    expect(wrapper.classes()).to.include('is-wrapped')

    wrapper.setProps({ filename: 'example.sh' })
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.code-lang-label').text()).to.equal('example.sh')
    expect(wrapper.findAll('.code-actions button')).to.have.length(2)
    expect(wrapper.find('[data-test="code-copy"]').exists()).to.equal(true)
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
