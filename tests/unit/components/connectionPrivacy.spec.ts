import '../mocks/browserStorage'
import { expect } from 'chai'
import Vue from 'vue'
import { Notification } from 'element-ui'
import type { ElNotificationOptions, ElNotificationComponent } from 'element-ui/types/notification'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'

const methods = (ConnectionsDetail as any).options.methods

describe('Connection diagnostics', () => {
  const notifications: ElNotificationComponent[] = []
  const vm = new Vue()
  const notify = (options: ElNotificationOptions) => {
    const notification = Notification({ ...options, duration: 0 })
    notifications.push(notification)
    return notification
  }
  afterEach(() => {
    for (const notification of notifications.splice(0)) {
      notification.close()
      notification.$destroy()
      notification.$el.remove()
    }
  })

  it('shows the full error locally but only sends the error code to the Agent and log', () => {
    const failure = Object.assign(new Error('Cannot open /private/key.pem'), { code: 'ENOENT' })
    let prompt = ''
    let log = ''
    const context = {
      record: { name: 'Test', host: 'broker.example' },
      enableAgent: true,
      forceCloseTheConnection: () => {},
      notifyMsgWithAgent: methods.notifyMsgWithAgent,
      askAgent: (message: string) => (prompt = message),
      $tc: (key: string) => key,
      $emit: () => {},
      $log: { error: (line: string) => (log = line) },
      $createElement: vm.$createElement,
      showDiagnostics: false,
      $notify: notify,
    }
    methods.onError.call(context, failure)
    const { $el } = notifications[0]
    expect($el.textContent).to.include('/private/key.pem')
    const buttons = $el.querySelectorAll('button')
    expect(buttons).to.have.length(2)
    buttons[0].click()
    expect(context.showDiagnostics).to.equal(true)
    buttons[1].click()
    for (const message of [prompt, log]) {
      expect(message).to.include('ENOENT')
      expect(message).not.to.include('/private/key.pem')
    }
  })

  it('binds each Ask Agent button to its own refusal and connection', () => {
    const sent: { content: string; connections: { id: string }[] }[] = []
    const context = {
      record: { id: 'first', name: 'First' },
      enableAgent: true,
      notifyMsgWithAgent: methods.notifyMsgWithAgent,
      askAgent: methods.askAgent,
      toggleAgent: () => ({ sendMessage: (message: (typeof sent)[number]) => sent.push(message) }),
      $tc: (key: string) => key,
      $t: () => 'WebSocket connection failed',
      $log: { error: () => {} },
      $createElement: vm.$createElement,
      $notify: notify,
    }
    methods.onWebSocketRefused.call(context, 'Unexpected server response: 503')
    context.record = { id: 'second', name: 'Second' }
    methods.onWebSocketRefused.call(context, 'Unexpected server response: 404')

    notifications[1].$el.querySelector('button')!.click()
    expect(sent).to.have.length(1)
    expect(sent[0].content).to.include('Unexpected server response: 404')
    expect(sent[0].connections[0].id).to.equal('second')
    notifications[0].$el.querySelector('button')!.click()
    expect(sent).to.have.length(2)
    expect(sent[1].content).to.include('Unexpected server response: 503')
    expect(sent[1].connections[0].id).to.equal('first')
  })

  it('limits handshake logs to protocol diagnostics without changing the original packets', () => {
    const lines: string[] = []
    const context = { $log: { isDebugEnabled: () => true, debug: (line: string) => lines.push(line) } }
    const properties = { authenticationData: Buffer.from('token') }
    const packet = { cmd: 'connect', protocolVersion: 5, username: 'user', password: Buffer.from('secret'), properties }
    methods.onPacketSent.call(context, packet, 'broker')
    methods.onPacketReceived.call(context, { cmd: 'auth', reasonCode: 24, properties }, { name: 'broker' })
    methods.onPacketReceived.call(context, { cmd: 'connack', returnCode: 0, properties }, { name: 'broker' })
    expect(lines).to.deep.equal([
      '[broker] Sent packet: {"cmd":"connect","protocolVersion":5}',
      '[broker] Received packet: {"cmd":"auth","reasonCode":24}',
      '[broker] Received packet: {"cmd":"connack","returnCode":0}',
    ])
    expect(packet.password.toString()).to.equal('secret')
    expect(properties.authenticationData.toString()).to.equal('token')
  })
})
