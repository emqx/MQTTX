import { expect } from 'chai'
import { ipcRenderer } from 'electron'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue from 'vue'
import ElementUI from 'element-ui'
import AgentPanel from '@/components/agent/AgentPanel.vue'
import AgentConnectionDialog from '@/components/agent/AgentConnectionDialog.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { MQTTXAgent } from '@/utils/ai/agent/MQTTXAgent'
import { ApprovalGate } from '@/utils/ai/agent/approval'
import type { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'
import { toHistoryMessages } from '@/utils/ai/agent/messageParts'
import type { AgentMessage } from '@/types/agent'

const panel = (AgentPanel as any).options.methods
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('Agent credential approval flow', () => {
  const invoke = ipcRenderer.invoke
  let dialog: Wrapper<Vue>
  let vm: any
  let saved: ConnectionModel[]
  let deps: AgentToolDeps

  beforeEach(() => {
    ipcRenderer.invoke = (async () => []) as typeof ipcRenderer.invoke
    const localVue = createLocalVue()
    localVue.use(ElementUI)
    dialog = mount(AgentConnectionDialog, {
      localVue,
      sync: false,
      mocks: { $t: (key: string) => key, $tc: (key: string) => key },
    })
    const gate = new ApprovalGate()
    vm = { ...panel, connectionDialog: dialog.vm, showAgent: true, gate, allowedTools: new Set(), emitStatus: () => {} }
    saved = []
    const save = async (draft: ConnectionModel) => {
      saved.push(draft)
      return { ...draft, id: 'one' }
    }
    const record = { ...getDefaultRecord(), id: 'one', name: 'Test', username: 'old-user', password: 'old-password' }
    deps = {
      router: { currentRoute: { query: {} } },
      bridge: { current: () => null, open: async () => ({ getClient: () => ({ connected: true }) }) },
      store: { getters: {} },
      services: {
        connectionService: {
          getAll: async () => [],
          get: async () => record,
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
    vm.stopRun()
    dialog.destroy()
    ipcRenderer.invoke = invoke
  })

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

  it('resumes a fresh form from the live card and approves only the save, even if execution starts first', async () => {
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
    expect(dialog.find('.confirm-button').text()).to.equal('connections.newConnections')
    dialog.find('#agent-password').setValue('discarded')
    dialog.find('#agent-password').trigger('keydown.esc')
    await tick()
    expect(saved).to.be.empty
    vm.isResponseStream = true
    vm.messages = [{ role: 'user' }, { role: 'assistant' }]
    await vm.regenerate()
    await vm.sendMessage('another request')
    expect(vm.messages).to.have.length(2)
    vm.handleCredentials({ toolCallId: 'save', action: 'open' })
    await tick()
    expect((dialog.find('#agent-password').element as HTMLInputElement).value).to.equal('')
    dialog.find('#agent-password').setValue('local-only')
    dialog.find('.confirm-button').trigger('click')
    await tick()
    expect(saved).to.have.length(1)
    expect(saved[0].password).to.equal('local-only')
    expect(states).to.deep.equal(['awaiting-credentials', 'running', 'done', 'awaiting-approval'])
    vm.gate.decide('connect', 'once')
    await done
    expect(JSON.stringify([last!, toHistoryMessages([last!])])).not.to.match(/local-only|discarded/)
  })

  it('keeps ordinary edits gated but never skips a changed destination or a credential request', async () => {
    const reply = { parts: [] }
    const tools = await (agent() as any).buildTools(reply)
    const update = (toolCallId: string, changes: object) =>
      tools.update_connection.execute({ connectionId: 'one', changes }, { toolCallId })
    const ordinary = update('normal', { keepalive: 50 })
    await tick()
    expect(vm.connectionDialog.isOpen).to.equal(false)
    vm.gate.decide('normal', 'always')
    await ordinary
    expect(saved[0].keepalive).to.equal(50)
    const first = update('first', { host: 'other.example' })
    const second = update('second', { requestCredentials: true })
    await tick()
    expect(dialog.find('code').text()).to.contain('other.example')
    dialog.find('.cancel').trigger('click')
    expect(await first).to.include({ denied: true })
    vm.handleCredentials({ toolCallId: 'second', action: 'open' })
    await tick()
    expect(document.activeElement).to.equal(dialog.find('#agent-password').element)
    dialog.find('.el-dialog__headerbtn').trigger('click')
    await tick()
    vm.handleCredentials({ toolCallId: 'second', action: 'cancel' })
    expect(await second).to.include({ denied: true })
    expect(saved).to.have.length(1)
  })

  it('previews the rename with TLS changes and leaves the last opened connection alone on cancel', async () => {
    const tools = await (agent() as any).buildTools({ parts: [] })
    const read = deps.services.connectionService.get
    const reads: unknown[] = []
    deps.services.connectionService.get = (id, options) => {
      reads.push(options)
      return read(id, options)
    }
    const changes = { name: 'Office', protocol: 'mqtts', configureTls: true, keepalive: 90 }
    const pending = tools.update_connection.execute({ connectionId: 'one', changes }, { toolCallId: 'tls' })
    await tick()
    expect(dialog.find('.target strong').text()).to.equal('Test → Office')
    expect(dialog.find('.changes').text()).to.equal('Keep Alive 90s')
    expect(dialog.find('.confirm-button').text()).to.equal('common.save')
    expect(document.activeElement).to.equal(dialog.find('#agent-ca').element)
    dialog.find('.cancel').trigger('click')
    expect(await pending).to.include({ denied: true })
    expect(reads).to.deep.equal([{ remember: false }])
    expect(saved).to.be.empty
  })

  it('does not overwrite a connection edited while the private form was open', async () => {
    const tools = await (agent() as any).buildTools({ parts: [] })
    const pending = tools.update_connection.execute(
      { connectionId: 'one', changes: { requestCredentials: true } },
      { toolCallId: 'edit' },
    )
    await tick()
    const current = await deps.services.connectionService.get('one')
    deps.services.connectionService.get = async () => ({ ...current!, updateAt: 'changed' })
    dialog.find('.confirm-button').trigger('click')
    const result = await pending.catch((error: Error) => error)
    expect(result.message).to.include('changed while waiting')
    expect(saved).to.be.empty
  })

  it('does not revive a dismissed form or close a newer one when a previous reply finishes', async () => {
    const gate = vm.gate
    const tools = await (agent() as any).buildTools({ parts: [] })
    const pending = tools.create_connection.execute(
      { name: 'Test', host: 'test.example', protocol: 'mqtts' },
      { toolCallId: 'old' },
    )
    await tick()
    vm.connectionDialog.dismiss()
    vm.stopRun()
    expect(await pending).to.include({ denied: true })
    vm.conversations = [{ id: 'old' }, { id: 'new' }]
    const next = vm.connectionDialog.open(getDefaultRecord(), false)
    await vm.finishWithMessage({ conversationId: 'old', content: '' }, gate)
    expect(vm.connectionDialog.isOpen).to.equal(true)
    vm.connectionDialog.cancel()
    expect(await next).to.equal(false)
    expect(saved).to.be.empty
  })

  it('cancels background requests on a conversation switch and ignores late actions', async () => {
    vm.showAgent = false
    deps.getPermissionMode = () => 'auto'
    const tools = await (agent() as any).buildTools({ parts: [] })
    const pending = tools.create_connection.execute(
      { name: 'Test', host: 'test.example', protocol: 'wss' },
      { toolCallId: 'old' },
    )
    expect(vm.connectionDialog.isOpen).to.equal(false)
    vm.stopRun()
    vm.showAgent = true
    vm.handleCredentials({ toolCallId: 'old', action: 'open' })
    expect(await pending).to.include({ denied: true })
    expect(vm.connectionDialog.isOpen).to.equal(false)
    expect(saved).to.be.empty
  })
})
