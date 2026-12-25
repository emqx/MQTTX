import '../mocks/browserStorage'
import { expect } from 'chai'
import Vuex, { Store } from 'vuex'
import { Col, Divider, Input, Row } from 'element-ui'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue, { type CreateElement } from 'vue'
import AgentInstructionsSettings from '@/components/agent/AgentInstructionsSettings.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import settingsTexts from '@/lang/settings'
import app from '@/store/modules/app'
import getters from '@/store/getter'
import { normalizeAgentInstructions, type AgentInstructions } from '@/utils/ai/agent/instructions'

const ElectronStore = require('electron-store')
/** The dropdown of the real select and the tooltip need a browser */
const Select = { name: 'ElSelect', props: ['value', 'disabled'], render: (h: CreateElement) => h('div') }
const Tooltip = { name: 'ElTooltip', render: (h: CreateElement) => h('span') }

describe('Agent reply preset and custom instructions in the settings', () => {
  const originalSet = ElectronStore.prototype.set
  let writes: unknown[][]
  let store: Store<State>
  let wrapper: Wrapper<Vue>

  /** Mounts the rows over the real store module, with the value a user has on disk */
  const open = (onDisk?: unknown, disabled = false) => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    for (const component of [Col, Divider, Input, Row, Select, Tooltip] as any[]) {
      localVue.component(component.name, component)
    }
    const state = { ...app.state, agentInstructions: normalizeAgentInstructions(onDisk) }
    store = new Vuex.Store({ modules: { app: { ...app, state } }, getters } as any)
    wrapper = mount(AgentInstructionsSettings, {
      localVue,
      store,
      sync: false,
      propsData: { disabled },
      mocks: { $t: (key: string) => key },
    })
  }
  const field = () => wrapper.find('textarea')
  const saved = (): AgentInstructions => store.getters.agentInstructions

  beforeEach(() => {
    writes = []
    ElectronStore.prototype.set = (...args: unknown[]) => writes.push(args)
  })

  afterEach(() => {
    wrapper.destroy()
    ElectronStore.prototype.set = originalSet
  })

  it('shows the concise preset and an empty field to a user without a saved value', () => {
    open()
    expect(wrapper.find(Select).props('value')).to.equal('concise')
    expect((field().element as HTMLTextAreaElement).value).to.equal('')
    expect(field().attributes('maxlength')).to.equal('2000')
    expect(wrapper.find('label[for]').attributes('for')).to.equal(field().attributes('id'))
  })

  it('has a label and a hint for every preset', () => {
    open()
    const { presets } = wrapper.vm as unknown as { presets: string[] }
    expect(settingsTexts.agentReplyPresets).to.have.all.keys(presets)
    expect(settingsTexts.agentReplyPresetHints).to.have.all.keys(presets)
  })

  it('saves a chosen preset at once and leaves the text of the user alone', () => {
    open({ preset: 'concise', text: 'Answer in tables.' })
    wrapper.find(Select).vm.$emit('change', 'embodiedAI')
    const value = { preset: 'embodiedAI', text: 'Answer in tables.' }
    expect(saved()).to.deep.equal(value)
    expect(writes).to.deep.equal([['settings.agentInstructions', value]])
  })

  it('saves the text when the field is left and leaves the preset alone', async () => {
    open({ preset: 'professional' })
    field().setValue('Answer in tables.')
    await wrapper.vm.$nextTick()
    expect(writes).to.deep.equal([])

    field().trigger('change')
    expect(saved()).to.deep.equal({ preset: 'professional', text: 'Answer in tables.' })
  })

  it('saves the text when the page is left from the field, and only when it changed', async () => {
    open()
    wrapper.destroy()
    expect(writes).to.deep.equal([])

    open()
    field().setValue('Answer in tables.\n')
    await wrapper.vm.$nextTick()
    field().trigger('change')
    wrapper.destroy()
    expect(saved().text).to.equal('Answer in tables.')
    expect(writes).to.have.length(1)

    open()
    field().setValue('Answer in tables.')
    await wrapper.vm.$nextTick()
    wrapper.destroy()
    expect(saved().text).to.equal('Answer in tables.')
    expect(writes).to.have.length(2)
  })

  it('is disabled together with the Agent', () => {
    open(undefined, true)
    expect(wrapper.find(Select).props('disabled')).to.equal(true)
    expect(field().attributes('disabled')).to.equal('disabled')
  })

  it('counts the text in the context usage of the conversation', () => {
    const { get } = (AgentPanel as any).options.computed.systemTokens
    const tokens = (text: string) => get.call({ currentLang: 'en', agentInstructions: { preset: 'none', text } })
    expect(tokens('a '.repeat(500))).to.be.greaterThan(tokens(''))
  })
})
