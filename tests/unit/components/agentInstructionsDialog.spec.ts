import '../mocks/browserStorage'
import { expect } from 'chai'
import Vuex, { Store } from 'vuex'
import { Button, Dialog, Form, FormItem, Input } from 'element-ui'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue, { type CreateElement } from 'vue'
import AgentInstructionsDialog from '@/components/agent/AgentInstructionsDialog.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import settingsTexts from '@/lang/settings'
import app from '@/store/modules/app'
import getters from '@/store/getter'
import { normalizeAgentInstructions, type AgentInstructions } from '@/utils/ai/agent/instructions'

const ElectronStore = require('electron-store')
const texts = settingsTexts.agentInstructionsTexts
/** The dropdown of the real select needs a browser */
const Select = { name: 'ElSelect', props: ['value'], render: (h: CreateElement) => h('div') }

describe('Agent custom instructions dialog', () => {
  const originalSet = ElectronStore.prototype.set
  let writes: unknown[][]
  let store: Store<State>
  let wrapper: Wrapper<Vue>

  /** Opens the dialog over the real store module, with the value a user has on disk */
  const open = async (onDisk?: unknown) => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    for (const component of [Button, Dialog, Form, FormItem, Input, Select] as any[]) {
      localVue.component(component.name, component)
    }
    const state = { ...app.state, currentLang: 'zh', agentInstructions: normalizeAgentInstructions(onDisk) }
    store = new Vuex.Store({ modules: { app: { ...app, state } }, getters } as any)
    wrapper = mount(AgentInstructionsDialog, {
      localVue,
      store,
      sync: false,
      propsData: { visible: false },
      mocks: { $t: (key: string) => key },
    })
    await reopen()
  }
  const reopen = async () => {
    wrapper.setProps({ visible: false })
    await wrapper.vm.$nextTick()
    wrapper.setProps({ visible: true })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
  }
  const field = () => wrapper.find('textarea').element as HTMLTextAreaElement
  const preset = () => wrapper.find(Select).props('value')
  const choose = async (name: AgentInstructions['preset']) => {
    wrapper.find(Select).vm.$emit('input', name)
    await wrapper.vm.$nextTick()
  }
  const type = async (text: string) => {
    wrapper.find('textarea').setValue(text)
    await wrapper.vm.$nextTick()
  }
  const confirm = () => wrapper.find('.confirm-button').trigger('click')
  const saved = (): AgentInstructions => store.getters.agentInstructions

  beforeEach(() => {
    writes = []
    ElectronStore.prototype.set = (...args: unknown[]) => writes.push(args)
  })

  afterEach(() => {
    ElectronStore.prototype.set = originalSet
    wrapper.destroy()
  })

  it('shows the concise preset to a user without a saved value', async () => {
    await open()
    expect(preset()).to.equal('concise')
    expect(field().value).to.equal(texts.concise.zh)
    expect(wrapper.find('.el-input__count').text()).to.equal(`${texts.concise.zh.length}/2000`)
    expect(field().getAttribute('maxlength')).to.equal('2000')
  })

  it('fills in the text of a chosen preset and saves only its name', async () => {
    await open()
    await choose('embodiedAI')
    expect(field().value).to.equal(texts.embodiedAI.zh)
    expect(writes).to.deep.equal([])

    confirm()
    const value = { preset: 'embodiedAI', text: '' }
    expect(saved()).to.deep.equal(value)
    expect(writes).to.deep.equal([['settings.agentInstructions', value]])
    expect(wrapper.emitted()['update:visible'].pop()).to.deep.equal([false])
  })

  it('turns an edited preset into the text of the user and keeps it while another preset is shown', async () => {
    await open()
    const edited = `${texts.concise.zh}\n用表格列出主题。`
    await type(edited)
    expect(preset()).to.equal('custom')

    await choose('professional')
    expect(field().value).to.equal(texts.professional.zh)
    await choose('custom')
    expect(field().value).to.equal(edited)

    confirm()
    expect(saved()).to.deep.equal({ preset: 'custom', text: edited })

    // The way back to the default keeps the text of the user for later
    await reopen()
    await choose('concise')
    confirm()
    expect(saved()).to.deep.equal({ preset: 'concise', text: edited })
  })

  it('gives the preset back when an edit is undone', async () => {
    const own = '只回答 MQTT 5.0 的内容。'
    await open({ preset: 'concise', text: own })
    await type(`${texts.concise.zh}x`)
    await type(texts.concise.zh)
    expect(preset()).to.equal('concise')

    confirm()
    expect(saved()).to.deep.equal({ preset: 'concise', text: own })
  })

  it('saves an empty text as no instructions', async () => {
    await open()
    await type('')
    expect(preset()).to.equal('custom')
    expect(field().placeholder).to.equal('settings.agentInstructionsPlaceholder')

    confirm()
    expect(saved()).to.deep.equal({ preset: 'custom', text: '' })
  })

  it('drops the changes when it is closed without saving', async () => {
    await open({ preset: 'custom', text: '用英文术语回答。' })
    await choose('physicalAI')
    await type('其他内容')
    wrapper.find('.cancel').trigger('click')
    await reopen()

    expect(writes).to.deep.equal([])
    expect(preset()).to.equal('custom')
    expect(field().value).to.equal('用英文术语回答。')
  })

  it('counts the text in the context usage of the conversation', () => {
    const { get } = (AgentPanel as any).options.computed.systemTokens
    const tokens = (text: string) => get.call({ currentLang: 'en', agentInstructions: { preset: 'custom', text } })
    expect(tokens('a '.repeat(500))).to.be.greaterThan(tokens(''))
  })
})
