import { expect } from 'chai'
import path from 'path'
import ElementUI from 'element-ui'
import { dialog } from '@electron/remote'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue from 'vue'
import AgentConnectionDialog from '@/components/agent/AgentConnectionDialog.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { createConnectionTools } from '@/utils/ai/agent/tools/connections'
import type { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'

describe('Agent connection dialog', () => {
  let wrapper: Wrapper<Vue>
  let record: ConnectionModel
  const showOpenDialog = dialog.showOpenDialog
  const open = (
    draft: ConnectionModel,
    changedBroker = false,
    options?: Omit<CredentialRequest, 'toolCallId'>,
  ): Promise<boolean | 'dismissed'> => (wrapper.vm as any).open(draft, changedBroker, options)
  const pick = async (field: string, file: string) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) })
    wrapper.find('#agent-' + field).trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
  }

  beforeEach(() => {
    const localVue = createLocalVue()
    localVue.use(ElementUI)
    record = { ...getDefaultRecord(), host: 'broker.example', username: 'user', password: 'saved' }
    wrapper = mount(AgentConnectionDialog, {
      localVue,
      sync: false,
      mocks: { $t: (key: string) => key, $tc: (key: string) => key },
    })
  })

  afterEach(() => {
    dialog.showOpenDialog = showOpenDialog
    wrapper.destroy()
  })

  it('passes only the local draft to storage and returns a public result to the caller', async () => {
    let saved: ConnectionModel | undefined
    const deps = {
      router: { currentRoute: { query: {} } },
      bridge: { open: async () => {} },
      requestCredentials: async (draft: ConnectionModel, changedBroker: boolean, options: CredentialRequest) =>
        (await open(draft, changedBroker, options)) === true,
      services: {
        connectionService: {
          getAll: async () => [],
          create: async (draft: ConnectionModel) => {
            saved = draft
            return { ...draft, id: 'created' }
          },
        },
      },
    } as unknown as AgentToolDeps
    const input = { name: 'Test', host: 'broker.example', protocol: 'mqtts' }
    const pending = createConnectionTools(deps).create_connection.execute!(input, {} as any)
    await wrapper.vm.$nextTick()
    wrapper.find('#agent-username').setValue('local-user')
    wrapper.find('#agent-password').setValue('local-secret')
    const advanced = wrapper.findAll('details').at(1)
    expect(advanced.attributes('open')).to.equal(undefined)
    advanced.find('summary').trigger('click')
    expect(advanced.attributes('open')).not.to.equal(undefined)
    wrapper.find('#agent-alpn').setValue('local-alpn')
    wrapper.find('.confirm-button').trigger('click')
    const result = await pending
    expect(saved).to.include({ username: 'local-user', password: 'local-secret', ALPNProtocols: 'local-alpn' })
    expect(result).to.deep.equal({ name: 'Test', connectionId: 'created' })
    expect(JSON.stringify({ input, result })).not.to.contain('local-')
  })

  it('shows the endpoint and keeps a saved password out of the form', async () => {
    const result = open(record)
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('code').text()).to.equal('mqtt://broker.example:1883')
    expect(wrapper.text()).to.contain('agent.credentials.noTls')
    expect(document.activeElement).to.equal(wrapper.find('#agent-username').element)
    wrapper.find('.confirm-button').trigger('keydown.tab')
    expect(document.activeElement).to.equal(wrapper.find('.el-dialog__headerbtn').element)
    expect(wrapper.find('#agent-ca').exists()).to.equal(false)
    const password = wrapper.find('#agent-password').element as HTMLInputElement
    expect(password.type).to.equal('password')
    expect(password.value).to.equal('')
    expect(password.placeholder).to.equal('agent.credentials.keepPassword')
    wrapper.find('#agent-username').setValue('new-user')
    expect(record.username).to.equal('user')
    wrapper.find('.confirm-button').trigger('click')
    expect(await result).to.equal(true)
    expect(record).to.include({ username: 'new-user', password: 'saved' })
    expect(wrapper.find('input').exists()).to.equal(false)
  })

  it('focuses password edits and preserves collapsed TLS settings without reopening certificate files', async () => {
    Object.assign(record, {
      ssl: true,
      protocol: 'mqtts',
      certType: 'self',
      ca: '/offline/ca.crt',
      rejectUnauthorized: false,
      ALPNProtocols: 'mqtt',
    })
    const result = open(record, false, { focus: 'password' })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(document.activeElement).to.equal(wrapper.find('#agent-password').element)
    expect(wrapper.find('details[open]').exists()).to.equal(false)
    expect(wrapper.text()).to.contain('agent.credentials.unverified')
    wrapper.find('#agent-password').setValue('updated')
    wrapper.find('.confirm-button').trigger('click')
    expect(await result).to.equal(true)
    expect(record).to.include({
      password: 'updated',
      ca: '/offline/ca.crt',
      certType: 'self',
      ALPNProtocols: 'mqtt',
      rejectUnauthorized: false,
    })
  })

  it('shows the target and additional edits as plain text and focuses the TLS file selector', async () => {
    Object.assign(record, { name: 'Office', ssl: true, protocol: 'wss', path: '/mqtt?token=local-only' })
    const changes = '<b>Keep Alive</b> 90'
    const result = open(record, false, { focus: 'tls', changes })
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.target').text()).to.contain('Office')
    expect(wrapper.find('code').text()).to.equal('wss://broker.example:1883/mqtt')
    expect(wrapper.text()).not.to.contain('local-only')
    expect(wrapper.find('.changes').text()).to.equal(changes)
    expect(wrapper.find('.changes b').exists()).to.equal(false)
    expect(wrapper.find('details[open] #agent-ca').exists()).to.equal(true)
    expect(wrapper.find('details[open] #agent-alpn').exists()).to.equal(false)
    expect(document.activeElement).to.equal(wrapper.find('#agent-ca').element)
    wrapper.find('.cancel').trigger('click')
    expect(await result).to.equal(false)
  })

  it('requires a username for MQTT 3.1.1 unless the saved password is removed', async () => {
    record.mqttVersion = '3.1.1'
    const result = open(record)
    await wrapper.vm.$nextTick()
    wrapper.find('#agent-username').setValue('')
    wrapper.find('.confirm-button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).to.contain('agent.credentials.usernameRequired')
    expect(record.password).to.equal('saved')
    wrapper.find('.el-checkbox input').setChecked(true)
    await wrapper.vm.$nextTick()
    wrapper.find('.confirm-button').trigger('click')
    expect(await result).to.equal(true)
    expect(record).to.include({ username: '', password: '' })
  })

  it('starts fresh for another broker and validates TLS files before committing the draft', async () => {
    const cert = path.resolve('tests/unit/fixtures/test-cert.pem')
    const key = path.resolve('tests/unit/fixtures/test-key.pem')
    Object.assign(record, {
      protocol: 'wss',
      port: 8084,
      ssl: true,
      certType: 'self',
      cert,
      key,
      rejectUnauthorized: false,
    })
    const result = open(record, true)
    await wrapper.vm.$nextTick()
    expect(wrapper.find('code').text()).to.equal('wss://broker.example:8084/mqtt')
    expect(wrapper.text()).to.contain('agent.credentials.changedBroker')
    for (const field of ['username', 'password']) {
      expect((wrapper.find('#agent-' + field).element as HTMLInputElement).value).to.equal('')
    }
    expect(wrapper.text()).not.to.contain('test-key.pem')
    wrapper.find('#agent-password').setValue(' new password ')
    await pick('cert', cert)
    expect(wrapper.text()).to.contain('test-cert.pem')
    expect(wrapper.html()).not.to.contain(cert)
    wrapper.find('.confirm-button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).to.contain('agent.credentials.pairRequired')
    await pick('key', 'missing.key')
    wrapper.find('.confirm-button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).to.contain('agent.credentials.fileError')
    expect(record.password).to.equal('saved')
    await pick('key', path.resolve('tests/unit/fixtures/other-key.pem'))
    wrapper.find('.confirm-button').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).to.contain('agent.credentials.pairRequired')
    await pick('key', key)
    wrapper.find('.confirm-button').trigger('click')
    expect(await result).to.equal(true)
    expect(record).to.include({
      username: '',
      password: ' new password ',
      certType: 'self',
      cert,
      key,
      rejectUnauthorized: true,
    })
    expect(JSON.stringify(wrapper.emitted())).not.to.contain('new password')
  })

  it('discards edits on Escape without leaving a password in the document', async () => {
    const result = open(record)
    await wrapper.vm.$nextTick()
    const input = wrapper.find('#agent-password')
    input.setValue('edited')
    input.trigger('keydown.esc')
    expect(await result).to.equal('dismissed')
    expect(record.password).to.equal('saved')
    expect(document.querySelector('#agent-password')).to.equal(null)
  })

  it('ignores a file picker opened for a cancelled request', async () => {
    let select!: () => void
    const selected = new Promise<void>((resolve) => {
      select = resolve
    })
    Object.assign(dialog, {
      showOpenDialog: () => selected.then(() => ({ canceled: false, filePaths: ['old.key'] })),
    })
    const secured = { ...record, ssl: true, protocol: 'mqtts' as const }
    const first = open(secured)
    await wrapper.vm.$nextTick()
    wrapper.find('#agent-key').trigger('click')
    wrapper.find('.cancel').trigger('click')
    expect(await first).to.equal(false)
    const second = open(secured)
    select()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(wrapper.text()).not.to.contain('old.key')
    wrapper.find('.confirm-button').trigger('click')
    expect(await second).to.equal(true)
    expect(secured.key).to.equal('')
  })

  it('rejects concurrent requests and discards edits on dismissal or teardown', async () => {
    const result = open(record)
    expect((wrapper.vm as any).isOpen).to.equal(true)
    expect(await open(getDefaultRecord())).to.equal(false)
    await wrapper.vm.$nextTick()
    wrapper.find('#agent-password').setValue('edited')
    wrapper.find('.el-dialog__headerbtn').trigger('click')
    expect(await result).to.equal('dismissed')
    expect((wrapper.vm as any).isOpen).to.equal(false)
    expect(record.password).to.equal('saved')
    expect(wrapper.find('input').exists()).to.equal(false)

    const pending = open(record)
    await wrapper.vm.$nextTick()
    expect((wrapper.find('#agent-password').element as HTMLInputElement).value).to.equal('')
    wrapper.destroy()
    expect(await pending).to.equal(false)
  })
})
