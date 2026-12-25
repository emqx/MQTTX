import '../mocks/browserStorage'
import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import Vuex from 'vuex'
import AgentThinking from '@/components/agent/AgentThinking.vue'
import app from '@/store/modules/app'
import getters from '@/store/getter'

const ElectronStore = require('electron-store')

describe('AgentThinking', () => {
  const open = (display: App['agentThinkingDisplay'], isStreaming = true) => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    const state = { ...app.state, agentThinkingDisplay: display }
    return mount(AgentThinking, {
      localVue,
      store: new Vuex.Store({ modules: { app: { ...app, state } }, getters } as any),
      sync: false,
      propsData: { reasoning: '**Step 1:** inspect broker', isStreaming, startedAt: Date.now() - 2000 },
    })
  }
  const isOpen = (wrapper: ReturnType<typeof open>) => wrapper.find('.reasoning').classes().includes('is-open')

  it('is normal by default and saves another choice', () => {
    expect(app.state.agentThinkingDisplay).to.equal('normal')
    const writes: unknown[][] = []
    const originalSet = ElectronStore.prototype.set
    ElectronStore.prototype.set = (...args: unknown[]) => writes.push(args)
    const state = { ...app.state } as App
    const commit = (type: string, value: unknown) => (app.mutations as any)[type](state, value)
    try {
      app.actions.SET_AGENT_THINKING_DISPLAY({ commit }, { agentThinkingDisplay: 'verbose' } as App)
    } finally {
      ElectronStore.prototype.set = originalSet
    }
    expect(state.agentThinkingDisplay).to.equal('verbose')
    expect(writes).to.deep.equal([['settings.agentThinkingDisplay', 'verbose']])
  })

  it('shows one line with the progress in the normal display, and the thinking after a click', async () => {
    const wrapper = open('normal')
    expect(isOpen(wrapper)).to.equal(false)
    expect(wrapper.find('.reasoning-body').exists()).to.equal(false)
    expect(wrapper.find('.reasoning-label').classes()).to.include('shimmer')
    expect(wrapper.find('.reasoning-icon').exists()).to.equal(true)

    wrapper.find('[data-test="reasoning-trigger"]').trigger('click')
    await wrapper.vm.$nextTick()
    expect(isOpen(wrapper)).to.equal(true)
    expect(wrapper.find('.reasoning-body strong').text()).to.equal('Step 1:')

    // What the user opened stays open when the thinking ends; the spinner goes
    wrapper.setProps({ isStreaming: false, finishedAt: Date.now() })
    await wrapper.vm.$nextTick()
    expect(isOpen(wrapper)).to.equal(true)
    expect(wrapper.find('.reasoning-icon').exists()).to.equal(false)
    wrapper.destroy()
  })

  it('shows the thinking of running and earlier replies in the verbose display, until the user closes it', async () => {
    for (const isStreaming of [true, false]) {
      const wrapper = open('verbose', isStreaming)
      expect(isOpen(wrapper)).to.equal(true)
      expect(wrapper.find('.reasoning-body strong').text()).to.equal('Step 1:')

      wrapper.find('[data-test="reasoning-trigger"]').trigger('click')
      await wrapper.vm.$nextTick()
      expect(isOpen(wrapper)).to.equal(false)
      wrapper.destroy()
    }
  })
})
