import { expect } from 'chai'
import path from 'path'
import { dialog } from '@electron/remote'
import { ipcRenderer } from 'electron'
import { createLocalVue, mount, Wrapper } from '@vue/test-utils'
import Vue from 'vue'
import { Alert } from 'element-ui'
import AgentCredentialCard from '@/components/agent/AgentCredentialCard.vue'
import { getDefaultRecord } from '@/utils/mqttUtils'
import { createCredentialPrompt } from '@/utils/ai/agent/credentialPrompt'
import { createConnectionTools } from '@/utils/ai/agent/tools/connections'
import type { AgentToolDeps, CredentialRequest } from '@/utils/ai/agent/tools/types'

describe('Agent inline credential form', () => {
  let wrapper: Wrapper<Vue>
  let record: ConnectionModel
  const showOpenDialog = dialog.showOpenDialog
  const invoke = ipcRenderer.invoke

  const render = (
    draft: ConnectionModel,
    changedBroker = false,
    options: CredentialRequest = { toolCallId: 'edit', fields: [] },
  ) => {
    const prompt = createCredentialPrompt(draft, changedBroker, options)
    const localVue = createLocalVue()
    localVue.use(Alert)
    wrapper = mount(AgentCredentialCard, {
      localVue,
      propsData: { prompt },
      attachToDocument: true,
      sync: false,
      mocks: {
        $t: (key: string, params?: { field?: string }) => (params?.field ? key + ' ' + params.field : key),
        $tc: (key: string) => key,
      },
    })
  }

  const pick = async (field: string, file: string) => {
    Object.assign(dialog, { showOpenDialog: async () => ({ canceled: false, filePaths: [file] }) })
    wrapper.find('#agent-' + field).trigger('click')
    await wrapper.vm.$nextTick()
    await wrapper.vm.$nextTick()
  }

  const submit = async () => {
    wrapper.find('form').trigger('submit')
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const clickButton = async (label: string) => {
    const button = wrapper.findAll('button').wrappers.find((button) => button.text() === label)
    button!.trigger('click')
    await wrapper.vm.$nextTick()
  }

  const valueOf = (field: string) => (wrapper.find('#agent-' + field).element as HTMLInputElement).value

  beforeEach(() => {
    record = { ...getDefaultRecord(), id: 'one', host: 'broker.example', username: 'user', password: 'saved' }
  })

  afterEach(() => {
    dialog.showOpenDialog = showOpenDialog
    ipcRenderer.invoke = invoke
    wrapper.destroy()
  })

  it('passes only the local draft to storage and returns a public result to the caller', async () => {
    let saved: ConnectionModel | undefined
    const deps = {
      router: { currentRoute: { query: {} } },
      bridge: { open: async () => {} },
      requestCredentials: (draft: ConnectionModel, changedBroker: boolean, options: CredentialRequest) => {
        render(draft, changedBroker, options)
        return new Promise<boolean>((resolve) => {
          wrapper.vm.$once('decide', (decision: string) => resolve(decision === 'once'))
        })
      },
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
    const pending = createConnectionTools(deps).create_connection.execute!(input, {
      toolCallId: 'new',
      messages: [],
      context: undefined,
    })
    expect(wrapper.find('form').attributes('aria-label')).to.equal('agent.credentials.title')
    expect(wrapper.find('button[type=submit]').text()).to.contain('connections.newConnections')
    expect(wrapper.find('#agent-ca').exists()).to.equal(false)
    wrapper.find('#agent-username').setValue('local-user')
    wrapper.find('#agent-password').setValue('local-secret')
    expect(wrapper.find('#agent-ALPNProtocols').exists()).to.equal(false)
    await clickButton('settings.advanced')
    expect(wrapper.find('#agent-password').exists()).to.equal(false)
    expect(wrapper.find('#agent-ca').exists()).to.equal(false)
    expect(wrapper.find('input[type=checkbox]').exists()).to.equal(true)
    wrapper.find('#agent-ALPNProtocols').setValue('local-alpn')
    await clickButton('agent.credentials.login')
    expect(valueOf('username')).to.equal('local-user')
    expect(valueOf('password')).to.equal('local-secret')
    expect(wrapper.find('#agent-ALPNProtocols').exists()).to.equal(false)
    await submit()
    const result = await pending
    expect(saved).to.include({ username: 'local-user', password: 'local-secret', ALPNProtocols: 'local-alpn' })
    expect(result).to.deep.equal({ name: 'Test', connectionId: 'created' })
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(JSON.stringify({ input, result, events: wrapper.emitted() })).not.to.contain('local-')
  })

  it('renders in place, never fills a saved password and disables unchanged edits', async () => {
    render(record)
    expect(wrapper.find('[role="dialog"]').exists()).to.equal(false)
    expect(wrapper.text()).to.contain('mqtt://broker.example:1883')
    expect(wrapper.text()).to.contain('agent.credentialCard.private')
    expect(wrapper.find('button[aria-pressed]').exists()).to.equal(false)
    expect(document.activeElement).to.equal(wrapper.find('#agent-username').element)
    expect(wrapper.find('#agent-ca').exists()).to.equal(false)
    const password = wrapper.find('#agent-password').element as HTMLInputElement
    expect(password.type).to.equal('password')
    expect(password.value).to.equal('')
    expect(password.placeholder).to.equal('agent.credentials.keepPassword')
    expect((wrapper.find('button[type=submit]').element as HTMLButtonElement).disabled).to.equal(true)
    await submit()
    expect(wrapper.emitted().decide).to.equal(undefined)
    wrapper.find('#agent-username').setValue('new-user')
    expect(record.username).to.equal('user')
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(record).to.include({ username: 'new-user', password: 'saved' })
  })

  it('shows just the password for an edit and preserves hidden TLS settings without reopening files', async () => {
    Object.assign(record, {
      ssl: true,
      protocol: 'mqtts',
      certType: 'self',
      ca: '/offline/ca.crt',
      rejectUnauthorized: false,
      ALPNProtocols: 'mqtt',
    })
    render(record, false, { toolCallId: 'password', fields: ['password'] })
    expect(wrapper.find('form').attributes('aria-label')).to.equal('agent.credentials.passwordTitle')
    expect(document.activeElement).to.equal(wrapper.find('#agent-password').element)
    expect(wrapper.findAll('input').length).to.equal(1)
    expect(valueOf('password')).to.equal('')
    expect(wrapper.find('#agent-password').attributes('placeholder')).to.equal('agent.credentials.newPassword')
    expect(wrapper.find('#agent-ca').exists()).to.equal(false)
    expect(wrapper.text()).to.contain('agent.credentials.unverified')
    wrapper.find('#agent-password').setValue('updated')
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(record).to.include({
      password: 'updated',
      ca: '/offline/ca.crt',
      certType: 'self',
      ALPNProtocols: 'mqtt',
      rejectUnauthorized: false,
    })
  })

  it('requires fresh consent to use saved credentials when disabling broker verification', async () => {
    Object.assign(record, {
      protocol: 'mqtts',
      ssl: true,
      certType: 'self',
      cert: '/offline/client.crt',
      key: '/offline/client.key',
      rejectUnauthorized: true,
    })
    render(record, false, { toolCallId: 'tls', fields: ['ca'] })
    await clickButton('settings.advanced')
    const verify = wrapper.find('.tls-options input[type=checkbox]')
    const consent = () => wrapper.find('[role=alert] input[type=checkbox]')
    const save = wrapper.find('button[type=submit]').element as HTMLButtonElement
    expect(consent().exists()).to.equal(false)
    await verify.setChecked(false)
    expect(wrapper.text()).to.contain('agent.credentials.confirmUnverified')
    expect(save.disabled).to.equal(true)
    await submit()
    expect(wrapper.emitted().decide).to.equal(undefined)
    expect(record.rejectUnauthorized).to.equal(true)

    await consent().setChecked(true)
    expect(save.disabled).to.equal(false)
    await verify.setChecked(true)
    expect(consent().exists()).to.equal(false)
    await verify.setChecked(false)
    expect(save.disabled).to.equal(true)
    await consent().setChecked(true)
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(record).to.include({ rejectUnauthorized: false, password: 'saved', key: '/offline/client.key' })
  })

  it('keeps the regular TLS warning when there are no saved credentials to reuse', async () => {
    Object.assign(record, { protocol: 'mqtts', ssl: true, username: '', password: '' })
    render(record)
    await clickButton('settings.advanced')
    await wrapper.find('input[type=checkbox]').setChecked(false)
    expect(wrapper.text()).to.contain('agent.credentials.unverified')
    expect(wrapper.find('[role=alert] input').exists()).to.equal(false)
    await submit()
    expect(record.rejectUnauthorized).to.equal(false)
  })

  it('shows targets and edits as plain text and focuses TLS file selection without login fields', async () => {
    Object.assign(record, { name: 'Office', ssl: true, protocol: 'wss', path: '/mqtt?token=local-only' })
    const changes = '<b>Keep Alive</b> 90'
    render(record, false, { toolCallId: 'tls', fields: ['ca'], changes, previousName: 'Test' })
    expect(wrapper.find('form').attributes('aria-label')).to.equal('agent.credentials.tlsTitle')
    expect(wrapper.text()).to.contain('Test → Office')
    expect(wrapper.text()).to.contain('wss://broker.example:1883/mqtt')
    expect(wrapper.text()).not.to.contain('local-only')
    expect(wrapper.text()).to.contain(changes)
    expect(wrapper.find('b').exists()).to.equal(false)
    expect(wrapper.find('input').exists()).to.equal(false)
    expect(wrapper.find('#agent-cert').exists()).to.equal(true)
    expect(wrapper.find('#agent-key').exists()).to.equal(true)
    expect(document.activeElement).to.equal(wrapper.find('#agent-ca').element)
    await clickButton('common.cancel')
    expect(wrapper.emitted().decide).to.deep.equal([['deny']])
  })

  it('returns to login when MQTT 3.1.1 needs a username unless the saved password is removed', async () => {
    Object.assign(record, { protocol: 'mqtts', ssl: true, mqttVersion: '3.1.1' })
    render(record, false, { toolCallId: 'password', fields: ['password'] })
    wrapper.find('button[aria-label="settings.settings"]').trigger('click')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.activeElement).to.equal(wrapper.find('#agent-username').element)
    expect(valueOf('username')).to.equal('user')
    expect(valueOf('password')).to.equal('')
    wrapper.find('#agent-username').setValue('')
    await clickButton('settings.advanced')
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.usernameRequired')
    expect(wrapper.emitted().decide).to.equal(undefined)
    expect(valueOf('username')).to.equal('')
    expect(wrapper.find('#agent-ALPNProtocols').exists()).to.equal(false)
    expect(record.password).to.equal('saved')
    wrapper.find('input[type=checkbox]').setChecked(true)
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(record).to.include({ username: '', password: '' })
  })

  it('needs a username and a password for SCRAM, also when the broker changed', async () => {
    record.properties = { authenticationMethod: 'SCRAM-SHA-256' }
    render(record, true, { toolCallId: 'scram', fields: ['username', 'password'] })
    wrapper.find('#agent-username').setValue('new-user')
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.scramRequired')
    expect(record.username).to.equal('user')
    wrapper.find('#agent-password').setValue('new-password')
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
    expect(record).to.include({ username: 'new-user', password: 'new-password' })
  })

  it('keeps each certificate picker and its remove action together without exposing local paths', async () => {
    const files = {
      ca: path.resolve('tests/unit/fixtures/test-cert.pem'),
      cert: path.resolve('certs/client.crt'),
      key: path.resolve('private/client.key'),
    }
    render({ ...record, ssl: true, certType: 'self', ...files }, false, { toolCallId: 'tls', fields: ['ca'] })

    const rows = wrapper.findAll('.credential-file')
    const markup = wrapper.html()
    expect(rows.length).to.equal(3)
    Object.entries(files).forEach(([field, file], index) => {
      const row = rows.at(index)
      expect(row.find('label').attributes('for')).to.equal('agent-' + field)
      expect(row.find('#agent-' + field).text()).to.equal(path.basename(file))
      expect(markup).not.to.contain(path.dirname(file))
      const remove = row.find('button.remove-file')
      expect(remove.attributes('aria-label')).to.equal('agent.credentials.removeFile agent.credentials.' + field)
    })
    rows.at(1).find('button.remove-file').trigger('click')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('#agent-cert').text()).to.equal('agent.credentials.chooseFile')
    expect(document.activeElement).to.equal(wrapper.find('#agent-cert').element)
    expect(wrapper.findAll('button.remove-file').length).to.equal(2)
    expect(wrapper.find('#agent-ca').text()).to.equal('test-cert.pem')
    expect(wrapper.find('#agent-key').text()).to.equal('client.key')
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.pairRequired')
  })

  it('says that another broker receives the saved user properties and can be saved as it is', async () => {
    record.properties = { userProperties: { token: 'private-value' } }
    render(record, true)
    expect(wrapper.text()).to.contain('agent.credentials.sendsUserProperties')
    expect(wrapper.text()).not.to.contain('agent.credentials.changedBroker')
    expect(wrapper.html()).not.to.contain('private-value')
    await submit()
    expect(record.properties).to.deep.equal({ userProperties: { token: 'private-value' } })
  })

  it('says that another broker receives the saved will without showing its content', () => {
    record.will = { lastWillTopic: 'status', lastWillPayload: 'private-value', lastWillQos: 0, lastWillRetain: false }
    render(record, true)
    expect(wrapper.text()).to.contain('agent.credentials.sendsWill')
    expect(wrapper.html()).not.to.contain('private-value')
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
    render(record, true, { toolCallId: 'edit', fields: [], resetCredentials: true })
    expect(wrapper.text()).to.contain('wss://broker.example:8084/mqtt')
    expect(wrapper.text()).to.contain('agent.credentials.changedBroker')
    for (const field of ['username', 'password']) {
      expect(valueOf(field)).to.equal('')
    }
    wrapper.find('#agent-password').setValue(' new password ')
    await clickButton('connections.certificates')
    expect(wrapper.text()).not.to.contain('test-key.pem')
    await pick('cert', cert)
    expect(wrapper.text()).to.contain('test-cert.pem')
    expect(wrapper.html()).not.to.contain(cert)
    await clickButton('agent.credentials.login')
    expect(valueOf('password')).to.equal(' new password ')
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.pairRequired')
    expect(wrapper.emitted().decide).to.equal(undefined)
    expect(wrapper.find('#agent-password').exists()).to.equal(false)
    expect(wrapper.text()).to.contain('test-cert.pem')
    await pick('key', 'missing.key')
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.fileError')
    expect(record.password).to.equal('saved')
    await pick('key', path.resolve('tests/unit/fixtures/other-key.pem'))
    await submit()
    expect(wrapper.text()).to.contain('agent.credentials.pairRequired')
    await pick('key', key)
    await submit()
    expect(wrapper.emitted().decide).to.deep.equal([['once']])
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

  it('denies on Escape without sharing or applying the entered password', () => {
    render(record)
    const input = wrapper.find('#agent-password')
    input.setValue('edited')
    input.trigger('keydown.esc')
    expect(wrapper.emitted().decide).to.deep.equal([['deny']])
    expect(record.password).to.equal('saved')
    expect(JSON.stringify(wrapper.emitted())).not.to.contain('edited')
  })

  it('prevents saving with an open file picker and isolates late selections from later requests', async () => {
    let select!: () => void
    const selected = new Promise<void>((resolve) => {
      select = resolve
    })
    Object.assign(dialog, {
      showOpenDialog: () => selected.then(() => ({ canceled: false, filePaths: ['old.key'] })),
    })
    const secured = { ...record, ssl: true, protocol: 'mqtts' as const }
    render(secured, false, { toolCallId: 'first', fields: ['ca'], changes: 'Keep Alive 90s' })
    wrapper.find('#agent-key').trigger('click')
    await submit()
    expect(wrapper.emitted().decide).to.equal(undefined)
    await clickButton('common.cancel')
    expect(wrapper.emitted().decide).to.deep.equal([['deny']])
    wrapper.destroy()
    render(secured, false, { toolCallId: 'second', fields: ['ca'] })
    select()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(wrapper.text()).not.to.contain('old.key')
    expect(secured.key).to.equal('')
  })

  describe('proxy login', () => {
    const address = { type: 'socks5' as const, host: 'proxy.example', port: 1080 }
    const encryptWith = (encrypt: (password: string) => string | null) => {
      ipcRenderer.invoke = (async (channel: string, password: string) => {
        expect(channel).to.equal('proxy:encrypt')
        return encrypt(password)
      }) as typeof ipcRenderer.invoke
    }

    it('encrypts the password and keeps it out of the draft until everything is valid', async () => {
      record.socksProxy = address
      render(record, false, { toolCallId: 'proxy', fields: ['proxyUsername', 'proxyPassword'] })
      expect(wrapper.find('form').attributes('aria-label')).to.equal('connections.proxy')
      expect(wrapper.text()).to.contain('socks5://proxy.example:1080')
      expect(document.activeElement).to.equal(wrapper.find('#agent-proxyUsername').element)
      expect(wrapper.find('#agent-username').exists()).to.equal(false)
      expect(wrapper.find('#agent-proxyCa').exists()).to.equal(false)

      wrapper.find('#agent-proxyPassword').setValue('local-secret')
      await submit()
      expect(wrapper.text()).to.contain('connections.proxyAuthError')
      wrapper.find('#agent-proxyUsername').setValue('local-user')
      encryptWith(() => null)
      await submit()
      expect(wrapper.text()).to.contain('cloud.errors.STORAGE_UNAVAILABLE')
      expect(record.socksProxy).to.equal(address)
      expect(wrapper.emitted().decide).to.equal(undefined)

      encryptWith((password) => `encrypted ${password.length}`)
      await submit()
      expect(wrapper.emitted().decide).to.deep.equal([['once']])
      expect(record.socksProxy).to.deep.equal({ ...address, username: 'local-user', encryptedPassword: 'encrypted 12' })
      expect(record).to.include({ username: 'user', password: 'saved' })
    })

    it('never fills in the saved password, keeps it when it stays blank and can remove it', async () => {
      const saved = { ...address, username: 'one', encryptedPassword: 'cipher' }
      record.socksProxy = saved
      render(record, false, { toolCallId: 'proxy', fields: ['proxyUsername'] })
      expect(valueOf('proxyPassword')).to.equal('')
      expect(wrapper.html()).not.to.contain('cipher')
      expect((wrapper.find('button[type=submit]').element as HTMLButtonElement).disabled).to.equal(true)
      wrapper.find('#agent-proxyUsername').setValue('two')
      await submit()
      expect(record.socksProxy).to.deep.equal({ ...saved, username: 'two' })
      wrapper.destroy()

      render(record, false, { toolCallId: 'remove', fields: ['proxyUsername'] })
      wrapper.find('#agent-proxyUsername').setValue('')
      wrapper.find('.password-label input[type=checkbox]').setChecked(true)
      await submit()
      expect(record.socksProxy).to.deep.equal(address)
    })

    it('asks for a CA certificate only for an https proxy and rejects an unreadable file', async () => {
      record.socksProxy = { ...address, type: 'https' }
      render(record, false, { toolCallId: 'proxy', fields: ['proxyCa'] })
      expect(document.activeElement).to.equal(wrapper.find('#agent-proxyCa').element)
      await pick('proxyCa', 'missing.crt')
      await submit()
      expect(wrapper.text()).to.contain('agent.credentials.fileError')
      const ca = path.resolve('tests/unit/fixtures/test-cert.pem')
      await pick('proxyCa', ca)
      expect(wrapper.html()).not.to.contain(ca)
      await submit()
      expect(wrapper.emitted().decide).to.deep.equal([['once']])
      expect(record.socksProxy).to.deep.equal({ ...address, type: 'https', ca })
    })

    it('says that the old login details are gone and lets the user save a new proxy without any', async () => {
      record.socksProxy = address
      render(record, false, { toolCallId: 'proxy', fields: ['proxyUsername'], newProxy: 'replaced' })
      expect(wrapper.text()).to.contain('agent.credentials.changedProxy')
      await submit()
      expect(wrapper.emitted().decide).to.deep.equal([['once']])
      expect(record.socksProxy).to.deep.equal(address)
    })
  })
})
