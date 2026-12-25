import { MqttClient, IClientOptions } from 'mqtt'
import { ScramAuth } from '@/utils/scramAuth'

export const setupScramAuth = (record: ConnectionModel, options: IClientOptions): ScramAuth | undefined => {
  // Only work with MQTT 5.0
  if (options.protocolVersion !== 5) {
    return undefined
  }

  const authMethod = record.properties?.authenticationMethod

  // Check if it's a supported SCRAM method
  if (authMethod !== 'SCRAM-SHA-1' && authMethod !== 'SCRAM-SHA-256' && authMethod !== 'SCRAM-SHA-512') {
    return undefined
  }

  const { username, password } = record
  if (!username || !password) throw new Error('SCRAM requires a username and password')

  const scramAuth = new ScramAuth(username, password, authMethod)
  options.properties = {
    ...options.properties,
    authenticationMethod: authMethod,
    authenticationData: scramAuth.clientFirst(),
  }
  // Only the SCRAM exchange needs the password, never the CONNECT password field.
  delete options.password
  delete options.auth
  options.manualConnect = true
  return scramAuth
}

export const setupAuthHandler = (client: MqttClient, scramAuth: ScramAuth, authMethod: string): void => {
  let challenged = false
  client.on('reconnect', () => {
    challenged = false
    client.options.properties!.authenticationData = scramAuth.clientFirst()
  })

  // MQTT.js 5.18 dispatches this same object synchronously before replaying stored messages.
  // Closing the stream alone still lets a successful CONNACK enter _onConnect.
  client.prependListener('packetreceive', (packet) => {
    if (packet.cmd !== 'connack' || packet.reasonCode !== 0) return
    if (
      packet.properties?.authenticationMethod === authMethod &&
      scramAuth.verifyServerFinal(packet.properties.authenticationData)
    )
      return

    // Keep the local refusal distinguishable from a broker's Not authorized response.
    Object.assign(packet, { reasonCode: 0x87, scramVerificationFailed: true })
    client.prependOnceListener('error', (error) => {
      if ('code' in error && error.code === 0x87) {
        Object.assign(error, { scramVerificationFailed: true })
        error.message = 'SCRAM server proof missing or invalid'
      }
    })
  })

  client.handleAuth = (packet, callback) => {
    if (packet.reasonCode !== 0x18 || challenged) {
      callback(new Error('Unexpected SCRAM challenge'))
      return
    }
    challenged = true
    try {
      const serverAuthData = packet.properties?.authenticationData
      if (!serverAuthData) {
        callback(new Error('No authentication data from server'))
        return
      }

      const clientFinalData = scramAuth.clientFinal(serverAuthData)
      const authResponse = {
        cmd: 'auth' as const,
        reasonCode: 0x18,
        properties: {
          authenticationMethod: authMethod,
          authenticationData: clientFinalData,
        },
      }

      callback(undefined, authResponse)
    } catch (error) {
      callback(error instanceof Error ? error : new Error('SCRAM authentication failed'))
    }
  }
}
