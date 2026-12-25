import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue from 'vue'
import { Alert } from 'element-ui'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import type { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'
import { toHistoryMessages } from '@/utils/ai/agent/messageParts'
import type { AgentMessage } from '@/types/agent'

const panel = (AgentPanel as any).options
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Agent credential approval flow', () => {
  const invoke = ipcRenderer.invoke
  let wrapper: Wrapper<Vue>
  let vm: any
  let connection: ConnectionModel
  let saved: ConnectionModel[]
  let deps: AgentToolDeps

  beforeEach(() => {
    ipcRenderer.invoke = (async () => []) as typeof ipcRenderer.invoke
    // Keep the real panel, queue and inline form. Isolate startup and persistence.
    const options = {
      ...panel,
      created: [],
      watch: {},
      computed: {
        ...panel.computed,
        isFullRoute: () => false,
        mode: () => 'float',
        activeConnection: () => ({}),
        model: () => 'test',
        agentReasoning: () => 'provider-default',
        agentSuggestion: () => false,
      },
      methods: { ...panel.methods, emitStatus: () => {} },
    }
    const localVue = createLocalVue()
    localVue.use(Alert)
    wrapper = mount(options, {
      localVue,
      sync: false,
      attachToDocument: true,
      stubs: {
        AgentHeader: true,
        AgentMessages: true,
        AgentComposer: {
          template: '<div class="normal-composer"/>',
          methods: {
            addFiles: () => {
              throw Error('Unexpected chat attachment')
            },
          },
        },
      },
      mocks: { $t: (key: string) => key, $tc: (key: string) => key },
    })
    vm = wrapper.vm
    vm.floatOpen = true
    const gate = vm.gate
    saved = []
    const save = async (draft: ConnectionModel) => {
      saved.push(draft)
      return { ...draft, id: 'one' }
    }
    connection = { ...getDefaultRecord(), id: 'one', name: 'Test', username: 'old-user', password: 'old-password' }
    deps = {
      router: { currentRoute: { query: {} } },
      bridge: { current: () => null, open: async () => ({ getClient: () => ({ connected: true }) }) },
      store: { getters: {} },
      services: {
        connectionService: {
          getAll: async () => [],
          get: async () => connection,
          create: save,
          update: async (_: string, draft: ConnectionModel) => save(draft),
        },
      },
      getPermissionMode: () => 'ask',
      requestCredentials: (draft: ConnectionModel, changed: boolean, options: CredentialRequest) =>
        vm.requestCredentials(gate, draft, changed, options),
    } as unknown as AgentToolDeps
  })

  afterEach(() => {
    wrapper.destroy()
    ipcRenderer.invoke = invoke
  })

  const cancelPrompt = () => {
    const cancel = wrapper.findAll('form button').wrappers.find((button) => button.text() === 'common.cancel')
    cancel!.trigger('click')
  }

  const agent = () =>
    new MQTTXAgent({
      deps,
      gate: vm.gate,
      allowedTools: vm.allowedTools,
      model: 'test',
      currentLang: 'en',
      openAIAPIKey: '',
      openAIAPIHost: '',
      maxSteps: 5,
      reasoning: 'provider-default',
    })

  it('confirms only the save inline, then asks separately to connect even if execution starts first', async () => {
    const instance = agent()
    const states: string[] = []
    let last: AgentMessage
    instance.onUpdate = (message) => {
      last = message
      states.push((message.parts![message.parts!.length - 1] as any).state)
    }
    const input = { name: 'Test', host: 'test.example', protocol: 'mqtts' }
    // Simulate the two tools in one reply without a network call.
    ;(instance as any).createAgent = (_: string, tools: any) => ({
      stream: () => ({
        fullStream: (async function* () {
          const calls = [
            { toolCallId: 'save', toolName: 'create_connection', input },
            { toolCallId: 'connect', toolName: 'connect', input: { connectionId: 'one' } },
          ]
          for (const call of calls) {
            const pending = tools[call.toolName].execute(call.input, call)
            yield { type: 'tool-call', ...call }
            yield { type: 'tool-result', ...call, output: await pending }
          }
        })(),
      }),
    })
    const done = instance.generateResponse([])
    await tick()
    expect(states).to.deep.equal(['awaiting-credentials'])
    expect(wrapper.find('.normal-composer').isVisible()).to.equal(false)
    expect(wrapper.find('form').exists()).to.equal(true)
    vm.isResponseStream = true
    vm.messages = [{ role: 'user' }, { role: 'assistant' }]
    await vm.regenerate()
    await vm.sendMessage('another request')
    expect(vm.messages).to.have.length(2)
    wrapper.find('#agent-password').setValue('local-only')
    wrapper.find('form').trigger('submit')
    await tick()
    expect(wrapper.find('.normal-composer').isVisible()).to.equal(true)
    expect(saved).to.have.length(1)
    expect(saved[0].password).to.equal('local-only')
    expect(states).to.deep.equal(['awaiting-credentials', 'running', 'done', 'awaiting-approval'])
    vm.gate.decide('connect', 'once')
    await done
    expect(JSON.stringify([last!, toHistoryMessages([last!])])).not.to.match(/local-only|discarded/)
  })

  const updateTool = async () => {
    const tools = await (agent() as any).buildTools({ parts: [] })
    return (toolCallId: string, changes: Record<string, unknown>) =>
      tools.update_connection.execute({ connectionId: 'one', changes }, { toolCallId })
  }

  it('keeps ordinary edits gated but never skips a changed destination or a credential request', async () => {
    const update = await updateTool()
    const ordinary = update('normal', { keepalive: 50 })
    await tick()
    expect(wrapper.find('form').exists()).to.equal(false)
    vm.gate.decide('normal', 'always')
    await ordinary
    expect(saved[0].keepalive).to.equal(50)
    const first = update('first', { host: 'other.example' })
    const second = update('second', { requestCredentials: true })
    await tick()
    expect(wrapper.findAll('form')).to.have.length(1)
    expect(wrapper.text()).to.contain('other.example')
    wrapper.find('#agent-password').setValue('discarded')
    wrapper.find('#agent-password').trigger('keydown.esc')
    expect(await first).to.include({ denied: true })
    await vm.$nextTick()
    expect((wrapper.find('#agent-password').element as HTMLInputElement).value).to.equal('')
    wrapper.find('#agent-password').setValue('replacement')
    wrapper.find('form').trigger('submit')
    await second
    expect(saved.map((record) => record.password)).to.deep.equal(['old-password', 'replacement'])
  })

  it('requires confirmation in Auto mode and clears saved credentials on a protocol-only downgrade', async () => {
    deps.getPermissionMode = () => 'auto'
    Object.assign(connection, {
      protocol: 'mqtts',
      port: 8883,
      ssl: true,
      certType: 'self',
      ca: 'old-ca',
      cert: 'old-cert',
      key: 'old-key',
    })
    const update = await updateTool()
    const move = update('move', { host: 'other.example' })
    await tick()
    expect(wrapper.text()).to.contain('mqtts://other.example:8883')
    cancelPrompt()
    expect(await move).to.include({ denied: true })
    expect(saved).to.be.empty
    expect(connection).to.include({ password: 'old-password', key: 'old-key' })

    const downgrade = update('downgrade', { protocol: 'mqtt', port: connection.port })
    await tick()
    expect(wrapper.text()).to.contain('agent.credentials.changedBroker')
    expect(wrapper.text()).to.contain('agent.credentials.noTls')
    expect(saved).to.be.empty
    wrapper.find('form').trigger('submit')
    await downgrade
    expect(saved).to.have.length(1)
    expect(saved[0]).to.include({ protocol: 'mqtt', ssl: false, username: '', password: '', ca: '', cert: '', key: '' })
  })

  it('previews the rename with TLS changes and leaves the last opened connection alone on cancel', async () => {
    const update = await updateTool()
    const read = deps.services.connectionService.get
    const reads: unknown[] = []
    deps.services.connectionService.get = (id, options) => {
      reads.push(options)
      return read(id, options)
    }
    const changes = { name: 'Office', protocol: 'mqtts', configureTls: true, keepalive: 90 }
    const pending = update('tls', changes)
    await tick()
    expect(wrapper.text()).to.contain('Test → Office')
    expect(wrapper.text()).to.contain('Keep Alive 90s')
    cancelPrompt()
    expect(await pending).to.include({ denied: true })
    expect(reads).to.deep.equal([{ remember: false }])
    expect(saved).to.be.empty
  })

  it('does not overwrite a connection edited while the private form was open', async () => {
    const update = await updateTool()
    const pending = update('edit', { requestCredentials: true })
    await tick()
    connection = { ...connection, updateAt: 'changed' }
    wrapper.find('#agent-password').setValue('replacement')
    wrapper.find('form').trigger('submit')
    const result = await pending.catch((error: Error) => error)
    expect(result.message).to.include('changed while waiting')
    expect(saved).to.be.empty
  })

  it('discards unsaved inputs on hide and ignores file drops while the private prompt is active', async () => {
    deps.getPermissionMode = () => 'auto'
    const tools = await (agent() as any).buildTools({ parts: [] })
    const pending = tools.create_connection.execute(
      { name: 'Test', host: 'test.example', protocol: 'mqtts' },
      { toolCallId: 'visible' },
    )
    await tick()
    const event = { dataTransfer: { types: ['Files'], files: [{}] } }
    vm.onDragEnter(event)
    expect(vm.fileDropActive).to.equal(false)
    vm.onDrop(event)
    wrapper.find('#agent-password').setValue('discarded')
    await wrapper.setData({ floatOpen: false })
    expect(wrapper.find('form').exists()).to.equal(false)
    await wrapper.setData({ floatOpen: true })
    expect((wrapper.find('#agent-password').element as HTMLInputElement).value).to.equal('')
    cancelPrompt()
    expect(await pending).to.include({ denied: true })
    expect(saved).to.be.empty
  })

  it('drains queued requests on a conversation switch and ignores an older reply finishing', async () => {
    const gate = vm.gate
    const tools = await (agent() as any).buildTools({ parts: [] })
    const input = { name: 'Test', host: 'test.example', protocol: 'wss' }
    const pending = ['old', 'queued'].map((toolCallId) => tools.create_connection.execute(input, { toolCallId }))
    await tick()
    vm.stopRun()
    for (const result of await Promise.all(pending)) expect(result).to.include({ denied: true })
    expect(wrapper.find('form').exists()).to.equal(false)
    vm.conversations = [{ id: 'old' }, { id: 'new' }]
    vm.startCancelled = false
    const next = vm.requestCredentials(vm.gate, getDefaultRecord(), false, { toolCallId: 'new', focus: 'default' })
    await vm.finishWithMessage({ conversationId: 'old', content: '' }, gate, 'complete')
    expect(wrapper.find('form').exists()).to.equal(true)
    cancelPrompt()
    expect(await next).to.equal(false)
    expect(saved).to.be.empty
  })
})
