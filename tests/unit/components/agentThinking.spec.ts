import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import AgentThinking from '@/components/agent/AgentThinking.vue'
import { REASONING_AUTO_CLOSE_DELAY } from '@/utils/ai/agent/timing'

describe('AgentThinking', () => {
  it('opens automatically with shimmer while streaming and collapses after the delay', async () => {
    const wrapper = mount(AgentThinking, {
      localVue: createLocalVue(),
      sync: false,
      propsData: {
        reasoning: '**Step 1:** inspect broker',
        isStreaming: true,
        startedAt: Date.now() - 2000,
      },
    })
    await wrapper.vm.$nextTick()

    expect(wrapper.find('.reasoning').classes()).to.include('is-open')
    expect(wrapper.find('.reasoning-label').classes()).to.include('shimmer')
    expect(wrapper.find('.reasoning-body strong').text()).to.equal('Step 1:')
    expect(wrapper.find('.reasoning-icon').exists()).to.equal(true)

    wrapper.setProps({ isStreaming: false, finishedAt: Date.now() })
    await wrapper.vm.$nextTick()
    // Remains open briefly during the auto-close delay
    expect(wrapper.find('.reasoning').classes()).to.include('is-open')

    await new Promise((resolve) => setTimeout(resolve, REASONING_AUTO_CLOSE_DELAY + 60))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.reasoning').classes()).to.not.include('is-open')
    // The spinner shows progress only; a finished row is just its label
    expect(wrapper.find('.reasoning-icon').exists()).to.equal(false)
    wrapper.destroy()
  })

  it('respects manual toggle over automatic collapse', async () => {
    const wrapper = mount(AgentThinking, {
      localVue: createLocalVue(),
      sync: false,
      propsData: {
        reasoning: 'Thinking details',
        isStreaming: true,
        startedAt: Date.now(),
      },
    })
    await wrapper.vm.$nextTick()

    // User manually toggles closed then open
    await wrapper.find('[data-test="reasoning-trigger"]').trigger('click')
    await wrapper.find('[data-test="reasoning-trigger"]').trigger('click')
    expect(wrapper.find('.reasoning').classes()).to.include('is-open')

    wrapper.setProps({ isStreaming: false, finishedAt: Date.now() + 1000 })
    await new Promise((resolve) => setTimeout(resolve, REASONING_AUTO_CLOSE_DELAY + 60))
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.reasoning').classes()).to.include('is-open')
    wrapper.destroy()
  })
})
