import { describe, expect, jest } from '@jest/globals'
import { connect, IClientOptions } from 'mqtt'
import { createMqttClient } from '../../utils/mqttConnect'

jest.mock('mqtt', () => ({
  connect: jest.fn(() => ({ on: jest.fn(), prependListener: jest.fn(), connect: jest.fn() })),
}))

describe('createMqttClient', () => {
  beforeEach(() => jest.clearAllMocks())

  it.each<IClientOptions>([
    { protocolVersion: 4, hostname: 'localhost', port: 1883, username: 'admin', password: 'public' },
    { protocolVersion: 5, hostname: 'broker.emqx.io', port: 1883 },
  ])('passes MQTT protocol version $protocolVersion and connection options through unchanged', (options) => {
    const client = createMqttClient({ ...options })

    expect(connect).toHaveBeenCalledWith(options)
    expect(client).toBe(jest.mocked(connect).mock.results[0].value)
    expect(client.handleAuth).toBeUndefined()
  })

  it('sends the initial SCRAM data and registers the MQTT 5 authentication handler', () => {
    const client = createMqttClient({
      protocolVersion: 5,
      username: 'admin',
      password: Buffer.from('public'),
      properties: { authenticationMethod: 'SCRAM-SHA-256' },
    })

    expect(connect).toHaveBeenCalledWith(
      expect.objectContaining({
        manualConnect: true,
        properties: {
          authenticationMethod: 'SCRAM-SHA-256',
          authenticationData: expect.any(Buffer),
        },
      }),
    )
    expect(jest.mocked(connect).mock.calls[0][0]).not.toHaveProperty('password')
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(typeof client.handleAuth).toBe('function')
  })
})
