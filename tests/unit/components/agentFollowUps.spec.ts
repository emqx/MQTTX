import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import Vue from 'vue'
import Vuex from 'vuex'
import AgentMessages from '@/components/agent/AgentMessages.vue'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import { buildFollowUpSuggestions } from '@/utils/ai/agent/followUps'
import type { AgentMessage } from '@/types/agent'

const reply = (id: string): AgentMessage => ({
  id,
  role: 'assistant',
  content: 'Published',
  parts: [
    { type: 'tool', toolCallId: `${id}-publish`, toolName: 'publish', input: {}, state: 'done', output: {} },
    { type: 'text', text: 'Published' },
  ],
})

describe('Agent follow-up suggestions', () => {
  it('shows them under the last reply only and sends the picked one', async () => {
    const localVue = createLocalVue()
    localVue.use(Vuex)
    const messages: AgentMessage[] = [reply('a1'), { id: 'u1', role: 'user', content: 'again' }, reply('a2')]
    const followUps = buildFollowUpSuggestions({ messages, hasConnection: true, connected: true })
    const wrapper = mount(AgentMessages, {
      localVue,
      sync: false,
      store: new Vuex.Store({ getters: { isPrismButtonAdded: () => true, activeConnection: () => ({}) } }),
      propsData: { messages, followUps },
      mocks: { $t: (key: string) => key, $tc: (key: string) => key },
    })

    const replies = wrapper.findAll('.turn-agent')
    expect(replies.at(0).find('[data-test="follow-ups"]').exists()).to.equal(false)
    const pills = replies.at(1).findAll('.follow-up-pill')
    expect(pills.length).to.equal(followUps.length)
    pills.at(0).trigger('click')
    wrapper.find('.follow-up-dismiss').trigger('click')
    expect(wrapper.emitted().suggest).to.deep.equal([[followUps[0].promptKey]])
    expect(wrapper.emitted()['dismiss-follow-ups']).to.have.length(1)
    wrapper.destroy()
  })

  it('keeps them until the next reply when the page or the connection state changes', async () => {
    const { computed, methods, watch } = (AgentPanel as any).options
    const panel: any = new Vue({
      data: {
        messages: [] as AgentMessage[],
        followUps: [],
        queuedMessages: [],
        currentConnectionName: 'Demo',
        currentConnected: true,
        isSending: false,
        isResponseStream: false,
        compacting: false,
        errorMessage: null,
      },
      computed: { lastReplyId: computed.lastReplyId, visibleFollowUps: computed.visibleFollowUps },
      watch: { lastReplyId: watch.lastReplyId },
      methods: { refreshFollowUps: methods.refreshFollowUps },
    })
    const ids = () => panel.visibleFollowUps.map((item: { id: string }) => item.id)

    panel.messages.push(reply('a1'))
    await panel.$nextTick()
    expect(ids()).to.deep.equal(['inspect-topics', 'cli-command'])

    panel.currentConnectionName = ''
    panel.currentConnected = false
    await panel.$nextTick()
    expect(ids()).to.deep.equal(['inspect-topics', 'cli-command'])

    panel.isSending = true
    expect(ids()).to.deep.equal([])

    panel.messages.push(reply('a2'))
    panel.isSending = false
    await panel.$nextTick()
    expect(ids()).to.deep.equal(['inspect-topics', 'summarize'])
    panel.$destroy()
  })
})
