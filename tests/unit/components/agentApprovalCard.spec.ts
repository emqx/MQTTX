import { expect } from 'chai'
import { createLocalVue, mount } from '@vue/test-utils'
import VueI18n from 'vue-i18n'
import AgentApprovalCard from '@/components/agent/AgentApprovalCard.vue'
import messages from '@/lang'

const localVue = createLocalVue()
localVue.use(VueI18n)
const mountCard = (toolName: string, input: Record<string, unknown>, attachToDocument = false) =>
  mount(AgentApprovalCard, {
    attachToDocument,
    localVue,
    i18n: new VueI18n({ locale: 'en', messages }),
    sync: false,
    propsData: {
      part: { type: 'tool', toolName, input },
      connectionNames: { c1: 'Factory <Demo>' },
    },
  })

describe('Agent approval card', () => {
  it('lets the user inspect the connection without approving it', () => {
    const wrapper = mountCard('connect', { connectionId: 'c1' })
    const view = wrapper.find('.approval-head button')
    expect(view.text()).to.equal('Factory <Demo>')
    expect(view.attributes('title')).to.equal('c1')
    view.trigger('keydown.enter')
    view.trigger('click')
    expect(wrapper.emitted().view).to.deep.equal([['c1']])
    expect(wrapper.emitted().decide).to.equal(undefined)
    wrapper.destroy()
  })

  it('leaves Enter on a focused action to that button and keeps the prompt shortcuts', () => {
    const wrapper = mountCard('connect', { connectionId: 'c1' })
    const [deny, chat, once] = wrapper.findAll('.approval-actions button').wrappers
    expect([deny.text(), chat.text(), once.text()]).to.deep.equal(['Deny', 'Allow for this chat', 'Allow once'])
    deny.trigger('keydown.enter')
    expect(wrapper.emitted().decide).to.equal(undefined)
    deny.trigger('click')
    chat.trigger('click')
    once.trigger('click')
    wrapper.trigger('keydown.enter')
    wrapper.trigger('keydown.esc')
    expect(wrapper.emitted().decide).to.deep.equal([['deny'], ['always'], ['once'], ['once'], ['deny']])
    wrapper.destroy()
  })

  it('takes the focus for its shortcuts when it appears, without being a Tab stop itself', () => {
    const wrapper = mountCard('connect', { connectionId: 'c1' }, true)
    expect(document.activeElement).to.equal(wrapper.element)
    expect((wrapper.element as HTMLElement).tabIndex).to.equal(-1)
    wrapper.destroy()
  })

  it('does not offer permission for the chat for actions that always require approval', () => {
    const wrapper = mountCard('delete_connection', { connectionId: 'c1' })
    const buttons = wrapper.findAll('.approval-actions button').wrappers
    expect(buttons.map((button) => button.text())).to.deep.equal(['Deny', 'Allow once'])
    wrapper.destroy()
  })

  it('should show the complete code when approving a script save', () => {
    const script = '/* review */\n'.repeat(100)
    const wrapper = mountCard('save_script', { name: 'payload.js', script })

    expect(wrapper.find('pre').text()).to.contain(script.trim())
    wrapper.destroy()
  })

  it('should show the repeat interval of a timed publish', () => {
    const input = { connectionId: 'c1', topic: 'a', payload: 'x' }
    const once = mountCard('publish', input)
    const timed = mountCard('publish', { ...input, intervalSeconds: 5 })

    expect(once.find('.approval-meta').text()).not.to.contain('Interval')
    expect(timed.find('.approval-meta').text()).to.contain('Interval 5s')
    once.destroy()
    timed.destroy()
  })

  it('should show a batch like a publish, with its message count', () => {
    const input = { connectionId: 'c1', topic: 'a', messages: ['{"seq":1}', '{"seq":2}'], qos: 1, intervalSeconds: 5 }
    const wrapper = mountCard('publish_batch', input)

    expect(wrapper.text()).to.contain('2 messages in one batch')
    expect(wrapper.find('.approval-meta').text()).to.contain('QoS 1').and.contain('Interval 5s')
    expect(wrapper.find('pre').text()).to.equal('{"seq":1}\n{"seq":2}')
    wrapper.destroy()
  })

  it('should show everything that a publish will send', () => {
    const messages = Array.from({ length: 8 }, (_, seq) => JSON.stringify({ seq, note: 'x'.repeat(150) }))
    const batch = mountCard('publish_batch', { connectionId: 'c1', topic: 'a', messages, payloadType: 'JSON' })
    const single = mountCard('publish', { connectionId: 'c1', topic: 'a', payload: messages.join('') })

    expect(batch.find('pre').text()).to.equal(messages.join('\n'))
    expect(single.find('pre').text()).to.equal(messages.join(''))
    batch.destroy()
    single.destroy()
  })

  it('should show the target of a script tool called by id', () => {
    const wrapper = mountCard('test_script', { id: 'script-1', input: 'hello' })

    expect(wrapper.find('pre').text()).to.contain('script-1')
    wrapper.destroy()
  })

  it('masks nested secrets in MCP arguments without hiding the target', () => {
    const wrapper = mountCard('srv__configure', {
      servers: [{ name: 'broker.local', password: 'hunter2' }],
    })
    const preview = wrapper.find('pre').text()

    expect(preview).not.to.contain('hunter2')
    expect(preview).to.contain('***')
    expect(preview).to.contain('broker.local')
    wrapper.destroy()
  })

  it('should keep the whole tool name of an MCP tool in the headline', () => {
    const wrapper = mountCard('srv__read_file__delete_everything', {})

    expect(wrapper.find('.approval-head').text()).to.contain('read_file__delete_everything')
    wrapper.destroy()
  })
})
