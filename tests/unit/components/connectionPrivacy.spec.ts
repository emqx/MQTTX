import '../mocks/browserStorage'
import { expect } from 'chai'
import ConnectionsDetail from '@/views/connections/ConnectionsDetail.vue'

const methods = (ConnectionsDetail as any).options.methods

describe('Connection diagnostics', () => {
  it('shows the full error locally but only sends the error code to the Agent and log', () => {
    const button = document.createElement('button')
    button.id = 'notify-agent-button'
    document.body.appendChild(button)
    const failure = Object.assign(new Error('Cannot open /private/key.pem'), { code: 'ENOENT' })
    let notification = ''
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
      $nextTick: (fn: () => void) => fn(),
      $notify: ({ title }: { title: string }) => {
        notification = title
        return { close: () => {} }
      },
    }
    try {
      methods.onError.call(context, failure)
      button.click()
      expect(notification).to.include('/private/key.pem')
      for (const message of [prompt, log]) {
        expect(message).to.include('ENOENT')
        expect(message).not.to.include('/private/key.pem')
      }
    } finally {
      button.remove()
    }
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
