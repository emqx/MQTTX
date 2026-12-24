import '../mocks/browserStorage'
import { expect } from 'chai'
import { shallowMount } from '@vue/test-utils'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import AgentWelcome from '@/components/agent/AgentWelcome.vue'
import agentLang from '@/lang/agent'

describe('Agent start page', () => {
  it('has a title and a detail in every language for each suggestion, and sends it with its Skill', () => {
    const wrapper = shallowMount(AgentWelcome, { sync: false, mocks: { $t: (key: string) => key } })
    const cards = wrapper.findAll('.suggestion')
    const texts = agentLang as any
    const languages = ['zh', 'en', 'tr', 'ja', 'hu', 'ko']
    cards.wrappers.forEach((card) => {
      const [title, detail] = ['.s-title', '.s-desc'].map((part) => card.find(part).text().split('.'))
      expect(texts[title[1]][title[2]]).to.have.all.keys(languages)
      expect(texts[detail[1]][detail[2]]).to.have.all.keys(languages)
      card.trigger('click')
    })
    const sent = wrapper.emitted().suggest.map(([message]) => message)
    expect(sent.map((message) => message.skill.skill)).to.deep.equal([
      'zero_emqx',
      'mqttx_cli',
      'mqttx_diagnostics',
      'client_code',
    ])
    expect(sent.every((message) => message.content)).to.equal(true)
    wrapper.destroy()
  })

  it('only shows for a loaded chat without messages', () => {
    const { get } = (AgentPanel as any).options.computed.isEmpty
    const empty = { messages: [], isLoading: false, isSending: false, streamingMessage: null }
    expect(get.call(empty)).to.equal(true)
    expect(get.call({ ...empty, isLoading: true })).to.equal(false)
    expect(get.call({ ...empty, isSending: true })).to.equal(false)
    expect(get.call({ ...empty, messages: [{ id: '1' }] })).to.equal(false)
  })
})
